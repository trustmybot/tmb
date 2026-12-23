// trustmybot/tmb#70: a pull request the record holds as merged into a base branch whose head commit no
// passing review and no waiver names is a skipped review gate.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { skippedGates } from "../../../../src/engine/session/skipped-gates.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { openRecord, type TestRecord } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/acme/app";

/** A pull request the syncer brought in, with the base branch it named and its head commit. */
function mirroredPull(store: Store, number: number, fields: { state: string; head: string | null; base: string }): string {
  const repoId = store.mirror.repoId(SYNCER, ".");
  return store.mirror.createMirrored(SYNCER, "pull_request", {
    url: `https://${REMOTE}/pull/${number}`,
    repo_id: repoId,
    state: fields.state,
    head_commit: fields.head,
    base_branch: fields.base,
    remote: REMOTE,
    remote_id: `PR${number}`,
  });
}

function aTask(store: Store): string {
  const issue = store.createIssue(HUMAN, { title: "An issue" });
  return store.appendTask(PLANNER, { issueId: issue, title: "A task" });
}

const sha = (c: string) => c.repeat(40);

describe("a skipped review gate", () => {
  let record: TestRecord;
  beforeEach(() => {
    record = openRecord();
  });
  afterEach(() => record.close());

  const withStore = <T>(use: (store: Store) => T): T => use(record.store);
  const check = () => skippedGates(record.store, () => "main");

  test("no merged pull request: none", () => {
    mirroredPull(record.store, 1, { state: "open", head: sha("a"), base: "main" });
    expect(check()).toEqual([]);
  });

  test("a pull request merged into the base with no review or waiver on its head is one gate, with its url, head and base", () => {
    mirroredPull(record.store, 2, { state: "merged", head: sha("b"), base: "main" });
    expect(check()).toMatchObject([{ url: `https://${REMOTE}/pull/2`, headCommit: sha("b"), baseBranch: "main" }]);
  });

  test("one with a passing review on its head, or a waiver, is not named; one whose review failed is", () => {
    withStore((store) => {
      const task = aTask(store);
      mirroredPull(store, 3, { state: "merged", head: sha("c"), base: "main" });
      store.appendReview(PLANNER, { taskId: task, commitSha: sha("c"), verdict: "pass" });
      mirroredPull(store, 4, { state: "merged", head: sha("d"), base: "main" });
      store.recordWaiver(HUMAN, { taskId: task, commitSha: sha("d"), reason: "hotfix" });
      mirroredPull(store, 5, { state: "merged", head: sha("e"), base: "main" });
      store.appendReview(PLANNER, { taskId: task, commitSha: sha("e"), verdict: "fail" });
    });
    expect(check().map((gate) => gate.url)).toEqual([`https://${REMOTE}/pull/5`]);
  });

  test("a pull request merged into another branch, an open one, a closed one and one with no head are not named", () => {
    withStore((store) => {
      mirroredPull(store, 6, { state: "merged", head: sha("f"), base: "release" });
      mirroredPull(store, 7, { state: "open", head: sha("1"), base: "main" });
      mirroredPull(store, 8, { state: "closed", head: sha("2"), base: "main" });
      mirroredPull(store, 9, { state: "merged", head: null, base: "main" });
    });
    expect(check()).toEqual([]);
  });

  test("a pull request tmb opened for a feature branch takes the feature's base; reviewed, it is not named, unreviewed it is", () => {
    withStore((store) => {
      const reviewed = store.createFeature(PLANNER, { name: "feat/a", baseBranch: "main", baseCommit: sha("0") });
      store.updateFeature(PLANNER, reviewed, { state: "pr_open", prUrl: `https://${REMOTE}/pull/10` });
      const unreviewed = store.createFeature(PLANNER, { name: "feat/b", baseBranch: "main", baseCommit: sha("0") });
      store.updateFeature(PLANNER, unreviewed, { state: "pr_open", prUrl: `https://${REMOTE}/pull/11` });
      store.appendReview(PLANNER, { featureId: reviewed, commitSha: sha("3"), verdict: "pass" });
      for (const [url, head] of [[`https://${REMOTE}/pull/10`, sha("3")], [`https://${REMOTE}/pull/11`, sha("4")]] as const) {
        const row = store.mirror.pullRequestAt(url)!;
        store.mirror.updateMirrored(SYNCER, "pull_request", row.id, { remote: REMOTE, remote_id: url.split("/").at(-1)!, state: "merged", head_commit: head });
      }
    });
    expect(check()).toMatchObject([{ url: `https://${REMOTE}/pull/11`, headCommit: sha("4"), baseBranch: "main" }]);
  });

  test("one call asks the base branch of a repo once, however many of its gates it reads", () => {
    for (let number = 1; number <= 25; number++) mirroredPull(record.store, number, { state: "merged", head: number.toString(16).padStart(40, "0"), base: "main" });
    const asked: (string | null)[] = [];
    const gates = skippedGates(record.store, (repo) => {
      asked.push(repo);
      return "main";
    });
    expect(gates).toHaveLength(25);
    expect(asked).toHaveLength(1);
  });
});

// trustmybot/tmb#70: the health check names a pull request the record holds as merged into a base
// branch whose head commit no passing review and no waiver names: a skipped review gate.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { skippedGateCheck } from "../../../src/cli/commands/doctor/use.ts";
import { type Actor, readSettings, skippedGates, type Store, writeSetting } from "../../../src/engine/index.ts";
import { HUMAN, PLANNER, repo, root, setUpEachTest, withStore } from "./doctor-use-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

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
  let project: string;
  beforeEach(() => {
    project = path.join(root, "app");
    repo(project, "main", "https://github.com/acme/app.git");
    withStore(project, (store) => writeSetting(store, HUMAN, "base_branch", "main"));
  });

  const check = () => withStore(project, (store) => skippedGateCheck(project, store, readSettings(store)));

  test("no merged pull request: fine", () => {
    withStore(project, (store) => mirroredPull(store, 1, { state: "open", head: sha("a"), base: "main" }));
    expect(check().status).toBe("ok");
  });

  test("a pull request merged into the base with no review or waiver on its head is named with its url and head", () => {
    withStore(project, (store) => mirroredPull(store, 2, { state: "merged", head: sha("b"), base: "main" }));
    const finding = check();
    expect(finding.status).toBe("warn");
    expect(finding.check).toBe("skipped review gate");
    expect(finding.summary).toBe("1 pull request merged into a base branch with no passing review or waiver on its head");
    expect(finding.details).toHaveLength(1);
    expect(finding.details![0]).toContain(`https://${REMOTE}/pull/2`);
    expect(finding.details![0]).toContain(sha("b"));
    expect(finding.details![0]).toContain("merged into main");
  });

  test("one with a passing review on its head, or a waiver, is not named; one whose review failed is", () => {
    withStore(project, (store) => {
      const task = aTask(store);
      mirroredPull(store, 3, { state: "merged", head: sha("c"), base: "main" });
      store.appendReview(PLANNER, { taskId: task, commitSha: sha("c"), verdict: "pass" });
      mirroredPull(store, 4, { state: "merged", head: sha("d"), base: "main" });
      store.recordWaiver(HUMAN, { taskId: task, commitSha: sha("d"), reason: "hotfix" });
      mirroredPull(store, 5, { state: "merged", head: sha("e"), base: "main" });
      store.appendReview(PLANNER, { taskId: task, commitSha: sha("e"), verdict: "fail" });
    });
    const finding = check();
    expect(finding.status).toBe("warn");
    expect(finding.details).toHaveLength(1);
    expect(finding.details![0]).toContain(`https://${REMOTE}/pull/5`);
  });

  test("a pull request merged into another branch, an open one, a closed one and one with no head are not named", () => {
    withStore(project, (store) => {
      mirroredPull(store, 6, { state: "merged", head: sha("f"), base: "release" });
      mirroredPull(store, 7, { state: "open", head: sha("1"), base: "main" });
      mirroredPull(store, 8, { state: "closed", head: sha("2"), base: "main" });
      mirroredPull(store, 9, { state: "merged", head: null, base: "main" });
    });
    expect(check().status).toBe("ok");
  });

  test("a pull request tmb opened for a feature branch takes the feature's base; reviewed, it is not named, unreviewed it is", () => {
    withStore(project, (store) => {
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
    const finding = check();
    expect(finding.details).toEqual([`https://${REMOTE}/pull/11 merged into main at head ${sha("4")} with no passing review or waiver in the record: a skipped review gate`]);
  });

  /** `count` pull requests merged into main with no review, numbered 1 up, so the newest has the highest number. */
  const mergeUngated = (count: number) =>
    withStore(project, (store) => {
      for (let number = 1; number <= count; number++) mirroredPull(store, number, { state: "merged", head: number.toString(16).padStart(40, "0"), base: "main" });
    });

  test("one skippedGates call asks the base branch of a repo once, however many of its gates it reads", () => {
    mergeUngated(25);
    const asked: (string | null)[] = [];
    const gates = withStore(project, (store) =>
      skippedGates(store, (repo) => {
        asked.push(repo);
        return "main";
      }),
    );
    expect(gates).toHaveLength(25);
    expect(asked).toHaveLength(1);
  });

  test("with 25 skipped gates, the details name the 10 newest and count the 15 older ones; the summary counts all 25", () => {
    mergeUngated(25);
    const finding = check();
    expect(finding.summary).toBe("25 pull requests merged into a base branch with no passing review or waiver on their head");
    expect(finding.details).toHaveLength(11);
    const named = finding.details!.slice(0, 10).map((line) => Number(line.match(/\/pull\/(\d+) /)![1]));
    expect(named).toEqual([16, 17, 18, 19, 20, 21, 22, 23, 24, 25]);
    expect(finding.details![10]).toBe("…and 15 older ones");
  });

  test("with 10 skipped gates, the details name all of them and count none left out", () => {
    mergeUngated(10);
    const finding = check();
    expect(finding.details).toHaveLength(10);
    expect(finding.details!.every((line) => line.includes("a skipped review gate"))).toBe(true);
  });

  test("with 11 skipped gates, the one older gate left out is counted as one", () => {
    mergeUngated(11);
    expect(check().details!.at(-1)).toBe("…and 1 older one");
  });
});

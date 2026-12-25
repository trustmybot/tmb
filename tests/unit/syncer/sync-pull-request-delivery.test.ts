// What a folded pull request settles: the row tmb made for it is the one the fold writes, and a merge
// ends a feature branch or truest task only when it delivered to the base branch.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { runTool, takeOutsideChanges } from "../../../src/engine/index.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";
import { type Changes, Folder } from "../../../src/syncer/index.ts";
import { git } from "../../lib/git.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { changes, REMOTE } from "./sync-fixtures.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const pr = (n: number) => `https://github.com/trustmybot/tmb/pull/${n}`;

let record: TestRecord;
let store: Store;

beforeEach(() => {
  record = openRecord();
  store = record.store;
});

afterEach(() => {
  record.close();
});

function query<T>(sql: string): T[] {
  const db = new Database(record.path, { readonly: true });
  try {
    return db.query(sql).all() as T[];
  } finally {
    db.close();
  }
}

test("the syncer's mirror of the address tmb holds links to tmb's row, names its author and makes no second one", () => {
  const feature = store.createFeature(PLANNER, { name: "feat/mirror", baseBranch: "dev", baseCommit: "abc1234" });
  // changes() holds pull request #2 on the remote.
  store.updateFeature(PLANNER, feature, { state: "pr_open", prUrl: pr(2), prHeadCommit: "abc1234" });
  const [made] = query<{ id: string }>("SELECT id FROM pull_requests");

  // The milestone, the issue and both comments: the one on pull request #2 sits on tmb's row.
  expect(new Folder(store, ".").fold(changes()).created).toBe(4);
  expect(query("SELECT id, feature_id, author, remote_id FROM pull_requests")).toEqual([{ id: made!.id, feature_id: feature, author: "octocat", remote_id: "P2" }]);
  expect(store.mirror.isOwnPullRequest(made!.id)).toBe(true);
  expect(store.mirror.findMirrored("pull_request", "P2")).toMatchObject({ id: made!.id, remote: REMOTE, url: pr(2) });
  expect(store.getFeature(feature)?.prUrl).toBe(pr(2));
  expect(store.listPullRequestComments(made!.id).map((comment) => comment.body)).toEqual(["on a pull request"]);

  // A second fold finds it by its remote id and writes nothing.
  const events = () => query("SELECT id FROM events WHERE record_kind = 'pull_request'").length;
  const before = events();
  new Folder(store, ".").fold(changes());
  expect(events()).toBe(before);
});

describe("a merged pull request settles the work it delivered to the base branch", () => {
  const MERGED_PR = pr(1);
  let tip: string;

  /** A repo at the project's folder whose origin reads as GitHub's, with work on `feat/x` and `tmb/t2`, reviewed and waiting. */
  beforeEach(() => {
    git(record.dir, "init", "-q", "-b", "main");
    git(record.dir, "config", "user.name", "t");
    git(record.dir, "config", "user.email", "t@example.com");
    writeFileSync(path.join(record.dir, "a.txt"), "a\n");
    git(record.dir, "add", "a.txt");
    git(record.dir, "commit", "-q", "-m", "first");
    git(record.dir, "remote", "add", "origin", "https://github.com/trustmybot/tmb.git");
    git(record.dir, "branch", "feat/x");
    git(record.dir, "branch", "tmb/t2");
    tip = git(record.dir, "rev-parse", "HEAD");
    record.set("base_branch", "main");
    record.set("sync", { issues: { state: "open" } });
  });

  /** An open feature branch holding one done task, passed at its tip. */
  function openFeature(): string {
    const id = store.createFeature(PLANNER, { name: "feat/x", baseBranch: "main", baseCommit: tip });
    store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: "agile" }), title: "t", state: "done", commitSha: tip, baseCommit: tip, featureId: id, branch: "tmb/t" });
    store.appendReview(PLANNER, { featureId: id, commitSha: tip, verdict: "pass" });
    return id;
  }

  function merged(baseBranch: string, headBranch: string): Changes {
    const at = "2026-01-01T00:00:00Z";
    return {
      milestones: [],
      issues: [],
      comments: [],
      pullRequests: [
        { remote: REMOTE, remoteId: "P1", gone: false, url: MERGED_PR, author: "octocat", createdAt: at, remoteUpdatedAt: at, number: 1, title: "t", body: "", state: "merged", draft: false, headCommit: tip, baseRemote: REMOTE, headRemote: REMOTE, baseBranch, headBranch, labels: [], assignees: [], milestoneRemoteId: null },
      ],
    };
  }

  for (const state of ["pr_open", "open"] as const) {
    test(`a reviewed ${state} feature merged into another destination is not settled`, () => {
      const id = openFeature();
      if (state === "pr_open") store.updateFeature(PLANNER, id, { state, prUrl: MERGED_PR });
      new Folder(store, ".").fold(merged("release", "feat/x"));
      expect(store.getFeature(id)!.state).toBe(state);
    });
  }

  test("tmb's own pull request merged into the base is settled, so the refusals above are the destination's", () => {
    const id = openFeature();
    store.updateFeature(PLANNER, id, { state: "pr_open", prUrl: MERGED_PR });
    new Folder(store, ".").fold(merged("main", "feat/x"));
    expect(store.getFeature(id)!.state).toBe("merged");
  });

  test("a truest task whose pull request merged into another destination stays in review", () => {
    const issueId = store.createIssue(PLANNER, { title: "truest" });
    const id = store.appendTask(PLANNER, { issueId, title: "own pull request", state: "in_review", commitSha: tip, baseCommit: tip, branch: "tmb/t2" });
    store.updateTask(PLANNER, id, { reviewMode: "truest" });
    store.updateTask(PLANNER, id, { prUrl: MERGED_PR });
    store.appendReview(PLANNER, { taskId: id, commitSha: tip, verdict: "pass" });
    new Folder(store, ".").fold(merged("release", "tmb/t2"));
    expect(store.getTask(id)!.state).toBe("in_review");
  });
});

describe("a pull request whose account the remote stops naming", () => {
  const FEATURE = "feat/x";

  beforeEach(() => {
    git(record.dir, "init", "-q", "-b", "main");
    git(record.dir, "remote", "add", "origin", "https://github.com/trustmybot/tmb.git");
    record.set("base_branch", "main");
  });

  /** One read of open pull request #1 from FEATURE, at `minute`: its title, body and the remote's time change with it. */
  const read = (author: string | null, minute: number): void => {
    const at = "2099-01-01T00:00:00Z";
    const [listed] = changes().pullRequests;
    const pullRequest = { ...listed!, remoteId: "P1", number: 1, url: pr(1), author, authorAssociation: "NONE", locked: false, title: `quokka ${minute}`, body: `quokka body ${minute}`, baseBranch: "main", headBranch: FEATURE, createdAt: at, remoteUpdatedAt: at.replace("00:00Z", `0${minute}:00Z`) };
    new Folder(store, ".").fold({ milestones: [], issues: [], comments: [], pullRequests: [pullRequest] });
  };
  const makeFeature = () => store.createFeature(PLANNER, { name: FEATURE, baseBranch: "main", baseCommit: "abc1234" });
  const row = () => store.mirror.findMirrored("pull_request", "P1")!;

  test.each([
    ["before", true],
    ["after", false],
  ])("a stranger's, linked %s the account is deleted, keeps its author, withholds its text and is told as theirs", async (_when, linkedFirst) => {
    if (linkedFirst) makeFeature();
    read("eve", 1);
    expect(row().link_source).toBe(linkedFirst ? "tmb" : null);
    read(null, 2);
    if (!linkedFirst) makeFeature();
    takeOutsideChanges(store);
    read(null, 3);

    expect(row()).toMatchObject({ link_source: "tmb", author: "eve", title: "quokka 3" });
    expect(store.mirror.isOwnPullRequest(row().id)).toBe(false);
    const answer = (await runTool("issue_get", store, PLANNER, { id: row().id }, { projectDir: record.dir })) as { pullRequest: unknown };
    expect(answer.pullRequest).toMatchObject({ remoteAuthor: "eve", authorAssociation: "NONE", textWithheld: expect.any(String) });
    expect(JSON.stringify(answer)).not.toContain("quokka");
    const told = takeOutsideChanges(store);
    expect(told).toContain(`opened by "eve" (NONE)`);
    expect(told).not.toContain("quokka");
  });

  test("a renamed account replaces the old name, and an author fills an empty one", () => {
    read(null, 1);
    expect(row().author).toBeNull();
    read("eve", 2);
    expect(row().author).toBe("eve");
    read("eve-new", 3);
    expect(row().author).toBe("eve-new");
  });
});

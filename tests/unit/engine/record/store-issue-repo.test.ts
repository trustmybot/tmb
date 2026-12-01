// Every issue names its repo (trustmybot/tmb#466): a local one the record's only repo, or its first task's.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Store } from "../../../../src/engine/record/index.ts";
import { HUMAN, PLANNER, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

function open(): Store {
  store = openTestStore();
  return store;
}

const repoIdOf = (path: string) => peek((db) => (db.query("SELECT id FROM repos WHERE path = ?").get(path) as { id: string } | null)?.id ?? null);
const issueUpdates = (id: string) => peek((db) => db.query("SELECT data FROM events WHERE record_kind = 'issue' AND record_id = ? AND type = 'updated'").all(id) as { data: string }[]);

describe("a local issue names the record's only repo (trustmybot/tmb#466)", () => {
  test("with exactly one repos row, a new issue names it", () => {
    const s = open();
    s.createFeature(PLANNER, { name: "feat/web", baseBranch: "main", baseCommit: "b0", repo: "web" });
    const issueId = s.createIssue(HUMAN, { title: "goal" });
    expect(s.getIssue(issueId)?.repoId).toBe(repoIdOf("web"));
  });

  test("with no repos row, a new issue names none", () => {
    const s = open();
    expect(peek((db) => db.query("SELECT count(*) AS n FROM repos").get())).toEqual({ n: 0 });
    const issueId = s.createIssue(HUMAN, { title: "goal" });
    expect(s.getIssue(issueId)?.repoId).toBeNull();
  });

  test("with several repos rows, a new issue names none", () => {
    const s = open();
    s.createFeature(PLANNER, { name: "feat/web", baseBranch: "main", baseCommit: "b0", repo: "web" });
    s.createFeature(PLANNER, { name: "feat/api", baseBranch: "main", baseCommit: "b0", repo: "api" });
    const issueId = s.createIssue(HUMAN, { title: "goal" });
    expect(s.getIssue(issueId)?.repoId).toBeNull();
  });

  test("an issue given a repo keeps it, even when the record holds one other", () => {
    const s = open();
    s.createFeature(PLANNER, { name: "feat/web", baseBranch: "main", baseCommit: "b0", repo: "web" });
    s.createFeature(PLANNER, { name: "feat/api", baseBranch: "main", baseCommit: "b0", repo: "api" });
    const api = repoIdOf("api");
    const issueId = s.createIssue(HUMAN, { title: "goal", repoId: api });
    expect(s.getIssue(issueId)?.repoId).toBe(api);
  });
});

describe("the first task on an issue with no repo gives it the task's (trustmybot/tmb#466)", () => {
  test("the issue takes the task's repo by one updated event, a later task changes nothing, and a rebuild agrees", () => {
    const s = open();
    const issueId = s.createIssue(HUMAN, { title: "goal" });
    expect(s.getIssue(issueId)?.repoId).toBeNull();
    s.appendTask(PLANNER, { issueId, title: "t", repo: "web" });
    const web = repoIdOf("web");
    expect(s.getIssue(issueId)?.repoId).toBe(web);
    expect(issueUpdates(issueId).map((event) => JSON.parse(event.data))).toEqual([{ repo_id: web }]);

    s.appendTask(PLANNER, { issueId, title: "t2", repo: "api" });
    expect(s.getIssue(issueId)?.repoId).toBe(web);
    expect(issueUpdates(issueId)).toHaveLength(1);

    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("a task that fails to be made leaves the issue without a repo: both writes are one transaction", () => {
    const s = open();
    const issueId = s.createIssue(HUMAN, { title: "goal" });
    const taskId = s.appendTask(PLANNER, { issueId: s.createIssue(HUMAN, { title: "other" }), title: "t", repo: "web" });
    expect(() => s.appendTask(PLANNER, { id: taskId, issueId, title: "t", repo: "web" })).toThrow();
    expect(s.getIssue(issueId)?.repoId).toBeNull();
    expect(issueUpdates(issueId)).toEqual([]);
  });

  test("a task in the project folder gives the issue the project folder's repo", () => {
    const s = open();
    const issueId = s.createIssue(HUMAN, { title: "goal" });
    s.appendTask(PLANNER, { issueId, title: "t" });
    expect(s.getIssue(issueId)?.repoId).toBe(repoIdOf("."));
  });

  test("an issue that already names a repo keeps it", () => {
    const s = open();
    s.createFeature(PLANNER, { name: "feat/web", baseBranch: "main", baseCommit: "b0", repo: "web" });
    const issueId = s.createIssue(HUMAN, { title: "goal" });
    const web = repoIdOf("web");
    expect(s.getIssue(issueId)?.repoId).toBe(web);
    s.appendTask(PLANNER, { issueId, title: "t", repo: "api" });
    expect(s.getIssue(issueId)?.repoId).toBe(web);
    expect(issueUpdates(issueId)).toEqual([]);
  });
});

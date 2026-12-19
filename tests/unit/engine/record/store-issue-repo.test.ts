// Every issue names its repo (trustmybot/tmb#466): one given none names the record's only repo, or, in a
// record with no repo yet, the project folder's; a record of several repos refuses it.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Store, ValueError } from "../../../../src/engine/record/index.ts";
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

const repoIdOf = (path: string) => peek((db) => (db.query("SELECT id FROM repos WHERE path = ?").get(path) as { id: string } | null)?.id);
const issueUpdates = (id: string) => peek((db) => db.query("SELECT data FROM events WHERE record_kind = 'issue' AND record_id = ? AND type = 'updated'").all(id) as { data: string }[]);

describe("an issue given no repo (trustmybot/tmb#466)", () => {
  test("with exactly one repos row, a new issue names it", () => {
    const s = open();
    s.createFeature(PLANNER, { name: "feat/web", baseBranch: "main", baseCommit: "b0", repo: "web" });
    const issueId = s.createIssue(HUMAN, { title: "goal" });
    expect(s.getIssue(issueId)?.repoId).toBe(repoIdOf("web"));
  });

  test("with no repos row, a new issue names the project folder's, made by a repo event, and a rebuild agrees", () => {
    const s = open();
    expect(peek((db) => db.query("SELECT count(*) AS n FROM repos").get())).toEqual({ n: 0 });
    const issueId = s.createIssue(HUMAN, { title: "goal" });
    const folder = repoIdOf(".");
    expect(folder).toBeDefined();
    expect(s.getIssue(issueId)?.repoId).toBe(folder);
    expect(peek((db) => db.query("SELECT data FROM events WHERE record_kind = 'repo'").all())).toEqual([{ data: JSON.stringify({ path: "." }) }]);
    // A second issue reuses the row.
    expect(s.getIssue(s.createIssue(HUMAN, { title: "another" }))?.repoId).toBe(folder);
    expect(peek((db) => db.query("SELECT count(*) AS n FROM repos").get())).toEqual({ n: 1 });
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("with several repos rows, a new issue is refused, naming them, and nothing is written", () => {
    const s = open();
    s.createFeature(PLANNER, { name: "feat/web", baseBranch: "main", baseCommit: "b0", repo: "web" });
    s.createFeature(PLANNER, { name: "feat/api", baseBranch: "main", baseCommit: "b0", repo: "api" });
    const before = peek(snapshot);
    expect(() => s.createIssue(HUMAN, { title: "goal" })).toThrow(new ValueError("the record holds 2 repos (api, web); name the one this issue is of with repo"));
    expect(peek(snapshot)).toEqual(before);
  });

  test("an issue given a repo keeps it, even when the record holds one other", () => {
    const s = open();
    s.createFeature(PLANNER, { name: "feat/web", baseBranch: "main", baseCommit: "b0", repo: "web" });
    s.createFeature(PLANNER, { name: "feat/api", baseBranch: "main", baseCommit: "b0", repo: "api" });
    const api = repoIdOf("api");
    const issueId = s.createIssue(HUMAN, { title: "goal", repoId: api! });
    expect(s.getIssue(issueId)?.repoId).toBe(api);
  });
});

describe("a task on an issue (trustmybot/tmb#466)", () => {
  test("an issue keeps its repo when a task names another", () => {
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

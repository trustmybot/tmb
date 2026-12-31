// An issue's intent, read from the record's parent links: the top-level parent, wherever the walk up ends, and which
// intents a task's, a feature branch's and a pull request's issues give it.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import { workIntents } from "../../../src/dashboard/record/intents.ts";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { appendProgressTask } from "./record-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/o/r";

let record: TestRecord;
let store: Store;
let db: Database;
const named = new Map<string, string>();

function issue(title: string, parent?: string): string {
  const id = store.createIssue(HUMAN, { title, body: "" });
  named.set(title, id);
  if (parent !== undefined) store.linkIssues(id, "parent", named.get(parent)!, HUMAN);
  return id;
}
const intentOf = (title: string) => workIntents(db).of({ issue: named.get(title) }).map((intent) => intent.title);

beforeAll(() => {
  record = openRecord();
  ({ store } = record);
  issue("Goal");
  issue("Child", "Goal");
  issue("Grandchild", "Child");
  issue("Lone");
  issue("Blocked");
  store.linkIssues(named.get("Blocked")!, "blocked_by", named.get("Goal")!, HUMAN);
  issue("Moved out", "Goal");
  store.unlinkIssues(named.get("Moved out")!, "parent", named.get("Goal")!, HUMAN);
  issue("Two parents", "Child");
  store.linkIssues(named.get("Two parents")!, "parent", named.get("Lone")!, HUMAN);
  store.unlinkIssues(named.get("Two parents")!, "parent", named.get("Lone")!, HUMAN);
  issue("Round 1");
  issue("Round 2", "Round 1");
  issue("Round 3", "Round 2");
  store.linkIssues(named.get("Round 1")!, "parent", named.get("Round 3")!, HUMAN);
  issue("Orphan");
  issue("Orphan's child", "Orphan");
  issue("Lost");
  store.updateIssue(HUMAN, named.get("Goal")!, { state: "closed" });
  db = new Database(record.path);
  db.run("PRAGMA foreign_keys = OFF");
  for (const title of ["Orphan", "Lost"]) {
    const link = db.query("SELECT * FROM issue_links LIMIT 1").get() as Record<string, string>;
    const row = { ...link, id: `gone-${title}`, issue_id: named.get(title)!, kind: "parent", target_id: `no-issue-${title}`, removed_at: null };
    db.query(`INSERT INTO issue_links (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row));
  }
});

afterAll(() => {
  db.close();
  record.close();
});

describe("an issue's intent", () => {
  test("is its top-level parent, for a child and a grandchild alike, and an issue with children and no parent is its own", () => {
    expect(["Child", "Grandchild", "Goal", "Two parents"].map(intentOf)).toEqual([["Goal"], ["Goal"], ["Goal"], ["Goal"]]);
  });

  test("is none for an issue with no parent and no children, a removed link and a link of another kind not counted", () => {
    expect(["Lone", "Blocked", "Moved out"].map(intentOf)).toEqual([[], [], []]);
  });

  test("a cycle and a parent the record does not hold end the walk at the last issue found", () => {
    expect(["Round 1", "Round 2", "Round 3"].map(intentOf)).toEqual([["Round 2"], ["Round 3"], ["Round 1"]]);
    expect(["Orphan's child", "Orphan", "Lost"].map(intentOf)).toEqual([["Orphan"], ["Orphan"], []]);
  });

  test("lists each intent once, with its state", () => {
    const { all } = workIntents(db);
    expect(all.map(({ title }) => title)).toEqual(["Goal", "Orphan", "Round 1", "Round 2", "Round 3"]);
    expect(all[0]).toEqual({ id: named.get("Goal")!, title: "Goal", state: "closed" });
  });

  test("an issue's page names it with its status and priority, but not on the intent itself nor on an issue with none", () => {
    const pageIntent = (title: string) => new RecordQueries(db).issueDetail(named.get(title)!)!.intent;
    expect(pageIntent("Grandchild")).toEqual({ id: named.get("Goal")!, title: "Goal", state: "closed", status: "done", status_category: "completed", priority: null });
    expect([pageIntent("Goal"), pageIntent("Lone")]).toEqual([null, null]);
  });
});

test("a pull request has the intents of its task's issue, its feature branch's issues and those it closes, each once", () => {
  const repoId = store.registerRepo(HUMAN, "tools");
  const mirrored = store.mirror.createMirrored(SYNCER, "issue", { title: "Mirrored", body: "", repo_id: repoId, state: "open", remote: REMOTE, remote_id: "I5", remote_url: `https://${REMOTE}/issues/5` });
  store.linkIssues(mirrored, "parent", named.get("Goal")!, HUMAN);
  const feature = store.createFeature(PLANNER, { name: "feat/two", baseBranch: "dev", baseCommit: "base", repo: "tools" });
  const task = appendProgressTask(store, PLANNER, named.get("Grandchild")!, feature);
  appendProgressTask(store, PLANNER, named.get("Orphan's child")!, feature);
  const pull = (number: number, fields: Record<string, unknown>) => store.mirror.createMirrored(SYNCER, "pull_request", { url: `https://${REMOTE}/pull/${number}`, repo_id: repoId, state: "open", remote: REMOTE, remote_id: `P${number}`, ...fields });
  const pulls = [pull(1, { task_id: task, link_source: "tmb" }), pull(2, { feature_id: feature, link_source: "tmb" }), pull(3, { closes: JSON.stringify([5, 99]) }), pull(4, {})];
  const rows = new Map(new RecordQueries(db).pullRequests().map((row) => [row.id, row.intents.map(({ title }) => title).sort()]));
  expect(pulls.map((id) => rows.get(id))).toEqual([["Goal"], ["Goal", "Orphan"], ["Goal"], []]);
});

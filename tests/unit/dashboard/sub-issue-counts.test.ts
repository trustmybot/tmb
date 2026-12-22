// The Issues list's read counts each issue's sub-issues, closed of total, from the record's live parent
// links in one read: a removed link and a link of another kind are not counted.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import { type Actor, openProjectStore, projectDbPath, type Store } from "../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };

let project: string;
let store: Store;
let db: Database;
let parent: string;
let children: string[];

const issue = (title: string) => store.createIssue(HUMAN, { title, body: "" });
const counts = () => new Map(new RecordQueries(db).issues().map((i) => [i.id, [i.sub_issues_closed, i.sub_issue_count]]));

beforeAll(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-sub-issue-counts-")));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  parent = issue("parent");
  children = ["first", "second", "third"].map(issue);
  for (const child of children) store.linkIssues(child, "parent", parent, HUMAN);
  store.linkIssues(issue("blocked"), "blocked_by", parent, HUMAN);
  store.updateIssue(HUMAN, children[0]!, { state: "closed" });
  db = new Database(projectDbPath(project), { readonly: true });
});

afterAll(() => {
  db.close();
  store.close();
  rmSync(project, { recursive: true, force: true });
});

test("a parent counts its sub-issues closed of total, and every other issue counts 0 of 0", () => {
  const read = counts();
  expect(read.get(parent)).toEqual([1, 3]);
  expect([...read].filter(([id]) => id !== parent).map(([, n]) => n)).toEqual([[0, 0], [0, 0], [0, 0], [0, 0]]);
});

test("a removed parent link is not counted", () => {
  store.unlinkIssues(children[0]!, "parent", parent, HUMAN);
  expect(counts().get(parent)).toEqual([0, 2]);
});

// issue_get carries the goal above an issue as `intent` (docs/architecture/ISSUES.md, IP-1, IP-2): the
// milestone with its description, and the parents nearest first through live parent links, read-only.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { discussionAppend, INTENT_PARENT_DEPTH, issueCreate, issueGet } from "../../../../../src/engine/tools/handlers/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-issue-intent-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const db = () => (store as unknown as { db: Database }).db;
const issue = (title: string, milestone?: string) => issueCreate(store, HUMAN, { title, ...(milestone === undefined ? {} : { milestone }) }).id;
const parentOf = (child: string, parent: string) => store.linkIssues(child, "parent", parent, HUMAN);
const decide = (issueId: string, body: string) => discussionAppend(store, HUMAN, { issue_id: issueId, kind: "decision", body });

describe("issue_get's intent", () => {
  test("an unrelated newer decision does not hide the parent's constraint or its earlier decision still in force", () => {
    const parent = issueCreate(store, HUMAN, { title: "Reports", body: "Constraint: reports never leave the tenant." }).id;
    const child = issue("Download a report");
    parentOf(child, parent);
    const noUploads = decide(parent, "No uploads");
    const csvExport = decide(parent, "CSV export");

    const [entry] = issueGet(store, HUMAN, { id: child }).intent.parents;
    expect(entry!.body).toBe("Constraint: reports never leave the tenant.");
    expect(entry!.decisions).toEqual([noUploads, csvExport]);
    expect(entry!.decisions.map((decision) => decision.body)).toEqual(["No uploads", "CSV export"]);
    expect(entry!.decisions[0]).toMatchObject({ id: noUploads.id, createdBy: HUMAN });
    expect(entry!.newestDecision).toEqual(csvExport);
  });

  test("each parent carries the author its attribution line named, as the issue itself does; one with no line has none", () => {
    const signed = issue("Signed parent");
    const plain = issue("Plain parent");
    const child = issue("Child");
    parentOf(child, signed);
    parentOf(signed, plain);
    db().query("UPDATE issues SET decided_by = 'planner', agent_family = 'Claude' WHERE id = ?").run(signed);

    const [first, second] = issueGet(store, HUMAN, { id: child }).intent.parents;
    expect(first!.author).toBe("planner (Claude)");
    expect(first!.author).toBe(issueGet(store, HUMAN, { id: signed }).issue.author!);
    expect(second).not.toHaveProperty("author");
  });

  test("a parent's notes are not among its decisions", () => {
    const parent = issue("Parent");
    const child = issue("Child");
    parentOf(child, parent);
    discussionAppend(store, HUMAN, { issue_id: parent, kind: "note", body: "just a note" });
    const go = decide(parent, "Go");
    expect(issueGet(store, HUMAN, { id: child }).intent.parents[0]!.decisions).toEqual([go]);
  });

  test("an issue with no milestone and no parent has an empty intent", () => {
    expect(issueGet(store, HUMAN, { id: issue("Alone") }).intent).toEqual({ milestone: null, parents: [] });
  });

  test("carries the milestone's title and description, and a blank description reads as null", () => {
    const withText = issue("Search", "v1");
    db().query("UPDATE milestones SET description = ? WHERE title = 'v1'").run("Ship search to every user");
    expect(issueGet(store, HUMAN, { id: withText }).intent.milestone).toEqual({ title: "v1", description: "Ship search to every user" });

    const blank = issue("Export", "v2");
    expect(issueGet(store, HUMAN, { id: blank }).intent.milestone).toEqual({ title: "v2", description: null });
  });

  test("lists two parent levels nearest first, each with its newest decision", () => {
    const goal = issue("Grow the audience");
    const epic = issue("Search");
    const leaf = issue("Index titles");
    parentOf(leaf, epic);
    parentOf(epic, goal);
    const oldGoal = decide(goal, "Old goal");
    const goalDecision = decide(goal, "Reach 1,000 users");
    const epicDecision = decide(epic, "Use FTS5");

    expect(issueGet(store, HUMAN, { id: leaf }).intent.parents).toEqual([
      { id: epic, ref: null, title: "Search", state: "open", body: "", decisions: [epicDecision], newestDecision: epicDecision },
      { id: goal, ref: null, title: "Grow the audience", state: "open", body: "", decisions: [oldGoal, goalDecision], newestDecision: goalDecision },
    ]);
  });

  test("a parent with no decision has a null newest decision", () => {
    const parent = issue("Parent");
    const child = issue("Child");
    parentOf(child, parent);
    expect(issueGet(store, HUMAN, { id: child }).intent.parents).toEqual([{ id: parent, ref: null, title: "Parent", state: "open", body: "", decisions: [], newestDecision: null }]);
  });

  test("a parent cycle stops at the first issue already seen", () => {
    const a = issue("A");
    const b = issue("B");
    const c = issue("C");
    parentOf(a, b);
    parentOf(b, c);
    parentOf(c, a);
    expect(issueGet(store, HUMAN, { id: a }).intent.parents.map((parent) => parent.id)).toEqual([b, c]);
  });

  test("follows at most the parent depth limit", () => {
    const chain = Array.from({ length: INTENT_PARENT_DEPTH + 3 }, (_, index) => issue(`Level ${index}`));
    for (let index = 0; index < chain.length - 1; index++) parentOf(chain[index]!, chain[index + 1]!);
    const parents = issueGet(store, HUMAN, { id: chain[0]! }).intent.parents;
    expect(INTENT_PARENT_DEPTH).toBe(10);
    expect(parents.map((parent) => parent.id)).toEqual(chain.slice(1, INTENT_PARENT_DEPTH + 1));
  });

  test("a removed parent link is not followed, and a child pointing at the issue is not a parent", () => {
    const parent = issue("Parent");
    const middle = issue("Middle");
    const child = issue("Child");
    parentOf(middle, parent);
    parentOf(child, middle);
    store.unlinkIssues(middle, "parent", parent, HUMAN);
    expect(issueGet(store, HUMAN, { id: middle }).intent.parents).toEqual([]);
    expect(issueGet(store, HUMAN, { id: child }).intent.parents.map((found) => found.id)).toEqual([middle]);
  });

  test("resolves a parent by its id, never by its title", () => {
    const real = issue("Same title");
    issue("Same title");
    const child = issue("Child");
    parentOf(child, real);
    expect(issueGet(store, HUMAN, { id: child }).intent.parents.map((found) => found.id)).toEqual([real]);
  });

  test("a mirrored parent carries its ref", () => {
    const remoteParent = store.mirror.createMirrored(SYNCER, "issue", {
      title: "Remote goal",
      body: "",
      state: "open",
      remote: "github.com/owner/repo",
      remote_id: "I_owner_repo_7",
      remote_url: "https://github.com/owner/repo/issues/7",
      remote_updated_at: "2026-12-01T00:00:00Z",
    });
    const child = issue("Local child");
    parentOf(child, remoteParent);
    expect(issueGet(store, HUMAN, { id: child }).intent.parents).toEqual([
      { id: remoteParent, ref: "owner/repo#7", title: "Remote goal", state: "open", body: "", decisions: [], newestDecision: null },
    ]);
    expect(issueGet(store, HUMAN, { id: remoteParent }).intent).toEqual({ milestone: null, parents: [] });
  });

  test("the call writes nothing to the record", () => {
    const parent = issue("Parent", "v1");
    const child = issue("Child", "v1");
    parentOf(child, parent);
    decide(parent, "Go");
    const counts = () =>
      ["events", "issues", "issue_links", "milestones", "comments"].map((table) => (db().query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
    const before = counts();
    const lastEvent = () => db().query("SELECT id FROM events ORDER BY id DESC LIMIT 1").get();
    const newest = lastEvent();
    issueGet(store, HUMAN, { id: child });
    expect(counts()).toEqual(before);
    expect(lastEvent()).toEqual(newest);
  });
});

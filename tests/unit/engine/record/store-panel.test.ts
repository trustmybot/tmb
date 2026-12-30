// Schema version 66: a feature branch keeps the panel review approved at one of its commits, and a panel reviewer's
// report is a review row that no read of verdicts gives. A version-65 record opens upgraded equal to a fresh one.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { type Actor, openStore, PANEL_REPORT, panelAt, SCHEMA_VERSION, type Store, ValueError } from "../../../../src/engine/record/index.ts";
import { dbPath, downgradePanelToV65, expectRebuildEqual, HUMAN, openTestStore, peek, PLANNER, snapshot, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const TIP = "a".repeat(40);
const OLD = "b".repeat(40);
const PANEL = { commit: TIP, hosts: ["claude-code", "codex"], approval: "Yes, run the panel", at: "2026-12-24T10:00:00.000Z", base: OLD };
const reviewerOn = (host: string): Actor => ({ kind: "agent", role: "reviewer", host });
const feature = (s: Store, name = "feat/goal") => s.createFeature(HUMAN, { name, baseBranch: "main", baseCommit: OLD });
function report(s: Store, featureId: string, host: string, model: string, text: string): string {
  const runId = s.appendRun(reviewerOn(host), { role: "reviewer", featureId });
  const id = s.appendReview(reviewerOn(host), { featureId, commitSha: TIP, verdict: PANEL_REPORT, findings: [{ text, blocking: true }], runId });
  s.endRun(reviewerOn(host), runId, { outcome: "finished", model });
  return id;
}

test("a v65 record upgraded equals a fresh one, in its rows, its events and its schema, with panel NULL on every old feature branch", () => {
  const current = openTestStore();
  current.appendReview(HUMAN, { featureId: feature(current), commitSha: TIP, verdict: "pass" });
  current.close();
  const schema = (db: Database) => db.query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE tbl_name = 'features' ORDER BY name").all();
  const read = (db: Database) => ({ rows: snapshot(db), events: db.query("SELECT * FROM events ORDER BY id").all(), schema: schema(db) });
  const fresh = peek(read);
  const db = new Database(dbPath);
  try {
    downgradePanelToV65(db);
    expect(schema(db)).not.toEqual(fresh.schema);
    db.run("PRAGMA user_version = 65");
  } finally {
    db.close();
  }
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  expect(peek(read)).toEqual(fresh);
  expect((fresh.rows.features as { panel: unknown }[]).map(({ panel }) => panel)).toEqual([null]);
  expect(peek((now) => now.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  expectRebuildEqual(store);
});

test("a panel holds at its own commit only, is kept by a later change of the branch, and is back after a rebuild with its reports", () => {
  store = openTestStore();
  const id = feature(store);
  expect(store.getFeature(id)!.panel).toBeNull();
  expect(panelAt(store.getFeature(id)!, TIP)).toBeNull();
  store.updateFeature(PLANNER, id, { panel: PANEL });
  store.updateFeature(PLANNER, id, { state: "pr_open" });
  report(store, id, "codex", "m-1", "It drops a row.");
  expectRebuildEqual(store);
  const held = store.findFeature("feat/goal")!;
  expect(held.panel).toEqual(PANEL);
  expect(panelAt(held, TIP)).toEqual(PANEL);
  expect(panelAt(held, OLD)).toBeNull();
  store.updateFeature(PLANNER, id, { panel: null });
  expect(store.getFeature(id)!.panel).toBeNull();
});

test("a branch's panel reports come oldest first with their run's host and model, and no list of verdicts holds one", () => {
  store = openTestStore();
  const s = store;
  const id = feature(s);
  report(s, feature(s, "feat/other"), "codex", "m-0", "Another branch's.");
  report(s, id, "claude-code", "m-1", "It drops a row.");
  const pass = s.appendReview(HUMAN, { featureId: id, commitSha: TIP, verdict: "pass" });
  const last = report(s, id, "codex", "m-2", "It is slow.");
  const reports = s.listPanelReports(id);
  expect(reports.map(({ runId, findings }) => [s.getRun(runId!)!.host, s.getRun(runId!)!.model, findings])).toEqual([
    ["claude-code", "m-1", [{ text: "It drops a row.", blocking: true }]],
    ["codex", "m-2", [{ text: "It is slow.", blocking: true }]],
  ]);
  for (const verdicts of [s.listFeatureReviews(id), s.listCommitReviews(TIP), s.listReviews()]) expect(verdicts.map((review) => review.id)).toEqual([pass]);
  // What the run wrote is its report, so the run did its work.
  expect(s.listRunReviews(reports[1]!.runId!).map((review) => review.id)).toEqual([last]);
});

test("a panel report of a task, or with no run, is refused", () => {
  store = openTestStore();
  const s = store;
  const taskId = s.appendTask(PLANNER, { issueId: s.createIssue(HUMAN, { title: "Goal" }), title: "Work", state: "in_progress" });
  const runId = s.appendRun(reviewerOn("codex"), { role: "reviewer" });
  expect(() => s.appendReview(HUMAN, { taskId, commitSha: TIP, verdict: PANEL_REPORT, runId })).toThrow(ValueError);
  expect(() => s.appendReview(HUMAN, { featureId: feature(s), commitSha: TIP, verdict: PANEL_REPORT })).toThrow("run none");
});

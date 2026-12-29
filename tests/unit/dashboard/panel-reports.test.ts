// A panel reviewer's report in the dashboard's reads: a task's page gives it with its findings and its run, and every
// figure of passes and fails, and what says a commit passed its review, is the same with it as without it.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { appendPassReview, appendProgressTask } from "./record-fixtures.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const reviewerOn = (host: string): Actor => ({ kind: "agent", role: "reviewer", host });
const TIP = "a".repeat(40);
const SCOPE = { period: { from: null, to: "2100-01-01" }, tzOffset: 0, filters: { role: [], vendor: [], family: [], model: [], model_id: [], effort: [], billing: [], intent: [] } };
const FINDINGS = [{ text: "It drops a row.", blocking: true }];

let record: TestRecord;
let store: Store;
let db: Database;
let queries: RecordQueries;
let featureId: string;
let taskId: string;

beforeEach(() => {
  record = openRecord();
  ({ store } = record);
  db = new Database(record.path, { readonly: true });
  queries = new RecordQueries(db, () => () => TIP);
  featureId = store.createFeature(PLANNER, { name: "feat/goal", baseBranch: "main", baseCommit: "0".repeat(40) });
  taskId = appendProgressTask(store, PLANNER, store.createIssue(PLANNER, { title: "Goal" }), featureId);
});
afterEach(() => {
  db.close();
  record.close();
});

function report(host: string, model: string): void {
  const runId = store.appendRun(reviewerOn(host), { role: "reviewer", featureId });
  store.appendReview(reviewerOn(host), { featureId, commitSha: TIP, verdict: "panel", findings: FINDINGS, runId });
  store.endRun(reviewerOn(host), runId, { outcome: "finished", model });
}

function figures() {
  const { verdicts, reviewed, passedFirst, attempts, notMeasured, rework, reviewFailures } = queries.insights.insightQuality(SCOPE);
  return { verdicts, reviewed, passedFirst, attempts: attempts.map((held) => held.attempts), notMeasured, pullRequests: rework.pullRequests, notInPullRequest: rework.notInPullRequest, reviewFailures };
}
const waiting = () => queries.insights.insightFlow(record.dir, SCOPE).waiting.work.rows;

test("a task's page gives each report of its branch with its findings and its run's host and model", () => {
  report("claude-code", "opus");
  report("codex", "gpt");
  expect(queries.taskDetail(taskId)!.reviews).toMatchObject([
    { verdict: "panel", findings: FINDINGS, run: { host: "claude-code", model: "opus" } },
    { verdict: "panel", findings: FINDINGS, run: { host: "codex", model: "gpt" } },
  ]);
});

test("no pass or fail figure counts a report, alone or beside a verdict", () => {
  store.updateFeature(PLANNER, featureId, { prUrl: "https://github.com/o/r/pull/1", state: "pr_open" });
  const none = figures();
  report("codex", "gpt");
  expect(figures()).toEqual(none);
  appendPassReview(store, reviewerOn("claude-code"), TIP, { featureId }, null);
  const passed = figures();
  expect(passed).toMatchObject({ verdicts: { pass: 1, fail: 0 }, reviewed: 1, passedFirst: 1, attempts: [1], notMeasured: 0 });
  report("codex", "gpt");
  expect(figures()).toEqual(passed);
});

test("a tip waits on the user since its pass, which reports before and after it neither give nor take away", () => {
  report("codex", "gpt");
  expect(waiting()).toEqual([]);
  store.backdated("2099-01-01T01:00:00.000Z", () => appendPassReview(store, reviewerOn("claude-code"), TIP, { featureId }, null));
  report("codex", "gpt");
  expect(waiting()).toMatchObject([{ id: featureId, since: "2099-01-01T01:00:00.000Z" }]);
});

test("a remote check that failed on a commit with a report after its pass is still one that passed review", () => {
  store.updateFeature(PLANNER, featureId, { prUrl: "https://github.com/o/r/pull/1", state: "pr_open" });
  const { id } = store.mirror.pullRequestAt("https://github.com/o/r/pull/1")!;
  store.recordFailedChecks(SYNCER, id, [{ remoteId: "1", name: "test", headCommit: TIP, conclusion: "failure", endedAt: "2099-01-01T00:00:00Z", url: null }]);
  const escaped = () => queries.failedChecks(10).map((check) => check.escaped_review);
  report("codex", "gpt");
  expect(escaped()).toEqual([false]);
  appendPassReview(store, reviewerOn("claude-code"), TIP, { featureId }, null);
  report("codex", "gpt");
  expect(escaped()).toEqual([true]);
});

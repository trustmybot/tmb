// The Runs & Gates reads name each run's feature branch: the one its own row names, else its task's,
// and none only when neither names one. A check run's row never names one itself.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { NO_RUN_FILTERS } from "../../../src/dashboard/record/run-filters.ts";
import { RUN_SQL } from "../../../src/dashboard/record/work-reader.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const STARTED = "2026-01-01T10:00:00.000Z";

describe("a run's feature branch", () => {
  let record: TestRecord;
  let store: Store;
  let db: Database;
  let queries: RecordQueries;
  let tasksFeature: string;
  let runsFeature: string;
  let taskOnFeature: string;
  let taskOnNone: string;

  beforeAll(() => {
    record = openRecord();
    ({ store } = record);
    const issueId = store.createIssue(PLANNER, { title: "An issue" });
    tasksFeature = store.createFeature(PLANNER, { name: "feat/task", baseBranch: "main", baseCommit: COMMIT });
    runsFeature = store.createFeature(PLANNER, { name: "feat/run", baseBranch: "main", baseCommit: COMMIT });
    taskOnFeature = store.appendTask(PLANNER, { issueId, title: "On a feature branch", state: "in_progress", featureId: tasksFeature, kind: "code" });
    taskOnNone = store.appendTask(PLANNER, { issueId, title: "On none", state: "in_progress", kind: "code" });
    db = new Database(record.path, { readonly: true });
    queries = new RecordQueries(db);
  });

  afterAll(() => {
    db.close();
    record.close();
  });

  const agentRun = (taskId: string, featureId?: string) => {
    const id = store.appendRun(WORKER, { taskId, role: "worker", startedAt: STARTED });
    if (featureId !== undefined) store.setRunFeature(WORKER, id, featureId);
    return queries.runs(50).find((r) => r["id"] === id);
  };
  const checkRun = (taskId: string) => {
    const id = store.appendCheckRun(WORKER, { taskId, commitSha: COMMIT, startedAt: STARTED });
    return queries.checkRuns(50).find((r) => r["id"] === id);
  };

  test("is its task's when the run names none, for an agent run and a check run alike", () => {
    const named = { feature_id: tasksFeature, feature_name: "feat/task" };
    expect(agentRun(taskOnFeature)).toMatchObject(named);
    expect(checkRun(taskOnFeature)).toMatchObject(named);
  });

  test("is the run's own when it names one, whatever its task's", () => {
    const named = { feature_id: runsFeature, feature_name: "feat/run" };
    expect(agentRun(taskOnFeature, runsFeature)).toMatchObject(named);
    expect(agentRun(taskOnNone, runsFeature)).toMatchObject(named);
  });

  test("is none when neither the run nor its task names one", () => {
    const none = { feature_id: null, feature_name: null };
    expect(agentRun(taskOnNone)).toMatchObject(none);
    expect(checkRun(taskOnNone)).toMatchObject(none);
  });

  test("is the one its first review judged when a reviewer's run names none and holds two reviews", () => {
    const runId = store.appendRun(REVIEWER, { role: "reviewer", startedAt: STARTED });
    for (const featureId of [runsFeature, tasksFeature]) store.appendReview(REVIEWER, { featureId, commitSha: COMMIT, verdict: "pass", findings: [], runId });
    expect(queries.runs(50).filter((r) => r["id"] === runId)).toMatchObject([{ feature_id: runsFeature, feature_name: "feat/run" }]);
  });

  test("is read for all runs without searching the reviews once per run", () => {
    const plan = db.query<{ id: number; parent: number; detail: string }, []>(`EXPLAIN QUERY PLAN ${RUN_SQL}`).all();
    const perRow = new Set(plan.filter(({ detail }) => detail.startsWith("CORRELATED")).map(({ id }) => id));
    for (const { id, parent } of plan) if (perRow.has(parent)) perRow.add(id);
    expect(plan.filter(({ detail }) => /\breviews\b/.test(detail))).not.toEqual([]);
    expect(plan.filter(({ id, detail }) => perRow.has(id) && /\breviews\b/.test(detail))).toEqual([]);
  });
});

test("a check the user ran is found by the name the page shows and by the stored one", () => {
  const record = openRecord();
  const db = new Database(record.path, { readonly: true });
  try {
    const issueId = record.store.createIssue(PLANNER, { title: "An issue" });
    const taskId = record.store.appendTask(PLANNER, { issueId, title: "A task", state: "in_progress", kind: "code" });
    const id = record.store.appendCheckRun({ kind: "human" }, { taskId, commitSha: COMMIT, startedAt: STARTED });
    record.store.appendCheckRun(WORKER, { taskId, commitSha: COMMIT, startedAt: STARTED });
    for (const search of ["user", "human"]) {
      const { rows } = new RecordQueries(db).runList({ filters: { ...NO_RUN_FILTERS, search }, sort: { key: "started_at", desc: true }, offset: 0 });
      expect(rows.map(({ row }) => row.id)).toEqual([id]);
    }
  } finally {
    db.close();
    record.close();
  }
});

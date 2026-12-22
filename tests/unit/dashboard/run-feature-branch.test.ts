// The Runs & Gates reads name each run's feature branch: the one its own row names, else its task's,
// and none only when neither names one. A check run's row never names one itself.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import { type Actor, openProjectStore, projectDbPath, type Store } from "../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const STARTED = "2026-01-01T10:00:00.000Z";

describe("a run's feature branch", () => {
  let project: string;
  let store: Store;
  let db: Database;
  let queries: RecordQueries;
  let tasksFeature: string;
  let runsFeature: string;
  let taskOnFeature: string;
  let taskOnNone: string;

  beforeAll(() => {
    project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-run-feature-")));
    const opened = openProjectStore(project, { create: true });
    if (!opened.ok) throw opened.error;
    store = opened.store;
    const issueId = store.createIssue(PLANNER, { title: "An issue" });
    tasksFeature = store.createFeature(PLANNER, { name: "feat/task", baseBranch: "main", baseCommit: COMMIT });
    runsFeature = store.createFeature(PLANNER, { name: "feat/run", baseBranch: "main", baseCommit: COMMIT });
    taskOnFeature = store.appendTask(PLANNER, { issueId, title: "On a feature branch", state: "in_progress", featureId: tasksFeature, kind: "code" });
    taskOnNone = store.appendTask(PLANNER, { issueId, title: "On none", state: "in_progress", kind: "code" });
    db = new Database(projectDbPath(project), { readonly: true });
    queries = new RecordQueries(db);
  });

  afterAll(() => {
    db.close();
    store.close();
    rmSync(project, { recursive: true, force: true });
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
});

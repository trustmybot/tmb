// The task list counts each task's agent runs of every role in one read of the record: a task with
// none reads 0, and neither a check run nor a run that names no task is counted.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import { type Actor, openProjectStore, projectDbPath, type Store } from "../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const agent = (role: "planner" | "worker" | "reviewer"): Actor => ({ kind: "agent", role, host: "claude-code" });
const STARTED = "2026-01-01T10:00:00.000Z";

let project: string;
let store: Store;
let db: Database;
let busy: string;
let idle: string;

beforeAll(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-task-agent-runs-")));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  const issueId = store.createIssue(agent("planner"), { title: "Dark mode", body: "" });
  busy = store.appendTask(agent("planner"), { issueId, title: "busy", state: "open", kind: "code" });
  idle = store.appendTask(agent("planner"), { issueId, title: "idle", state: "open", kind: "code" });
  for (const role of ["worker", "worker", "reviewer"] as const) store.appendRun(agent(role), { taskId: busy, role, startedAt: STARTED });
  store.appendRun(agent("planner"), { role: "planner", startedAt: STARTED });
  store.appendCheckRun(agent("worker"), { taskId: idle, commitSha: "0123456789abcdef0123456789abcdef01234567", startedAt: STARTED });
  db = new Database(projectDbPath(project), { readonly: true });
});

afterAll(() => {
  db.close();
  store.close();
  rmSync(project, { recursive: true, force: true });
});

test("each task has its number of agent runs, every role counted and 0 for none", () => {
  expect(new RecordQueries(db).tasks().map((t) => [t.id, t.agent_runs])).toEqual([
    [busy, 3],
    [idle, 0],
  ]);
});

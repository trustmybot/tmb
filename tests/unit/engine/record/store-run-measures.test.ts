// Schema version 25 (trustmybot/tmb#256, trustmybot/tmb#254): a run names its host, the stopped run it
// resumes, why it stopped and where its usage came from, with its tool calls; a session's end writes its
// own tokens.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RecordQueries } from "../../../../src/dashboard/record/index.ts";
import { decide, handleEvent, openProjectStore, projectDbPath, writeSetting } from "../../../../src/engine/index.ts";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { SCHEMA_VERSION, type Store, ValueError, openStore } from "../../../../src/engine/record/index.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { featureStart, issueCreate, taskDrop, taskStart } from "../../../../src/engine/tools/handlers/index.ts";
import { git } from "../../../lib/git.ts";
import { BACKFILLED_EFFORT, HUMAN, PLANNER, WORKER, dbPath, expectOnlyRepoRequiredEvents, openTestStore, peek, snapshot, useStoreFixture, EVENTS_SQL } from "../../../lib/store-fixtures.ts";
import { continueCleared, usingStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const at = (n: number) => `2026-11-01T00:00:${String(n).padStart(2, "0")}.000Z`;
const MEASURES = ["resumed_from", "host", "effort", "stop_cause", "stop_detail", "usage_source", "tool_calls", "tools"];

/** A project folder of its own, for the tests that go through the gate or a hook. */
let project: string;
const savedProjectDir = process.env.CLAUDE_PROJECT_DIR;
beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-run-measures-")));
  delete process.env.CLAUDE_PROJECT_DIR;
});
afterEach(() => {
  rmSync(project, { recursive: true, force: true });
  if (savedProjectDir === undefined) delete process.env.CLAUDE_PROJECT_DIR;
  else process.env.CLAUDE_PROJECT_DIR = savedProjectDir;
});

function withProject<T>(use: (s: Store) => T, create = false): T {
  return usingStore(openProjectStore(project, { create }), use);
}

describe("an upgrade from v24 (trustmybot/tmb#256)", () => {
  test("keeps every run with the new columns NULL but the ended one's effort, backfilled by version 46, leaves no broken link, and a rebuild gives the same rows", () => {
    const old = new Database(dbPath, { create: true });
    old.run("PRAGMA foreign_keys = ON");
    for (const step of SCHEMA_STEPS.slice(0, 24)) runStep(old, step);
    old.run("PRAGMA user_version = 24");
    const by = JSON.stringify(WORKER);
    const event = (kind: string, id: string, type: string, data: Record<string, unknown>, when: string) =>
      old
        .query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at) VALUES (?, ?, ?, ?, ?, 'agent', 'worker', 'host-b', ?)")
        .run(newId(), kind, id, type, JSON.stringify(data), when);
    const issue = newId();
    event("issue", issue, "created", { title: "Goal", body: "" }, at(1));
    old.query("INSERT INTO issues (id, title, body, state, created_by, created_at, updated_at) VALUES (?, 'Goal', '', 'open', ?, ?, ?)").run(issue, by, at(1), at(1));
    old.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('issue', ?, ?, 'Goal', '')").run(issue, issue);
    const task = newId();
    event("task", task, "created", { issue_id: issue, title: "Work", spec: "", state: "open" }, at(2));
    old.query("INSERT INTO tasks (id, issue_id, title, spec, state, created_by, created_at, updated_at) VALUES (?, ?, 'Work', '', 'open', ?, ?, ?)").run(task, issue, by, at(2), at(2));
    old.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('task', ?, ?, 'Work', '')").run(task, issue);
    const cost = JSON.stringify([{ model: "m", inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 }]);
    const stopped = newId();
    event("run", stopped, "created", { task_id: task, role: "worker", started_at: at(3), ended_at: null, outcome: null, cost: null, feature_id: null, tmb_version: "0.1.0" }, at(3));
    event("run", stopped, "updated", { ended_at: at(4), outcome: "stopped", cost: JSON.parse(cost) }, at(4));
    old
      .query("INSERT INTO runs (id, task_id, role, started_at, ended_at, outcome, cost, tmb_version, created_by, created_at) VALUES (?, ?, 'worker', ?, ?, 'stopped', ?, '0.1.0', ?, ?)")
      .run(stopped, task, at(3), at(4), cost, by, at(3));
    const open = newId();
    event("run", open, "created", { task_id: task, role: "worker", started_at: at(5), ended_at: null, outcome: null, cost: null, feature_id: null, tmb_version: "0.1.0" }, at(5));
    old.query("INSERT INTO runs (id, task_id, role, started_at, tmb_version, created_by, created_at) VALUES (?, ?, 'worker', ?, '0.1.0', ?, ?)").run(open, task, at(5), by, at(5));
    const oldRuns = old.query("SELECT * FROM runs ORDER BY id").all() as Record<string, unknown>[];
    const oldEvents = old.query(EVENTS_SQL).all();
    old.close();

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
      const nulls = Object.fromEntries(MEASURES.map((column) => [column, null]));
      expect(db.query("SELECT * FROM runs ORDER BY id").all()).toEqual(oldRuns.map((row) => ({ ...row, ...nulls, model: null, runner: null, extension_id: null, requested_model: null, amount: null, host_report: null, billing: null, provider: null, effort_source: null, ...(row.ended_at === null ? {} : BACKFILLED_EFFORT) })));
      // No row changed, so no event was written before version 39.
      expectOnlyRepoRequiredEvents(db, oldEvents);
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    });
    expect(s.getRun(stopped)).toMatchObject({ host: null, resumedFrom: null, stopCause: null, usageSource: null, toolCalls: null, tools: null });
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("refuses a tools column that is no JSON", () => {
    const s = (store = openTestStore());
    const issueId = s.createIssue(PLANNER, { title: "Goal" });
    const run = s.appendRun(WORKER, { taskId: s.appendTask(PLANNER, { issueId, title: "Work" }), role: "worker" });
    peek((db) => expect(() => db.query("UPDATE runs SET tools = 'not json' WHERE id = ?").run(run)).toThrow());
  });
});

describe("a run's host and the run it resumes (trustmybot/tmb#256)", () => {
  test("a run opened by a hook event names the event's host", () => {
    withProject((s) => s.createFeature(PLANNER, { name: "feat/goal", baseBranch: "main", baseCommit: "0".repeat(40) }), true);
    expect(decide({ type: "before-agent-start", projectDir: project, host: "host-c", role: "reviewer", action: "Review it.\nfeature=feat/goal" }).decision).toBe("allow");
    withProject((s) => expect(s.openRuns("reviewer").map((run) => run.host)).toEqual(["host-c"]));
  });

  test("a second worker run on a task whose last run stopped names it; one after a finished run names none", () => {
    const s = (store = openTestStore());
    const issueId = s.createIssue(PLANNER, { title: "Goal" });
    const taskId = s.appendTask(PLANNER, { issueId, title: "Work" });
    const first = s.appendRun(WORKER, { taskId, role: "worker" });
    expect(s.getRun(first)).toMatchObject({ host: "host-b", resumedFrom: null });
    s.endRun(WORKER, first, { outcome: "stopped" });
    const second = s.appendRun(WORKER, { taskId, role: "worker" });
    expect(s.getRun(second)!.resumedFrom).toBe(first);
    // Another role's stopped run is not resumed by a worker, nor the stopped run of another task.
    const other = s.appendTask(PLANNER, { issueId, title: "Other" });
    expect(s.getRun(s.appendRun(WORKER, { taskId: other, role: "worker" }))!.resumedFrom).toBeNull();
    s.endRun(WORKER, second, { outcome: "finished" });
    expect(s.getRun(s.appendRun(WORKER, { taskId, role: "worker" }))!.resumedFrom).toBeNull();
    peek((db) => expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]));
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("a branch review's run resumes the stopped review of the same feature branch", () => {
    const s = (store = openTestStore());
    const featureId = s.createFeature(PLANNER, { name: "feat/goal", baseBranch: "main", baseCommit: "0".repeat(40) });
    const reviewer = { kind: "agent", role: "reviewer", host: "host-a" } as const;
    const first = s.appendRun(reviewer, { role: "reviewer", featureId });
    s.endRun(reviewer, first, { outcome: "stopped" });
    expect(s.getRun(s.appendRun(reviewer, { role: "reviewer", featureId }))!.resumedFrom).toBe(first);
  });
});

describe("why a run stopped (trustmybot/tmb#256)", () => {
  test("a stop cause on a finished run, or one off the list, is refused; a stopped run keeps its cause and detail", () => {
    const s = (store = openTestStore());
    const issueId = s.createIssue(PLANNER, { title: "Goal" });
    const taskId = s.appendTask(PLANNER, { issueId, title: "Work" });
    const run = s.appendRun(WORKER, { taskId, role: "worker" });
    expect(() => s.endRun(WORKER, run, { outcome: "finished", stopCause: "failed" })).toThrow(ValueError);
    expect(() => s.endRun(WORKER, run, { stopCause: "failed" })).toThrow(ValueError);
    expect(() => s.endRun(WORKER, run, { outcome: "stopped", stopCause: "bored" as never })).toThrow(ValueError);
    expect(s.getRun(run)!.endedAt).toBeNull();
    s.endRun(WORKER, run, { outcome: "stopped", stopCause: "stuck", stopDetail: "no progress" });
    expect(s.getRun(run)).toMatchObject({ outcome: "stopped", stopCause: "stuck", stopDetail: "no progress" });
  });

  test("task_abandon ends the task's runs canceled, with the drop's reason", () => {
    git(project, "init", "-q", "-b", "main");
    git(project, "config", "user.name", "t");
    git(project, "config", "user.email", "t@example.com");
    writeFileSync(path.join(project, ".gitignore"), ".tmb/\n");
    writeFileSync(path.join(project, "README.md"), "hello\n");
    git(project, "add", ".");
    git(project, "commit", "-q", "-m", "first");
    withProject((s) => {
      writeSetting(s, HUMAN, "base_branch", "main");
      writeSetting(s, HUMAN, "checks", ["echo check"]);
      const context = { projectDir: project };
      featureStart(s, HUMAN, { name: "feat/goal" }, context);
      const issueId = issueCreate(s, HUMAN, { title: "The goal" }).id;
      const started = taskStart(s, PLANNER, { issue_id: issueId, kind: "code", intent: "Add it", files: ["src/a"], criteria: ["SC1: it works"] }, context);
      const run = s.appendRun(WORKER, { taskId: started.id, role: "worker" });
      taskDrop(s, PLANNER, { id: started.id, reason: "  the approach is wrong  " }, context);
      expect(s.getRun(run)).toMatchObject({ outcome: "stopped", stopCause: "canceled", stopDetail: "the approach is wrong" });
    }, true);
  });

  test("an agent start that failed after the gate allowed it ends its run not_started, with the host's cause", () => {
    withProject((s) => s.createFeature(PLANNER, { name: "feat/goal", baseBranch: "main", baseCommit: "0".repeat(40) }), true);
    const base = { projectDir: project, host: "host-a", role: "reviewer", action: "Review it.\nfeature=feat/goal" } as const;
    decide({ ...base, type: "before-agent-start" });
    decide({ ...base, type: "agent-start-failed", error: "could not make the worktree" });
    decide({ ...base, type: "before-agent-start" });
    decide({ ...base, type: "agent-start-failed" });
    withProject((s) => {
      const runs = s.pageRuns({ role: "reviewer", limit: 10, offset: 0 }).runs.reverse();
      expect(runs.map((run) => [run.outcome, run.stopCause, run.stopDetail])).toEqual([
        ["stopped", "not_started", "could not make the worktree"],
        ["stopped", "not_started", "its start failed, so no reviewer ran"],
      ]);
      // The second start resumes the first, which stopped.
      expect(runs[1]!.resumedFrom).toBe(runs[0]!.id);
    });
  });

  test("a finished stop leaves no cause", () => {
    withProject((s) => s.createFeature(PLANNER, { name: "feat/goal", baseBranch: "main", baseCommit: "0".repeat(40) }), true);
    decide({ type: "before-agent-start", projectDir: project, host: "host-a", role: "reviewer", action: "feature=feat/goal" });
    decide({ type: "after-agent-stop", projectDir: project, host: "host-a", role: "reviewer", action: "reviewer" });
    withProject((s) => expect(s.pageRuns({ role: "reviewer", limit: 1, offset: 0 }).runs[0]).toMatchObject({ outcome: "stopped", stopCause: null, usageSource: "not_measured" }));
  });
});

/** The host the events come from: made up, as the engine knows none. */
const HOST_ID = "host-a";
const USED = [{ model: "model-a", inputTokens: 30, outputTokens: 15, cacheReadTokens: 0, cacheWriteTokens: 0 }];
const TOOLS = { Read: { calls: 2, resultChars: 10 }, Bash: { calls: 1, resultChars: 0 } };

describe("what a stop measured (trustmybot/tmb#256)", () => {
  test("a worker's stop writes its usage source, tool calls and tools onto its run", () => {
    const worktree = mkdtempSync(path.join(project, "wt-"));
    const taskId = withProject((s) => s.appendTask(PLANNER, { issueId: s.createIssue(PLANNER, { title: "Goal" }), title: "Work", spec: "{}", state: "in_progress", worktree }), true);
    expect(decide({ type: "before-agent-start", projectDir: project, host: HOST_ID, role: "worker", action: `task_id=${taskId}` }).decision).toBe("allow");
    decide({ type: "after-agent-stop", projectDir: project, host: HOST_ID, role: "worker", action: "worker", cost: USED, usageSource: "transcript", toolCalls: 3, tools: TOOLS });
    withProject((s) => {
      const [run] = s.listTaskRuns(taskId);
      expect(run).toMatchObject({
        outcome: "stopped",
        host: HOST_ID,
        usageSource: "transcript",
        toolCalls: 3,
        tools: TOOLS,
        cost: USED,
      });
    });
  });

  test("a stop with no measures writes not_measured and no tool counts", () => {
    const worktree = mkdtempSync(path.join(project, "wt-"));
    const taskId = withProject((s) => s.appendTask(PLANNER, { issueId: s.createIssue(PLANNER, { title: "Goal" }), title: "Work", spec: "{}", state: "in_progress", worktree }), true);
    decide({ type: "before-agent-start", projectDir: project, host: HOST_ID, role: "worker", action: `task_id=${taskId}` });
    decide({ type: "after-agent-stop", projectDir: project, host: HOST_ID, role: "worker", action: "worker" });
    withProject((s) => expect(s.listTaskRuns(taskId)[0]).toMatchObject({ usageSource: "not_measured", toolCalls: null, tools: null, cost: null }));
  });
});

describe("a session's own tokens (trustmybot/tmb#254)", () => {
  test("its end writes the main agent's tokens to sessions.cost, once; a session with no end keeps none", () => {
    withProject((s) => {
      s.openSession({ host: HOST_ID, hostSessionId: "cc-1", role: "planner" });
      s.openSession({ host: HOST_ID, hostSessionId: "cc-2", role: "planner" });
    }, true);
    const end = () => handleEvent({ type: "session-end", projectDir: project, host: HOST_ID, hostSessionId: "cc-1", cost: USED });
    end();
    end();
    withProject((s) => {
      const ended = s.sessionOf(HOST_ID, "cc-1")!;
      expect(ended.endedAt).not.toBeNull();
      expect(ended.cost).toEqual(USED);
      expect(s.sessionOf(HOST_ID, "cc-2")!.cost).toBeNull();
      const db = new Database(projectDbPath(project), { readonly: true });
      try {
        const costEvents = db.query("SELECT data FROM events WHERE record_kind = 'session' AND record_id = ? AND json_extract(data, '$.cost') IS NOT NULL").all(ended.id);
        expect(costEvents).toHaveLength(1);
      } finally {
        db.close();
      }
    });
  });
});

test("run and session reads preserve arbitrary models and optional usage times, including legacy costs", () => {
  withProject((s) => {
    const old = { model: "vendor/new-model", inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 };
    const timed = { ...old, model: "vendor/timed-model", firstUsedAt: "2026-01-01T00:00:00.000Z", lastUsedAt: "2026-01-02T00:00:00.000Z" };
    const run = s.appendRun(WORKER, { role: "worker", startedAt: "2026-01-01T00:00:00.000Z", cost: [old, timed] });
    expect(s.getRun(run)?.cost).toEqual([old, timed]);
    const legacy = s.appendRun(WORKER, { role: "worker", cost: { model: "legacy", tokens_in: 7 } });
    expect(s.getRun(legacy)?.cost).toEqual([{ model: "legacy", inputTokens: 7, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }]);
    s.openSession({ host: HOST_ID, hostSessionId: "times", role: "planner" });
    s.endSession(HOST_ID, "times", [timed, old]);
    expect(s.sessionOf(HOST_ID, "times")?.cost).toEqual([old, timed]);
    expect(s.sessions.recordUsage(HOST_ID, "times", [timed, old], true)).toBe(false);
    expect(s.sessionOf(HOST_ID, "times")?.cost).toEqual([old, timed]);
  }, true);
});

test("a run is of the conversation its session is in, else of the one that started its session, and of none without either", () => {
  const s = (store = openTestStore());
  const before = s.openSession({ host: HOST_ID, hostSessionId: "before", role: "planner" });
  s.sessions.endSession(HOST_ID, "before", null, true);
  const after = s.openSession({ host: HOST_ID, hostSessionId: "after", role: "planner" });
  continueCleared(s, after);
  const child = s.openSession({ host: HOST_ID, hostSessionId: "child", role: "worker", parentId: before });
  const alone = s.openSession({ host: HOST_ID, hostSessionId: "alone", role: "worker" });
  const conversation = s.getSession(before)!.conversationId!;
  const ofRunIn = (session?: string) => s.conversations.ofRun(s.appendRun({ kind: "agent", role: "worker", host: HOST_ID, ...(session === undefined ? {} : { session }) }, { role: "worker" }))?.id ?? null;
  expect([before, after, child, alone, undefined].map(ofRunIn)).toEqual([conversation, conversation, conversation, null, null]);
});

test("conversations stand by the last event of any of their sessions, before the limit cuts them, and by their start with none", () => {
  const s = (store = openTestStore());
  const open = (minute: number, hostSessionId: string) => {
    setSystemTime(new Date(at(minute)));
    return s.openSession({ host: HOST_ID, hostSessionId, role: "planner" });
  };
  const writes = (second: number, session: string) => {
    setSystemTime(new Date(at(second)));
    s.createIssue({ ...PLANNER, session }, { title: `At ${second}` });
  };
  try {
    const before = open(1, "before");
    s.sessions.endSession(HOST_ID, "before", null, true);
    const after = open(2, "after");
    continueCleared(s, after);
    const newer = open(3, "newer");
    writes(4, newer);
    writes(5, after);
    writes(6, before);
    const [twoSessions, one] = [before, newer].map((id) => s.getSession(id)!.conversationId!);
    const read = (limit: number) => peek((db) => new RecordQueries(db).conversationMeasures(limit).map(({ id, started_at, last_event_at }) => [id, started_at, last_event_at]));
    expect(read(10)).toEqual([[twoSessions!, at(1), at(6)], [one!, at(3), at(4)]]);
    expect(read(1)).toEqual([[twoSessions!, at(1), at(6)]]);
    writes(7, newer);
    expect(read(1)).toEqual([[one!, at(3), at(7)]]);
  } finally {
    setSystemTime();
  }
});

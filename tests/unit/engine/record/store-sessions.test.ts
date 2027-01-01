// A host session is one `sessions` row, opened and ended by the host's session hooks, and every record
// an agent writes in it names it (trustmybot/tmb#63).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decide, handleEvent, projectDbPath, writeSetting } from "../../../../src/engine/index.ts";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { version } from "../../../../src/engine/platform/index.ts";
import { type Actor, ActorError, SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { EventLog } from "../../../../src/engine/record/event-log.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { ToolSession } from "../../../../src/engine/tools/server.ts";
import { git } from "../../../lib/git.ts";
import { HUMAN, PLANNER, atV31, dbPath, openTestStore, peek, snapshot, useStoreFixture, EVENTS_SQL } from "../../../lib/store-fixtures.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";
import { gateDecisionsOf } from "../../../lib/record-rows.ts";

setDefaultTimeout(30_000);

/** The host the events come from: made up, as the engine knows none. */
const HOST_ID = "host-a";

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const at = (n: number) => `2026-11-01T00:00:${String(n).padStart(2, "0")}.000Z`;
// Version 25 adds a run's measures, NULL on every run older than it (trustmybot/tmb#256).
const RUN_MEASURES_V25 = { resumed_from: null, host: null, effort: null, stop_cause: null, stop_detail: null, usage_source: null, tool_calls: null, tools: null };
const columnsOf = (db: Database, table: string) => db.query(`PRAGMA table_info(${table})`).all() as { name: string; notnull: number }[];
const sessionRows = (db: Database) => db.query("SELECT * FROM sessions ORDER BY id").all() as Record<string, unknown>[];

test("guidance revisions are local to a Planner session and keep changed revision history", () => {
  const s = (store = openTestStore());
  const planner = s.openSession({ host: HOST_ID, hostSessionId: "planner", role: "planner" });
  const other = s.openSession({ host: HOST_ID, hostSessionId: "other", role: "planner" });
  const worker = s.openSession({ host: HOST_ID, hostSessionId: "worker", role: "worker" });
  expect(s.sessions.plannerGuidance(planner)).toBeNull();
  expect(s.sessions.markPlannerGuidance(planner, "initial", "split-start-scheduled")).toBe(true);
  expect(s.sessions.markPlannerGuidance(planner, "initial", "user-prompt-submit")).toBe(false);
  expect(s.sessions.markPlannerGuidance(planner, "changed", "user-prompt-submit")).toBe(true);
  expect(s.sessions.markPlannerGuidance(planner, "changed", "user-prompt-submit")).toBe(false);
  expect(s.sessions.markPlannerGuidance(worker, "changed", "user-prompt-submit")).toBe(false);
  expect(s.sessions.plannerGuidance(other)).toBeNull();
  expect(s.sessions.plannerGuidance(worker)).toBeNull();
  peek((db) => {
    const history = db.query("SELECT value FROM meta WHERE key GLOB ? ORDER BY key").all(`planner_guidance_history:${planner}:*`) as { value: string }[];
    expect(history.map(({ value }) => JSON.parse(value))).toEqual([
      { digest: "initial", source: "split-start-scheduled", at: expect.any(String) },
      { digest: "changed", source: "user-prompt-submit", at: expect.any(String) },
    ]);
    expect(db.query("SELECT type FROM events WHERE record_id = ?").all(planner)).toEqual([{ type: "created" }]);
  });
});

describe("an upgrade from v22 (trustmybot/tmb#63)", () => {
  test("adds sessions and the nullable session columns, keeps every row, clears an unmatched freeze session, and a rebuild gives the same rows", () => {
    const old = new Database(dbPath, { create: true });
    old.run("PRAGMA foreign_keys = ON");
    for (const step of SCHEMA_STEPS.slice(0, 22)) runStep(old, step);
    old.run("PRAGMA user_version = 22");
    const by = JSON.stringify(PLANNER);
    const event = (kind: string, id: string, data: Record<string, unknown>, when: string) =>
      old
        .query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at) VALUES (?, ?, ?, 'created', ?, 'agent', 'planner', 'host-a', ?)")
        .run(newId(), kind, id, JSON.stringify(data), when);
    const issue = newId();
    event("issue", issue, { title: "Goal", body: "" }, at(1));
    old.query("INSERT INTO issues (id, title, body, state, created_by, created_at, updated_at) VALUES (?, 'Goal', '', 'open', ?, ?, ?)").run(issue, by, at(1), at(1));
    old.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('issue', ?, ?, 'Goal', '')").run(issue, issue);
    const task = newId();
    event("task", task, { issue_id: issue, title: "Work", spec: "", state: "open" }, at(2));
    old.query("INSERT INTO tasks (id, issue_id, title, spec, state, created_by, created_at, updated_at) VALUES (?, ?, 'Work', '', 'open', ?, ?, ?)").run(task, issue, by, at(2), at(2));
    const run = newId();
    event("run", run, { task_id: task, role: "worker", started_at: at(3) }, at(3));
    old.query("INSERT INTO runs (id, task_id, role, started_at, created_by, created_at) VALUES (?, ?, 'worker', ?, ?, ?)").run(run, task, at(3), by, at(3));
    const named = newId();
    const unnamed = newId();
    event("freeze", named, { reason: "stop", session_id: "a session of old" }, at(4));
    old.query("INSERT INTO freezes (id, reason, session_id, created_by, created_at) VALUES (?, 'stop', 'a session of old', ?, ?)").run(named, by, at(4));
    event("freeze", unnamed, { reason: "hold", session_id: null }, at(5));
    old.query("INSERT INTO freezes (id, reason, session_id, created_by, created_at) VALUES (?, 'hold', NULL, ?, ?)").run(unnamed, by, at(5));
    const oldEvents = old.query(EVENTS_SQL).all() as Record<string, unknown>[];
    const oldTasks = old.query("SELECT * FROM tasks").all() as Record<string, unknown>[];
    const oldRuns = old.query("SELECT * FROM runs").all() as Record<string, unknown>[];
    const oldFreezes = old.query("SELECT * FROM freezes ORDER BY id").all() as Record<string, unknown>[];
    old.close();

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
      expect(columnsOf(db, "sessions").map((column) => column.name)).toEqual([
        "id", "host", "host_session_id", "role", "parent_id", "started_at", "ended_at", "cost", "tmb_version", "created_by", "created_at", "updated_at",
        "amount", "launch_folder", "billing", "provider", "conversation_id", "apart",
      ]);
      expect(sessionRows(db)).toEqual([]);
      for (const [table, column] of [["events", "actor_session"], ["tasks", "session_id"], ["runs", "session_id"], ["freezes", "session_id"]] as const) {
        expect(columnsOf(db, table).find((each) => each.name === column)?.notnull).toBe(0);
      }
      // Version 39 gives the task that named no repo the project folder's.
      const folder = (db.query("SELECT id FROM repos WHERE path = '.'").get() as { id: string }).id;
      expect(db.query("SELECT * FROM tasks").all()).toEqual(oldTasks.map((row) => ({ ...atV31("task", row), repo_id: folder, session_id: null, doc_id: null })));
      expect(db.query("SELECT * FROM runs").all()).toEqual(oldRuns.map((row) => ({ ...row, session_id: null, tmb_version: null, ...RUN_MEASURES_V25, model: null, runner: null, extension_id: null, requested_model: null, amount: null, host_report: null, billing: null, provider: null, effort_source: null })));
      // The freeze that named no session row is cleared; the other is kept as it was.
      expect(db.query("SELECT * FROM freezes ORDER BY id").all()).toEqual(oldFreezes.map((row) => ({ ...row, session_id: null })));
      const events = db.query(EVENTS_SQL).all() as Record<string, unknown>[];
      expect(events.slice(0, oldEvents.length)).toEqual(oldEvents.map((row) => ({ ...row, actor_session: null })));
      expect(events.slice(oldEvents.length).map((row) => [row.record_kind, row.record_id, row.type, JSON.parse(row.data as string), row.actor_kind, row.actor_source, row.at])).toEqual([
        ["freeze", named, "updated", { session_id: null }, "tmb", "upgrade", at(4)],
        // Version 39 makes the project folder's row and gives it to the issue and task that named no repo.
        ["repo", folder, "created", { path: "." }, "tmb", "upgrade", at(1)],
        ["issue", issue, "updated", { repo_id: folder }, "tmb", "upgrade", at(1)],
        ["task", task, "updated", { repo_id: folder }, "tmb", "upgrade", at(2)],
      ]);
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    });
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });
});

describe("openSession, endSession and sessionOf (trustmybot/tmb#63)", () => {
  test("one row per (host, host id), opened again on a second open, with the platform's version", () => {
    const s = (store = openTestStore());
    const id = s.openSession({ host: "host-a", hostSessionId: "abc", role: "planner" });
    expect(s.openSession({ host: "host-a", hostSessionId: "abc", role: "reviewer" })).toBe(id);
    const other = s.openSession({ host: "host-b", hostSessionId: "abc", role: "reviewer" });
    expect(other).not.toBe(id);
    expect(s.sessionOf("host-a", "abc")).toMatchObject({ id, host: "host-a", hostSessionId: "abc", role: "planner", parentId: null, endedAt: null, tmbVersion: version });
    expect(s.sessionOf("host-a", "abc")!.createdBy).toEqual({ kind: "agent", role: "planner", host: "host-a", session: id });
    expect(s.sessionOf("host-a", "nope")).toBeNull();
    peek((db) => {
      expect(sessionRows(db)).toHaveLength(2);
      // The second open wrote nothing: the session was active.
      expect(db.query("SELECT count(*) AS n FROM events WHERE record_id = ?").get(id)).toEqual({ n: 1 });
    });
  });

  test("endSession sets ended_at once, and an open after it clears ended_at on the same row", () => {
    const s = (store = openTestStore());
    const id = s.openSession({ host: "host-a", hostSessionId: "abc", role: "planner" });
    expect(s.endSession("host-a", "abc")).toBe(true);
    const ended = s.sessionOf("host-a", "abc")!.endedAt;
    expect(ended).not.toBeNull();
    expect(s.endSession("host-a", "abc")).toBe(false);
    expect(s.sessionOf("host-a", "abc")!.endedAt).toBe(ended);
    expect(s.endSession("host-a", "never seen")).toBe(false);
    expect(s.openSession({ host: "host-a", hostSessionId: "abc", role: "planner" })).toBe(id);
    expect(s.sessionOf("host-a", "abc")!.endedAt).toBeNull();
    peek((db) => {
      expect(sessionRows(db)).toHaveLength(1);
      const events = db.query("SELECT type, data, actor_session FROM events WHERE record_id = ? ORDER BY id").all(id) as { type: string; data: string; actor_session: string }[];
      expect(events.map((row) => [row.type, Object.keys(JSON.parse(row.data)), row.actor_session])).toEqual([
        ["created", ["host", "host_session_id", "role", "parent_id", "started_at", "ended_at", "cost", "tmb_version", "conversation_id"], id],
        ["updated", ["ended_at"], id],
        ["updated", ["ended_at"], id],
      ]);
    });
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("the launch folder is written with the row, and neither an open in another folder nor a rebuild changes it", () => {
    const s = (store = openTestStore());
    const session = { host: "host-a", hostSessionId: "abc", role: "planner" };
    const id = s.openSession({ ...session, launchFolder: "apps/web" });
    s.openSession({ ...session, launchFolder: "." });
    s.endSession("host-a", "abc");
    s.openSession({ ...session, launchFolder: "." });
    s.openSession(session);
    expect(s.getSession(id)).toMatchObject({ launchFolder: "apps/web", endedAt: null });
    const unknown = s.openSession({ ...session, hostSessionId: "unknown" });
    s.openSession({ ...session, hostSessionId: "unknown", launchFolder: "." });
    expect(s.getSession(unknown)!.launchFolder).toBeNull();
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("a blank host or host id is refused", () => {
    const s = (store = openTestStore());
    expect(() => s.openSession({ host: " ", hostSessionId: "abc", role: "planner" })).toThrow(/host must be a non-blank text/);
    expect(() => s.openSession({ host: "host-a", hostSessionId: "", role: "planner" })).toThrow(/host session id must be a non-blank text/);
  });
});

describe("unendedSessions and sessionOfTask (trustmybot/tmb#63)", () => {
  test("unendedSessions lists the sessions with no end, oldest first, and none once all ended", () => {
    const s = (store = openTestStore());
    const first = s.openSession({ host: "host-a", hostSessionId: "one", role: "planner" });
    s.openSession({ host: "host-a", hostSessionId: "two", role: "worker" });
    const third = s.openSession({ host: "host-b", hostSessionId: "three", role: "reviewer" });
    s.endSession("host-a", "two");
    expect(s.unendedSessions().map((session) => session.id)).toEqual([first, third]);
    s.endSession("host-a", "one");
    s.endSession("host-b", "three");
    expect(s.unendedSessions()).toEqual([]);
  });

  test("sessionOfTask is the session the task was made in, and null for a task made in none", () => {
    const s = (store = openTestStore());
    const session = s.openSession({ host: "host-a", hostSessionId: "abc", role: "planner" });
    const issue = s.createIssue(PLANNER, { title: "x" });
    const inSession = s.appendTask({ kind: "agent", role: "planner", host: "host-a", session }, { issueId: issue, title: "in a session" });
    const outside = s.appendTask(PLANNER, { issueId: issue, title: "in none" });
    expect(s.sessionOfTask(inSession)).toMatchObject({ id: session, hostSessionId: "abc" });
    expect(s.sessionOfTask(outside)).toBeNull();
    expect(s.sessionOfTask(newId())).toBeNull();
  });
});

describe("an agent's actor names its session; the Human's and tmb's never do (trustmybot/tmb#63)", () => {
  test("an agent with a session writes actor_session, and its task, run and freeze name the session", () => {
    const s = (store = openTestStore());
    const session = s.openSession({ host: "host-a", hostSessionId: "abc", role: "planner" });
    const inSession: Actor = { kind: "agent", role: "planner", host: "host-a", session };
    const issue = s.createIssue(inSession, { title: "Goal" });
    const task = s.appendTask(inSession, { issueId: issue, title: "Work" });
    const run = s.appendRun({ kind: "agent", role: "worker", host: "host-b", session }, { taskId: task, role: "worker" });
    const freeze = s.recordFreeze(inSession, { reason: "stop" });
    const human = s.createIssue(HUMAN, { title: "By hand" });
    const humanTask = s.appendTask(HUMAN, { issueId: human, title: "By hand" });
    s.recordFreeze(HUMAN, { reason: "hold" });
    s.mirror.repoId({ kind: "tmb", source: "syncer" }, "web");
    expect(s.getIssue(issue)!.createdBy).toEqual(inSession);
    peek((db) => {
      const stamped = db.query("SELECT actor_kind, actor_session FROM events WHERE record_kind != 'session' ORDER BY id").all() as { actor_kind: string; actor_session: string | null }[];
      for (const row of stamped) expect(row.actor_session).toBe(row.actor_kind === "agent" ? session : null);
      expect(stamped.map((row) => row.actor_kind)).toContain("tmb");
      expect(db.query("SELECT session_id FROM tasks WHERE id = ?").get(task)).toEqual({ session_id: session });
      expect(db.query("SELECT session_id FROM tasks WHERE id = ?").get(humanTask)).toEqual({ session_id: null });
      expect(db.query("SELECT session_id FROM runs WHERE id = ?").get(run)).toEqual({ session_id: session });
      expect(db.query("SELECT session_id FROM freezes WHERE id = ?").get(freeze)).toEqual({ session_id: session });
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    });
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("an agent without a session writes none, and the Human or tmb naming one is refused", () => {
    const s = (store = openTestStore());
    s.createIssue(PLANNER, { title: "Goal" });
    // The issue's event, and the project folder's repo event it made (trustmybot/tmb#466).
    peek((db) => expect(db.query("SELECT actor_session FROM events").all()).toEqual([{ actor_session: null }, { actor_session: null }]));
    expect(() => s.createIssue({ kind: "human", session: newId() } as unknown as Actor, { title: "x" })).toThrow(ActorError);
    expect(() => s.createIssue({ kind: "tmb", source: "upgrade", session: newId() } as unknown as Actor, { title: "x" })).toThrow(ActorError);
    expect(() => s.createIssue({ kind: "agent", role: "planner", host: "host-a", session: "not an id" }, { title: "x" })).toThrow(ActorError);
  });
});

describe("a host's events open, use and end the session (trustmybot/tmb#63)", () => {
  let project: string;
  beforeEach(() => {
    project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-sessions-")));
  });
  afterEach(() => {
    rmSync(project, { recursive: true, force: true });
  });
  const withStore = <T>(read: (s: Store) => T): T => {
    const opened = openCopiedProjectStore(project);
    if (!opened.ok) throw opened.error;
    try {
      return read(opened.store);
    } finally {
      opened.store.close();
    }
  };
  /** Reads the project's record on a connection of its own. */
  const query = (sql: string): unknown[] => {
    const db = new Database(projectDbPath(project), { readonly: true });
    try {
      return db.query(sql).all();
    } finally {
      db.close();
    }
  };
  const sessionStart = (hostSessionId?: string) => handleEvent({ type: "session-start", projectDir: project, unattended: false, host: HOST_ID, hostSessionId });
  const sessionEnd = (hostSessionId: string) => handleEvent({ type: "session-end", projectDir: project, host: HOST_ID, hostSessionId, cost: null });
  const reviewerStart = (hostSessionId?: string) => decide({ type: "before-agent-start", projectDir: project, host: HOST_ID, role: "reviewer", action: "review it", hostSessionId });

  test("a session start with a host session id makes the row with the host's role, a second start keeps it, and the session end ends it", () => {
    withStore((s) => writeSetting(s, HUMAN, "host_roles", { [HOST_ID]: "reviewer" }));
    sessionStart("cc-1");
    const first = withStore((s) => s.sessionOf(HOST_ID, "cc-1"));
    expect(first).toMatchObject({ host: HOST_ID, hostSessionId: "cc-1", role: "reviewer", endedAt: null });
    sessionStart("cc-1");
    // The reviewer host's run opened at the start names the session.
    expect(query("SELECT count(*) AS n FROM sessions")).toEqual([{ n: 1 }]);
    expect(query("SELECT session_id FROM runs")).toEqual([{ session_id: first!.id }]);
    sessionEnd("cc-1");
    expect(withStore((s) => s.sessionOf(HOST_ID, "cc-1")!.endedAt)).not.toBeNull();
    expect(query("SELECT outcome FROM runs")).toEqual([{ outcome: "stopped" }]);
    // The run's start and end and the session's own events are written in the session too.
    for (const row of query("SELECT actor_kind, actor_session FROM events WHERE record_kind IN ('run', 'session')")) {
      expect(row).toEqual({ actor_kind: "agent", actor_session: first!.id });
    }
    // A resume opens the same row again.
    sessionStart("cc-1");
    withStore((s) => expect(s.sessionOf(HOST_ID, "cc-1")).toMatchObject({ id: first!.id, endedAt: null }));
  });

  test("a session start with no host session id makes no row; a new id makes a new one", () => {
    withStore(() => undefined);
    sessionStart();
    expect(query("SELECT count(*) AS n FROM sessions")).toEqual([{ n: 0 }]);
    sessionStart("cc-1");
    sessionStart("cc-2");
    withStore((s) => {
      expect(s.sessionOf(HOST_ID, "cc-1")!.role).toBe("planner");
      expect(s.sessionOf(HOST_ID, "cc-2")!.id).not.toBe(s.sessionOf(HOST_ID, "cc-1")!.id);
    });
  });

  test("a subagent start names the session in its gate decision and its run", () => {
    withStore(() => undefined);
    sessionStart("cc-1");
    reviewerStart("cc-1");
    const session = withStore((s) => {
      const id = s.sessionOf(HOST_ID, "cc-1")!.id;
      expect(gateDecisionsOf(s).map((guard) => guard.createdBy)).toEqual([{ kind: "agent", role: "reviewer", host: HOST_ID, session: id }]);
      return id;
    });
    expect(query("SELECT session_id FROM runs")).toEqual([{ session_id: session }]);
    for (const row of query("SELECT actor_session FROM events WHERE record_kind IN ('gate_decision', 'run')")) expect(row).toEqual({ actor_session: session });
  });

  test("an event with no host session id stamps nothing", () => {
    withStore(() => undefined);
    reviewerStart();
    expect(query("SELECT count(*) AS n FROM sessions")).toEqual([{ n: 0 }]);
    expect(query("SELECT DISTINCT actor_session FROM events")).toEqual([{ actor_session: null }]);
  });
});

describe("a tool call under a host's session id (trustmybot/tmb#63)", () => {
  let project: string;
  beforeEach(() => {
    project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-sessions-tools-")));
    git(project, "init", "-q", "-b", "main");
    git(project, "config", "user.name", "t");
    git(project, "config", "user.email", "t@example.com");
    writeFileSync(path.join(project, ".gitignore"), ".tmb/\n");
    writeFileSync(path.join(project, "README.md"), "hello\n");
    git(project, "add", ".");
    git(project, "commit", "-q", "-m", "first");
    const opened = openCopiedProjectStore(project);
    if (!opened.ok) throw opened.error;
    writeSetting(opened.store, HUMAN, "base_branch", "main");
    writeSetting(opened.store, HUMAN, "checks", ["echo check"]);
    opened.store.close();
  });
  afterEach(() => {
    rmSync(project, { recursive: true, force: true });
  });
  const toolSession = (hostSessionId: string | null) => new ToolSession(project, HOST_ID, false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, hostSessionId);
  const call = async (tools: ToolSession, name: string, args: Record<string, unknown>) => {
    const result = await tools.call(name, args);
    const text = (result.content[0] as { text: string }).text;
    if (result.isError) throw new Error(text);
    return JSON.parse(text) as Record<string, unknown>;
  };
  const rows = <T>(sql: string): T[] => {
    const db = new Database(projectDbPath(project), { readonly: true });
    try {
      return db.query(sql).all() as T[];
    } finally {
      db.close();
    }
  };

  test("its events name the session, opened on first use with the host's role, and task_start records tasks.session_id", async () => {
    const tools = toolSession("cc-tools");
    try {
      const issue = await call(tools, "issue_create", { title: "Goal" });
      await call(tools, "feature_start", { name: "feat/goal" });
      const task = await call(tools, "task_start", { issue_id: issue.id, kind: "code", intent: "Do it", files: ["src/a"], criteria: ["it works"] });
      const [session] = rows<{ id: string; role: string; host_session_id: string }>("SELECT id, role, host_session_id FROM sessions");
      expect(session).toMatchObject({ role: "planner", host_session_id: "cc-tools" });
      expect(rows("SELECT DISTINCT actor_kind, actor_session FROM events WHERE actor_kind = 'agent'")).toEqual([{ actor_kind: "agent", actor_session: session!.id }]);
      expect(rows("SELECT session_id FROM tasks")).toEqual([{ session_id: session!.id }]);
      expect(rows("SELECT count(*) AS n FROM sessions")).toEqual([{ n: 1 }]);

      // The worker's start, raised by an event in the same session, opens a run that names it.
      const decision = decide({ type: "before-agent-start", projectDir: project, host: HOST_ID, role: "worker", action: `task_id=${task.id as string}`, hostSessionId: "cc-tools" });
      expect(decision.decision).toBe("allow");
      expect(rows("SELECT session_id FROM runs")).toEqual([{ session_id: session!.id }]);
    } finally {
      tools.close();
    }
  });

  test("with no host session id, a tool call stamps nothing", async () => {
    const tools = toolSession(null);
    try {
      const issue = await call(tools, "issue_create", { title: "Goal" });
      expect(issue.id).toBeString();
      expect(rows("SELECT count(*) AS n FROM sessions")).toEqual([{ n: 0 }]);
      expect(rows("SELECT DISTINCT actor_session FROM events")).toEqual([{ actor_session: null }]);
    } finally {
      tools.close();
    }
  });
});

describe("incremental session usage", () => {
  test("merges per counter under the write lock and replays the cumulative cost", () => {
    const s = (store = openTestStore());
    const id = s.openSession({ host: "host-a", hostSessionId: "abc", role: "planner" });
    const usage = (inputTokens: number, cacheReadTokens = 0, model = "a") => ({ model, inputTokens, outputTokens: 0, cacheReadTokens, cacheWriteTokens: 0 });
    for (const n of [100, 100, 145, 120]) s.sessions.recordUsage("host-a", "abc", [usage(n, n)]);
    s.sessions.recordUsage("host-a", "abc", [usage(5, 2, "b")]);
    s.endSession("host-a", "abc", [usage(150, 150)]);
    expect(s.endSession("host-a", "abc", [usage(150, 150)])).toBe(false);
    const deltas = s.history(id).flatMap((event) => (event.data.usage_delta ?? []) as ReturnType<typeof usage>[]);
    expect(deltas.map((delta) => [delta.model, delta.inputTokens, delta.cacheReadTokens])).toEqual([["a", 100, 100], ["a", 45, 45], ["b", 5, 2], ["a", 5, 5]]);
    const before = s.sessionOf("host-a", "abc");
    expect(before!.cost).toEqual([usage(150, 150), usage(5, 2, "b")]);
    s.rebuildProjections();
    expect(s.sessionOf("host-a", "abc")).toEqual(before);
    s.openSession({ host: "host-a", hostSessionId: "abc", role: "planner" });
    expect(s.sessions.recordUsage("host-a", "abc", [usage(140, 140)])).toBe(false);
    expect(s.sessions.recordUsage("host-a", "missing", [usage(999)])).toBe(false);
    expect(s.endSession("host-a", "abc", null)).toBe(true);
  });
});

test("resumed legacy Codex usage redistributes the baseline without counting it twice", () => {
  const s = (store = openTestStore());
  const id = s.openSession({ host: "codex", hostSessionId: "legacy", role: "planner" });
  const usage = (model: string, n: number) => ({ model, inputTokens: n, outputTokens: n, cacheReadTokens: n, cacheWriteTokens: n });
  const db = new Database(dbPath);
  try {
    new EventLog(db).update({ kind: "agent", role: "planner", host: "codex", session: id }, "session", id, { cost: [usage("B", 100)] });
  } finally {
    db.close();
  }
  s.endSession("codex", "legacy");
  s.openSession({ host: "codex", hostSessionId: "legacy", role: "planner" });
  expect(s.sessions.recordUsage("codex", "legacy", [usage("A", 30), usage("B", 60)])).toBe(false);
  expect(s.sessionOf("codex", "legacy")!.cost).toEqual([usage("B", 100)]);
  s.sessions.recordUsage("codex", "legacy", [usage("A", 40), usage("B", 60)]);
  expect(s.sessions.recordUsage("codex", "legacy", [usage("A", 40), usage("B", 60)])).toBe(false);
  expect(s.sessions.recordUsage("codex", "legacy", [usage("A", 30), usage("B", 50)])).toBe(false);
  s.sessions.recordUsage("codex", "legacy", [usage("A", 40), usage("B", 65)]);
  expect(s.sessionOf("codex", "legacy")!.cost).toEqual([usage("A", 40), usage("B", 65)]);
  s.rebuildProjections();
  expect(s.sessionOf("codex", "legacy")!.cost).toEqual([usage("A", 40), usage("B", 65)]);
  const deltas = s.history(id).flatMap((event) => (event.data.usage_delta ?? []) as ReturnType<typeof usage>[]);
  expect(deltas.map(({ model, inputTokens, cacheReadTokens }) => [model, inputTokens, cacheReadTokens])).toEqual([["B", 5, 5]]);
});

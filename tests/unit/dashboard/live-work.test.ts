// The Live page's read: the conversations of every host and the agents in their own session, runs with no end judged by the engine's stale rule from
// the record and the hosts' own activity, tasks in progress, a freeze, and one repo's share of them.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Connections } from "../../../src/dashboard/record/index.ts";
import type { ActivitySource, Store } from "../../../src/engine/index.ts";
import { continueCleared, openRecord, type TestRecord } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN = { kind: "human" } as const;
const MINUTE = 60_000;
/** Ahead of every event the tests write, so each is this long ago. */
const LATER = 40 * MINUTE;

let record: TestRecord;
let store: Store;
let db: Database;
let clock: number;

const live = (repo?: string, source?: ActivitySource, connections?: Connections | null) => new RecordQueries(db, undefined, () => clock).attention.liveWork("shop", repo, source, connections);
const conversationOf = (session: string): string => store.getSession(session)!.conversationId!;
/** Ends the session as a clear does and opens the one that carries its conversation on. */
function clear(host: string, hostSessionId: string, next: string): string {
  store.sessions.endSession(host, hostSessionId, null, true);
  const session = store.openSession({ host, hostSessionId: next, role: "planner" });
  continueCleared(store, session);
  return session;
}
/** What the leases say when the servers of `namingHosts` name their sessions and those of `named` hosts run, each naming its host's first session. */
const leases = (named: readonly string[], extra: Partial<Connections> = {}): Connections => ({ sessions: named.map((host) => ({ host, hostSessionId: `${host}-1` })), unnamed: false, namingHosts: ["claude-code"], ...extra });

function openSession(host: string) {
  const session = store.openSession({ host, hostSessionId: `${host}-1`, role: "planner" });
  return { session, planner: { kind: "agent", role: "planner", host, session } as const, worker: { kind: "agent", role: "worker", host, session } as const };
}

function taskOf(planner: ReturnType<typeof openSession>["planner"], title: string, repo?: string) {
  const featureId = store.createFeature(planner, { name: `feat/${title}`, baseBranch: "main", baseCommit: "0".repeat(40), ...(repo === undefined ? {} : { repo }) });
  const { id: repoId } = db.query("SELECT id FROM repos WHERE path = ?").get(repo ?? ".") as { id: string };
  const issueId = store.createIssue(HUMAN, { title: `Issue of ${title}`, repoId });
  return store.appendTask(planner, { issueId, title, state: "in_progress", featureId, ...(repo === undefined ? {} : { repo }) });
}

beforeEach(() => {
  record = openRecord();
  ({ store } = record);
  db = new Database(record.path, { readonly: true });
  clock = Date.now();
});

afterEach(() => {
  setSystemTime();
  db.close();
  record.close();
});

describe("the Live read", () => {
  test("an empty record has nothing live and no last run", () => {
    expect(live()).toEqual({ project: "shop", frozen: null, tasks_in_no_pull_request: 0, conversations: [], sessions: [], runs: [], tasks: [], last_run_at: null });
  });

  test("each session has the folder it was launched in, null when the record has none", () => {
    for (const [hostSessionId, launchFolder] of [["root", "."], ["inside", "shop"], ["none", null]] as const) store.openSession({ host: "codex", hostSessionId, role: "planner", launchFolder });
    const byId = new Map(live().conversations.map((s) => [s.id, s.launch_folder]));
    expect(["root", "inside", "none"].map((id) => byId.get(conversationOf(store.sessionOf("codex", id)!.id)))).toEqual([".", "shop", null]);
  });

  test("sessions of two hosts come together, each with its host, its name and its running run on a task", () => {
    const first = openSession("claude-code");
    const second = openSession("codex");
    store.sessions.setHostName(first.planner, first.session, "Planner");
    store.sessions.setName(second.planner, second.session, "codex-3", "tmb");
    const tasks = [taskOf(first.planner, "one"), taskOf(second.planner, "two")];
    store.appendRun(first.worker, { taskId: tasks[0]!, role: "worker", requestedModel: "opus", effort: "high" });
    store.appendRun(second.worker, { taskId: tasks[1]!, role: "worker" });

    const read = live();
    expect(new Map(read.conversations.map((s) => [s.host, [s.name, s.address, s.told_by]]))).toEqual(new Map([["claude-code", ["Planner", null, "name"]], ["codex", [null, "codex-3", "name"]]]));
    expect(read.runs.map((r) => [r.host, r.session_id, r.task_title, r.issue_title, r.stalled]).sort()).toEqual([
      ["claude-code", first.session, "one", "Issue of one", false],
      ["codex", second.session, "two", "Issue of two", false],
    ]);
    expect(read.runs.find((r) => r.host === "claude-code")).toMatchObject({ role: "worker", requested_model: "opus", effort: "high" });
    expect(read).toMatchObject({ tasks_in_no_pull_request: 2 });
    expect(read.tasks).toHaveLength(2);
  });

  test("a session that shares its name with one of another host is told by its app, and by its name alone once that one ended", () => {
    for (const host of ["claude-code", "codex"]) {
      const { session, planner } = openSession(host);
      store.sessions.setHostName(planner, session, "Planner");
    }
    expect(live().conversations.map((s) => [s.host, s.told_by]).sort()).toEqual([["claude-code", "app"], ["codex", "app"]]);
    store.endSession("codex", "codex-1");
    expect(live().conversations).toMatchObject([{ host: "claude-code", name: "Planner", told_by: "name" }]);
  });

  describe("of sessions of one name on one app, some of them ended", () => {
    /** Each has a run with no end, so the read keeps it once it ended. */
    const dashboard = (address: string) => {
      const session = store.openSession({ host: "codex", hostSessionId: address, role: "planner" });
      store.sessions.setHostName(HUMAN, session, "Dashboard");
      store.sessions.setName(HUMAN, session, address, "tmb");
      store.appendRun({ kind: "agent", role: "worker", host: "codex", session }, { role: "worker" });
    };
    const toldBy = () => Object.fromEntries(live().conversations.map((s) => [s.address, s.told_by]));

    test("the one open is told by its name alone beside two ended ones, which are told by their addresses", () => {
      for (const address of ["dashboard", "dashboard-2"]) {
        dashboard(address);
        store.endSession("codex", address);
      }
      dashboard("dashboard-3");
      expect(toldBy()).toEqual({ dashboard: "address", "dashboard-2": "address", "dashboard-3": "name" });
    });

    test("two open ones are told by their addresses, and once one ends only that one still is", () => {
      for (const address of ["dashboard", "dashboard-2"]) dashboard(address);
      expect(toldBy()).toEqual({ dashboard: "address", "dashboard-2": "address" });
      store.endSession("codex", "dashboard");
      expect(toldBy()).toEqual({ dashboard: "address", "dashboard-2": "name" });
    });
  });

  test("two sessions of one name on one app are told by the address, and each has its own start to be told by without one", () => {
    const starts = ["2026-12-20T10:00:00.000Z", "2026-12-20T10:10:00.000Z"];
    starts.forEach((at, index) => {
      setSystemTime(new Date(at));
      const id = store.openSession({ host: "codex", hostSessionId: `twin-${index}`, role: "planner" });
      store.sessions.setHostName(HUMAN, id, "Fix login");
    });
    expect(live().conversations.map((s) => [s.address, s.told_by, s.started_at]).sort()).toEqual(starts.map((at) => [null, "address", at]));
  });

  test("two sessions of one name on one app with no address are told by the second only when they started in one minute", () => {
    const open = (id: string, at: string, name: string) => {
      setSystemTime(new Date(at));
      store.sessions.setHostName(HUMAN, store.openSession({ host: "codex", hostSessionId: id, role: "planner" }), name);
    };
    open("a", "2026-12-20T10:00:05.000Z", "Fix login");
    open("b", "2026-12-20T10:00:40.000Z", "Fix login");
    open("c", "2026-12-20T10:01:10.000Z", "Fix login");
    open("d", "2026-12-20T10:00:06.000Z", "Other");
    expect(live().conversations.map((s) => [s.started_at.slice(11, 19), s.told_by]).sort()).toEqual([["10:00:05", "second"], ["10:00:06", "name"], ["10:00:40", "second"], ["10:01:10", "address"]]);
  });

  test("a conversation a clear carried on is one, with the runs of both its sessions, its first start and its newest name", () => {
    setSystemTime(new Date(clock - 2 * LATER));
    const { session, worker, planner } = openSession("claude-code");
    const startedAt = store.getSession(session)!.startedAt;
    store.sessions.setHostName(planner, session, "Planner");
    store.appendRun(worker, { role: "worker" });
    setSystemTime(new Date(clock));
    const next = clear("claude-code", "claude-code-1", "claude-code-2");
    store.sessions.setHostName(planner, next, "Release Notes");
    store.appendRun({ ...worker, session: next }, { role: "worker" });
    const read = live();
    expect(read.conversations).toEqual([expect.objectContaining({ id: conversationOf(session), name: "Release Notes", told_by: "name", started_at: startedAt, ended_at: null, live: true })]);
    expect(read.conversations[0]!.session_ids.toSorted()).toEqual([session, next].toSorted());
    expect(read.sessions).toEqual([]);
    expect(read.runs.map((r) => r.session_id).sort()).toEqual([session, next].toSorted());
  });

  test("a conversation is live by any of its sessions, and has ended once none is open", () => {
    const { session, worker } = openSession("claude-code");
    store.appendRun(worker, { role: "worker" });
    clear("claude-code", "claude-code-1", "claude-code-2");
    const connected = (hostSessionId: string) => live(undefined, undefined, { ...leases([]), sessions: [{ host: "claude-code", hostSessionId }] }).conversations.map((s) => [s.id, s.live_by]);
    expect(connected("claude-code-2")).toEqual([[conversationOf(session), "connection"]]);
    expect(connected("claude-code-1")).toEqual([[conversationOf(session), "connection"]]);
    expect(connected("another")).toEqual([[conversationOf(session), null]]);
    store.endSession("claude-code", "claude-code-2");
    expect(live().conversations.map((s) => s.ended_at !== null)).toEqual([true]);
  });

  test("two sessions of one conversation are no namesakes, and another open conversation of the name is one", () => {
    const { session, worker, planner } = openSession("claude-code");
    store.sessions.setHostName(planner, session, "Dashboard");
    store.appendRun(worker, { role: "worker" });
    const next = clear("claude-code", "claude-code-1", "claude-code-2");
    store.sessions.setHostName(planner, next, "Dashboard");
    expect(live().conversations.map((s) => [s.name, s.told_by])).toEqual([["Dashboard", "name"]]);
    store.sessions.setHostName(HUMAN, store.openSession({ host: "claude-code", hostSessionId: "other", role: "planner" }), "Dashboard");
    expect(live().conversations.map((s) => s.told_by)).toEqual(["second", "second"]);
  });

  test("a worker's own session is no conversation and no namesake of one, whether a conversation started it or not", () => {
    const { session, planner } = openSession("claude-code");
    store.sessions.setHostName(planner, session, "claude-code");
    const own = ["w1", "w2"].map((hostSessionId, at) => store.openSession({ host: "claude-code", hostSessionId, role: "worker", parentId: at === 0 ? session : null }));
    const read = live();
    expect(read.conversations.map((s) => [s.id, s.told_by])).toEqual([[conversationOf(session), "name"]]);
    expect(read.sessions.map((s) => [s.id, s.role, s.told_by]).sort()).toEqual(own.map((id) => [id, "worker", "name"]).sort());
  });

  test("an ended session is left out, unless a run without an end still names it, which the rule holds quiet", () => {
    openSession("codex");
    store.endSession("codex", "codex-1");
    expect(live().conversations).toEqual([]);
    const held = openSession("antigravity");
    store.appendRun(held.worker, { role: "worker" });
    store.endSession("antigravity", "antigravity-1");
    clock += LATER;
    const read = live();
    expect(read.conversations.map((s) => [s.id, s.ended_at !== null])).toEqual([[conversationOf(held.session), true]]);
    expect(read.runs.map((r) => r.stalled)).toEqual([true]);
  });

  test("a run past its role's usual time is stalled when its host cannot tell or saw it quiet, and running when its host saw it lately", () => {
    const { worker } = openSession("claude-code");
    const run = store.appendRun(worker, { role: "worker" });
    store.bindRunAgent(worker, run, "agent-1");
    const fresh = live().runs[0]!;
    expect(fresh.stalled).toBe(false);
    expect(Date.parse(fresh.stalled_at!) - Date.parse(fresh.last_event_at)).toBe(30 * MINUTE);

    clock += LATER;
    expect(live().runs[0]).toMatchObject({ stalled: true, stalled_at: null });
    const seen = (minutesAgo: number): ActivitySource => ({ projectDir: "/shop", probe: () => new Date(clock - minutesAgo * MINUTE) });
    expect(live(undefined, seen(35)).runs[0]).toMatchObject({ stalled: true, last_event_at: new Date(clock - 35 * MINUTE).toISOString() });
    expect(live(undefined, seen(2)).runs[0]).toMatchObject({ stalled: false, last_event_at: new Date(clock - 2 * MINUTE).toISOString() });
  });

  test("a session with no end and no event in the window is not live, and one with an event in it is", () => {
    const { session } = openSession("antigravity");
    expect(live().conversations.map((s) => [s.id, s.live])).toEqual([[conversationOf(session), true]]);
    clock += 30 * MINUTE - 1_000;
    expect(live().conversations[0]!.live).toBe(true);
    clock += LATER;
    const silent = live().conversations;
    expect(silent.map((s) => [s.id, s.live, s.ended_at])).toEqual([[conversationOf(session), false, null]]);
    expect(Date.parse(silent[0]!.last_event_at)).toBeLessThan(clock - 30 * MINUTE);
  });

  test("a silent session is live again when its host shows it active in the window, and not when the host saw it before that", () => {
    openSession("claude-code");
    clock += LATER;
    const seen = (minutesAgo: number): ActivitySource => ({ projectDir: "/shop", probe: () => new Date(clock - minutesAgo * MINUTE) });
    expect(live(undefined, seen(2)).conversations[0]!.live).toBe(true);
    expect(live(undefined, seen(35)).conversations[0]!.live).toBe(false);
    expect(live(undefined, { projectDir: "/shop", probe: () => { throw new Error("no host"); } }).conversations[0]!.live).toBe(false);
  });

  test("a card live by its host's activity has the time of that activity as its last event, and one live by the record the record's", () => {
    const quiet = openSession("claude-code");
    const activeAt = new Date(clock + LATER - 2 * MINUTE);
    const seen: ActivitySource = { projectDir: "/shop", probe: (host) => (host === "claude-code" ? activeAt : null) };
    const recorded = live().conversations[0]!.last_event_at;
    expect(live(undefined, seen).conversations[0]).toMatchObject({ live_by: "recent_event", last_event_at: recorded });

    clock += LATER;
    setSystemTime(new Date(clock - 5 * MINUTE));
    const busy = openSession("codex");
    expect(live(undefined, seen, leases([], { unnamed: true })).conversations.map((s) => [s.id, s.live_by, s.last_event_at])).toEqual([
      [conversationOf(quiet.session), "recent_event", activeAt.toISOString()],
      [conversationOf(busy.session), "recent_event", new Date(clock - 5 * MINUTE).toISOString()],
    ]);
    const elsewhere = [{ host: "claude-code", hostSessionId: "claude-code-1" }];
    expect(live(undefined, seen, leases([], { unnamed: true, elsewhere })).conversations.map((s) => [s.id, s.live_by, s.last_event_at])).toEqual([
      [conversationOf(busy.session), "recent_event", new Date(clock - 5 * MINUTE).toISOString()],
      [conversationOf(quiet.session), null, recorded],
    ]);
  });

  test("a session a running tool server's lease names is live by its connection, whatever its last event's age", () => {
    const { session } = openSession("claude-code");
    clock += 30 * LATER;
    expect(live(undefined, undefined, leases(["claude-code"])).conversations.map((s) => [s.id, s.live, s.live_by])).toEqual([[conversationOf(session), true, "connection"]]);
  });

  test("a session whose host's servers name their sessions is not live once no running lease names it, recent event or not", () => {
    const { session } = openSession("claude-code");
    expect(live(undefined, undefined, leases([])).conversations.map((s) => [s.id, s.live, s.live_by])).toEqual([[conversationOf(session), false, null]]);
    const seen: ActivitySource = { projectDir: "/shop", probe: () => new Date(clock) };
    expect(live(undefined, seen, leases([])).conversations[0]!.live_by).toBeNull();
    expect(live(undefined, undefined, { ...leases([]), sessions: [{ host: "claude-code", hostSessionId: "another" }] }).conversations[0]!.live_by).toBeNull();
  });

  test("a session of a host whose servers name none is live by a recent event, and not live with neither a lease nor one", () => {
    const { session } = openSession("antigravity");
    expect(live(undefined, undefined, leases([])).conversations.map((s) => [s.id, s.live_by])).toEqual([[conversationOf(session), "recent_event"]]);
    clock += LATER;
    expect(live(undefined, undefined, leases([])).conversations.map((s) => [s.id, s.live, s.live_by])).toEqual([[conversationOf(session), false, null]]);
  });

  test("named Codex and Antigravity sessions with an old last event read live by connection, and unnamed ones read not live when every lease names a session", () => {
    const namingHosts = ["claude-code", "codex", "antigravity"];
    const codex = openSession("codex");
    const agy = openSession("antigravity");
    // Recent events, but no lease names either session and every lease is named: not live.
    expect(live(undefined, undefined, leases([], { namingHosts })).conversations.map((s) => [s.host, s.live, s.live_by]).sort()).toEqual([
      ["antigravity", false, null],
      ["codex", false, null],
    ]);
    // Old last events, but running leases name both sessions: live by connection.
    clock += 30 * LATER;
    expect(live(undefined, undefined, leases(["codex", "antigravity"], { namingHosts })).conversations.map((s) => [s.id, s.host, s.live, s.live_by]).sort()).toEqual(
      [
        [conversationOf(agy.session), "antigravity", true, "connection"],
        [conversationOf(codex.session), "codex", true, "connection"],
      ].sort(),
    );
  });

  test("with a running lease that names no session, as an older build's, or with no lease kept at all, the record's rule judges every host", () => {
    openSession("claude-code");
    expect(live(undefined, undefined, leases([], { unnamed: true })).conversations[0]!.live_by).toBe("recent_event");
    expect(live(undefined, undefined, null).conversations[0]!.live_by).toBe("recent_event");
    expect(live().conversations[0]!.live_by).toBe("recent_event");
    clock += LATER;
    expect(live(undefined, undefined, leases([], { unnamed: true })).conversations[0]!.live_by).toBeNull();
    expect(live(undefined, undefined, leases(["claude-code"], { unnamed: true })).conversations[0]!.live_by).toBe("connection");
  });

  test("a session with a run still running is live whatever its last event, and not once the rule holds its run stalled", () => {
    const { worker } = openSession("claude-code");
    const run = store.appendRun(worker, { role: "worker" });
    store.bindRunAgent(worker, run, "agent-1");
    const usual = store.usualDuration("worker", new Date(clock)).thresholdMs;
    clock += Math.max(usual, LATER) - MINUTE;
    const seen: ActivitySource = { projectDir: "/shop", probe: (_host, target) => (target.hostAgentId === undefined || target.hostAgentId === null ? null : new Date(clock - MINUTE)) };
    const running = live(undefined, seen);
    expect(running.runs[0]!.stalled).toBe(false);
    expect(running.conversations[0]!.live).toBe(true);
    clock += usual + LATER;
    const stalled = live();
    expect(stalled.runs[0]!.stalled).toBe(true);
    expect(stalled.conversations[0]!.live).toBe(false);
  });

  test("the open tasks are those in progress and in review", () => {
    const { planner } = openSession("codex");
    const first = taskOf(planner, "one");
    taskOf(planner, "two");
    const writer = new Database(record.path);
    writer.run("UPDATE tasks SET state = 'in_review' WHERE id = ?", [first]);
    writer.close();
    expect(live().tasks.map((t) => t.state).sort()).toEqual(["in_progress", "in_review"]);
  });

  test("a run that names no session keeps none, and a task shows its latest run", () => {
    const { planner } = openSession("codex");
    const task = taskOf(planner, "one");
    const bare = { kind: "agent", role: "worker", host: "codex" } as const;
    const old = store.appendRun(bare, { taskId: task, role: "worker", startedAt: "2026-01-01T00:00:00.000Z" });
    store.endRun(bare, old, { outcome: "stopped", stopCause: "max_turns" });
    const latest = store.appendRun(bare, { taskId: task, role: "worker" });
    const read = live();
    expect(read.runs.map((r) => [r.id, r.session_id, r.host])).toEqual([[latest, null, "codex"]]);
    expect(read.tasks).toEqual([expect.objectContaining({ id: task, state: "in_progress", issue_title: "Issue of one", pull_request: null, run_id: latest, run_role: "worker", run_host: "codex", run_ended_at: null })]);
  });

  test("a freeze in force is named with its reason, and a lifted one is not", () => {
    const freeze = store.recordFreeze(HUMAN, { reason: "release day" });
    expect(live().frozen).toMatchObject({ reason: "release day" });
    store.liftFreeze(HUMAN, freeze, new Date().toISOString());
    expect(live().frozen).toBeNull();
  });

  test("narrowed to a repo, only the sessions, runs and tasks of its work are read", () => {
    const first = openSession("claude-code");
    const second = openSession("codex");
    store.appendRun(first.worker, { taskId: taskOf(first.planner, "one", "shop"), role: "worker" });
    taskOf(second.planner, "two", "api");
    expect(live().conversations).toHaveLength(2);
    const read = live("api");
    expect(read.conversations.map((s) => [s.host, s.repos])).toEqual([["codex", ["api"]]]);
    expect(read.runs).toEqual([]);
    expect(read.tasks.map((t) => [t.title, t.repo])).toEqual([["two", "api"]]);
    expect(read).toMatchObject({ tasks_in_no_pull_request: 1, last_run_at: null });
  });
});

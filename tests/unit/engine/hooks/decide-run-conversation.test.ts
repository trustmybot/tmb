// A run started under one session of a conversation, and events of its agent under the session the conversation goes on in:
// they bind, stop and resume the run, while those of another conversation, or of a session with none, change nothing.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import path from "node:path";
import { decide, judgePush, MAIN_AGENT, startableSpawns } from "../../../../src/engine/index.ts";
import type { Actor, ModelUsage, Run } from "../../../../src/engine/record/index.ts";
import { nameSpawn, type SpawnCandidate } from "../../../../src/engine/tools/handlers/index.ts";
import { allowedGateCallsOf, writeOlderGateDecision } from "../../../lib/record-rows.ts";
import { createRecord, event, gateCalls, project, useDecideProject, withStore } from "./decide-fixtures.ts";

setDefaultTimeout(30_000);

useDecideProject();

const HOST = "host-a";
const PLANNER = { kind: "agent", role: "planner", host: HOST } as const;
const EARLIER = "host-session-1";
const LATER = "host-session-2";
const OTHER = "host-session-other";
const WORKERS_OWN = "host-session-worker";
const AGENT = "agent-1";
const COST: ModelUsage[] = [{ model: "test-model", inputTokens: 2, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 }];
const STRANGERS = [["another conversation", OTHER], ["a session with no conversation", WORKERS_OWN]] as const;
const ROLES = ["worker", "reviewer"] as const;
type Role = (typeof ROLES)[number];

let taskId: string;
let featureId: string;

/** A task in progress and an open feature branch, a planner's session, another planner's and a worker's own. */
function seed(): void {
  createRecord();
  withStore((store) => {
    featureId = store.createFeature(PLANNER, { name: "feat/goal", baseBranch: "main", baseCommit: "0".repeat(40) });
    const issueId = store.createIssue(PLANNER, { title: "goal" });
    taskId = store.appendTask(PLANNER, { issueId, title: "task", spec: "{}", state: "in_progress", worktree: mkdtempSync(path.join(project, "wt-")), featureId });
    for (const hostSessionId of [EARLIER, OTHER]) store.openSession({ host: HOST, hostSessionId, role: "planner" });
    store.openSession({ host: HOST, hostSessionId: WORKERS_OWN, role: "worker" });
  });
}

const sessionId = (hostSessionId: string) => withStore((store) => store.sessionOf(HOST, hostSessionId)!.id);

/** The host goes on with the conversation of EARLIER under LATER, which ends EARLIER. */
function goOn(): void {
  withStore((store) => {
    const later = store.openSession({ host: HOST, hostSessionId: LATER, role: "planner" });
    store.conversations.join(PLANNER, later, store.sessionOf(HOST, EARLIER)!.conversationId!);
  });
}

const promptOf = (role: Role) => (role === "worker" ? `task_id=${taskId}` : "feature=feat/goal");
const spawn = (role: Role, hostSessionId = EARLIER) => decide(event({ type: "before-agent-start", role, action: promptOf(role), hostSessionId }));
const start = (role: Role, hostSessionId: string) => decide(event({ type: "agent-tool-call", role, action: "SubagentStart", hostAgentId: AGENT, hostSessionId, started: true }));
const call = (role: Role, hostSessionId: string) => decide(event({ type: "agent-tool-call", role, action: "mcp__tmb__task_brief", hostAgentId: AGENT, hostSessionId }));
const stop = (role: Role, hostSessionId: string, fields: Parameters<typeof event>[0] = {}) =>
  decide(event({ type: "after-agent-stop", role, action: role, prompt: promptOf(role), hostSessionId, cost: COST, usageSource: "transcript", ...fields }));

function onlyRun(role: Role): Run {
  return withStore((store) => {
    const runs = store.pageRuns({ role, limit: 10, offset: 0 }).runs;
    expect(runs).toHaveLength(1);
    return store.getRun(runs[0]!.id)!;
  });
}

describe.each(ROLES)("a %s's run started before the conversation went on under another session", (role) => {
  test("is bound, stopped, resumed and stopped again under the later one, on one run with its tokens", () => {
    seed();
    spawn(role);
    const { id } = onlyRun(role);
    goOn();

    expect(start(role, LATER).reason).toBe(`${role} run ${id} bound to the subagent ${AGENT} that started for it`);
    expect(stop(role, LATER, { hostAgentId: AGENT }).reason).toBe(`${role} run ${id} ended, stopped`);
    expect(onlyRun(role).cost).toMatchObject(COST);
    expect(call(role, LATER).reason).toContain(`${role} run ${id} reopened`);
    expect(onlyRun(role).endedAt).toBeNull();
    const whole = [{ ...COST[0]!, inputTokens: 20 }];
    stop(role, LATER, { hostAgentId: AGENT, cost: whole });
    expect(onlyRun(role).endedAt).not.toBeNull();
    expect(onlyRun(role).cost).toMatchObject(whole);
    expect(onlyRun(role).sessionId).toBe(sessionId(EARLIER));
  });

  test("bound under the earlier one, is stopped under the later one", () => {
    seed();
    spawn(role);
    start(role, EARLIER);
    goOn();
    stop(role, LATER, { hostAgentId: AGENT });
    expect(onlyRun(role).endedAt).not.toBeNull();
    expect(onlyRun(role).cost).toMatchObject(COST);
  });

  test.each([["naming its work", {}], ["naming nothing", { prompt: undefined }]])("with no agent id, is ended by a stop %s", (_what, fields) => {
    seed();
    spawn(role);
    goOn();
    stop(role, LATER, fields);
    expect(onlyRun(role).endedAt).not.toBeNull();
    expect(onlyRun(role).cost).toMatchObject(COST);
  });

  test("still takes the events of the earlier one", () => {
    seed();
    spawn(role);
    goOn();
    start(role, EARLIER);
    stop(role, EARLIER, { hostAgentId: AGENT });
    expect(onlyRun(role).cost).toMatchObject(COST);
  });

  test.each(STRANGERS)("is not bound or ended by an event of %s", (_whose, stranger) => {
    seed();
    spawn(role);
    goOn();
    start(role, stranger);
    expect(withStore((store) => store.agentRun(role, HOST, AGENT))).toBeNull();
    stop(role, stranger);
    stop(role, stranger, { prompt: undefined });
    expect(onlyRun(role).endedAt).toBeNull();

    start(role, LATER);
    expect(stop(role, stranger, { hostAgentId: AGENT }).reason).toContain("conflicts with its bound run");
    expect(onlyRun(role).endedAt).toBeNull();
    expect(onlyRun(role).cost).toBeNull();
  });

  test.each(STRANGERS)("is not resumed by a call from %s", (_whose, stranger) => {
    seed();
    spawn(role);
    start(role, EARLIER);
    stop(role, EARLIER, { hostAgentId: AGENT });
    goOn();
    call(role, stranger);
    expect(onlyRun(role).endedAt).not.toBeNull();
    call(role, LATER);
    expect(onlyRun(role).endedAt).toBeNull();
  });
});

test("the late cost of a run that ended with its task is written under the later session, never under another conversation's", () => {
  seed();
  spawn("worker");
  withStore((store) => {
    store.endRun(PLANNER, store.openRuns("worker")[0]!.id, { outcome: "finished", cost: null });
    store.updateTask(PLANNER, taskId, { state: "done", move: { cause: "folded", causeRef: null } });
  });
  goOn();
  stop("worker", OTHER);
  expect(onlyRun("worker").cost).toBeNull();
  stop("worker", LATER);
  expect(onlyRun("worker").cost).toMatchObject(COST);
});

test("a session of the conversation that claims a run leaves the planner's unbound reviewer run alone", () => {
  seed();
  const reviewer = withStore((store) => {
    store.createRole(PLANNER, { name: "auditor", purpose: "audit", prompt: "You audit." });
    return store.appendRun({ ...PLANNER, session: store.sessionOf(HOST, EARLIER)!.id }, { role: "reviewer" });
  });
  goOn();
  const claimed = decide(event({ type: "main-agent-prompt", role: "main-agent", action: "agent=auditor", hostSessionId: LATER }));
  expect(claimed.reason).toContain("claimed by the session's first prompt");
  expect(withStore((store) => store.getRun(reviewer)!.endedAt)).toBeNull();
});

describe("a named start on work that has an open run", () => {
  const candidate = (): SpawnCandidate => ({ kind: "task", id: taskId, title: "task" });
  const named = (hostSessionId: string) =>
    decide(event({ type: "before-agent-start", role: "worker", action: "task", hostSessionId, spawnRequest: { kind: "task", name: nameNow(), namer } }));
  const namer = (title: string, suffix = "") => `${title.toLowerCase()}${suffix}`;
  const nameNow = () => withStore((store) => nameSpawn(store, namer, candidate())!);
  const startable = (hostSessionId: string) => startableSpawns(project, 5, namer, HOST, hostSessionId).map(({ id }) => id);
  /** With no feature branch open, as whether one waits for a review is read from git, which this project has none of. */
  const seedTaskAlone = () => {
    seed();
    withStore((store) => store.updateFeature(PLANNER, featureId, { state: "abandoned" }));
  };

  test("is offered on another host once the planner that opened it is gone, though its worker named its task", () => {
    seedTaskAlone();
    spawn("worker");
    decide(event({ type: "worker-in-folder", role: "worker", action: project, task: taskId, hostAgentId: AGENT, hostSessionId: EARLIER, startPrompt: () => `task_id=${taskId}` }));
    expect(withStore((store) => store.boundAgentId(onlyRun("worker").id))).toBe(AGENT);
    const offered = () => startableSpawns(project, 5, namer, "host-b", "host-b-session").map(({ id }) => id);
    expect(offered()).not.toContain(taskId);
    withStore((store) => store.endSession(HOST, EARLIER, null));
    expect(offered()).toContain(taskId);
  });

  test("is allowed in the later session of the conversation that opened it, and refused in another one", () => {
    seedTaskAlone();
    expect(named(EARLIER).decision).toBe("allow");
    goOn();
    expect(startable(OTHER)).not.toContain(taskId);
    expect(named(OTHER).reason).toContain("in another session");
    expect(startable(LATER)).toContain(taskId);
    expect(named(LATER).decision).toBe("allow");
  });

  test("is allowed in another conversation once no session of the first is open", () => {
    seedTaskAlone();
    named(EARLIER);
    goOn();
    withStore((store) => store.endSession(HOST, LATER));
    expect(startable(OTHER)).toContain(taskId);
    expect(named(OTHER).decision).toBe("allow");
  });
});

test("a push under the later session names the one open run of its conversation", () => {
  seed();
  spawn("worker");
  goOn();
  const pushed = (hostSessionId: string) => {
    const pusher: Actor = { kind: "agent", role: "worker", host: HOST, session: sessionId(hostSessionId) };
    judgePush(project, "origin", "", project, pusher);
    return gateCalls().at(-1)!.runId;
  };
  expect(pushed(LATER)).toBe(onlyRun("worker").id);
  expect(pushed(OTHER)).toBeNull();
});

describe("a session's first prompt is its first alone", () => {
  const prompted = (action: string) => decide(event({ type: "main-agent-prompt", role: MAIN_AGENT, action, hostSessionId: WORKERS_OWN, folder: withStore((store) => store.getTask(taskId)!.worktree!) }));
  const NOT_JUDGED = { decision: "allow" } as const;

  test("when nothing was judged in it, it is judged, and a later one is not", () => {
    seed();
    expect(prompted("Hello.").reason).toBeDefined();
    expect(withStore(allowedGateCallsOf)).toMatchObject([{ type: "main-agent-prompt", sessionId: sessionId(WORKERS_OWN) }]);
    expect(prompted(promptOf("worker"))).toEqual(NOT_JUDGED);
    expect(withStore((store) => store.openRuns("worker"))).toEqual([]);
  });

  test("when an older tmb allowed one in it, none is judged", () => {
    seed();
    const actor: Actor = { kind: "agent", role: "worker", host: HOST, session: sessionId(WORKERS_OWN) };
    withStore((store) => writeOlderGateDecision(store, actor, { event: '{"type":"main-agent-prompt"}', decision: "allow" }));
    expect(prompted(promptOf("worker"))).toEqual(NOT_JUDGED);
    expect(withStore((store) => store.openRuns("worker"))).toEqual([]);
  });

  test.each(["deny", null] as const)("when one in it was answered %s, none is judged", (answer) => {
    seed();
    const actor: Actor = { kind: "agent", role: "worker", host: HOST, session: sessionId(WORKERS_OWN) };
    withStore((store) => {
      const id = store.askGateDecision(actor, '{"type":"main-agent-prompt"}');
      if (answer !== null) store.answerGateDecision(actor, id, answer, "no");
      expect(store.hasSessionDecision(actor.session!, "before-push")).toBe(false);
    });
    expect(prompted(promptOf("worker"))).toEqual(NOT_JUDGED);
  });
});

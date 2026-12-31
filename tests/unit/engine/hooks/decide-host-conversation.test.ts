// The host goes on with a conversation under a new session, and a subagent's event comes under it before the session's next prompt:
// tmb asks the host then, so the event reaches the run its conversation holds. The host is a stand-in that says what each test tells it.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import path from "node:path";
import { decide, type HostConversation, registerHostConversations } from "../../../../src/engine/index.ts";
import type { ModelUsage, Run } from "../../../../src/engine/record/index.ts";
import { createRecord, event, gateDecisions, project, useDecideProject, withStore } from "./decide-fixtures.ts";

setDefaultTimeout(30_000);

useDecideProject();

const HOST = "host-asked";
const PLANNER = { kind: "agent", role: "planner", host: HOST } as const;
const CHAT = "chat-1";
const EARLIER = "host-session-1";
const LATER = "host-session-2";
const LATEST = "host-session-3";
const OTHER = "host-session-other";
const AGENT = "agent-1";
const COST: ModelUsage[] = [{ model: "test-model", inputTokens: 2, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 }];

let taskId: string;
let answer: (hostSessionId: string) => HostConversation | null;
let asked: string[];

const chat = (id: string, ...hostSessionIds: string[]): HostConversation => ({ id, hostSessionIds, currentHostSessionId: hostSessionIds.at(-1)! });
const say = (said: HostConversation | null): void => void (answer = () => said);
const fail = (): void => {
  answer = () => {
    throw new Error("the host's file is locked");
  };
};

const open = (hostSessionId: string) => withStore((store) => store.openSession({ host: HOST, hostSessionId, role: "planner" }));
const sessionOf = (hostSessionId: string) => withStore((store) => store.sessionOf(HOST, hostSessionId));
const conversationOf = (hostSessionId: string) => withStore((store) => store.conversations.ofSession(store.sessionOf(HOST, hostSessionId)!.id)!);

const spawn = (hostSessionId = EARLIER) => decide(event({ type: "before-agent-start", host: HOST, role: "worker", action: `task_id=${taskId}`, hostSessionId }));
const start = (hostSessionId: string, hostAgentId = AGENT) => decide(event({ type: "agent-tool-call", host: HOST, role: "worker", action: "SubagentStart", hostAgentId, hostSessionId, started: true }));
const call = (hostSessionId: string, hostAgentId = AGENT) => decide(event({ type: "agent-tool-call", host: HOST, role: "worker", action: "mcp__tmb__task_brief", hostAgentId, hostSessionId }));
const stop = (hostSessionId: string) =>
  decide(event({ type: "after-agent-stop", host: HOST, role: "worker", action: "worker", prompt: `task_id=${taskId}`, hostAgentId: AGENT, hostSessionId, cost: COST, usageSource: "transcript" }));

function onlyRun(): Run {
  return withStore((store) => {
    const { runs } = store.pageRuns({ role: "worker", limit: 10, offset: 0 });
    expect(runs).toHaveLength(1);
    return store.getRun(runs[0]!.id)!;
  });
}

/** What each event needs before it, under EARLIER, and whether it then took effect on the one run. */
const EVENTS = {
  stop: { before: () => void start(EARLIER), send: stop, tookEffect: () => onlyRun().endedAt !== null && onlyRun().cost !== null },
  start: { before: () => {}, send: start, tookEffect: () => withStore((store) => store.agentRun("worker", HOST, AGENT)) !== null },
  "resuming call": { before: () => (start(EARLIER), void stop(EARLIER)), send: call, tookEffect: () => onlyRun().endedAt === null },
} as const;
const KINDS = Object.keys(EVENTS) as (keyof typeof EVENTS)[];

beforeEach(() => {
  asked = [];
  say(null);
  registerHostConversations(HOST, { ofSession: (id) => (asked.push(id), answer(id)), holding: () => [], named: () => null });
  createRecord();
  withStore((store) => {
    const issueId = store.createIssue(PLANNER, { title: "goal" });
    taskId = store.appendTask(PLANNER, { issueId, title: "task", spec: "{}", state: "in_progress", worktree: mkdtempSync(path.join(project, "wt-")) });
  });
  open(EARLIER);
  open(OTHER);
  spawn();
});

describe.each(KINDS)("a subagent's %s under the conversation's new session", (kind) => {
  const { before, send, tookEffect } = EVENTS[kind];

  test.each([["on record", true], ["not on record yet", false]])("reaches the run when the host lists the session, %s", (_what, isOpen) => {
    before();
    if (isOpen) open(LATER);
    say(chat(CHAT, EARLIER, LATER));
    asked = [];
    send(LATER);
    expect(tookEffect()).toBe(true);
    expect(conversationOf(LATER)).toMatchObject({ hostConversationId: CHAT, sessionId: sessionOf(LATER)!.id, sessionIds: [sessionOf(EARLIER)!.id, sessionOf(LATER)!.id] });
    expect(asked).toEqual([LATER]);

    call(LATER);
    stop(LATER);
    expect(asked).toEqual([LATER]);
  });

  test.each([
    ["lists it in another conversation", () => say(chat("chat-2", OTHER, LATER))],
    ["does not list it", () => say(chat(CHAT, EARLIER))],
    ["says nothing", () => say(null)],
    ["throws", fail],
  ])("changes no run when the host %s", (_what, hostSays) => {
    before();
    const run = onlyRun();
    hostSays();
    expect(send(LATER).decision).toBe("allow");
    expect(tookEffect()).toBe(false);
    expect(onlyRun()).toEqual(run);
    expect(conversationOf(EARLIER).sessionIds).toEqual([sessionOf(EARLIER)!.id]);
  });

  test("leaves the session the host names as current the current one, which is opened when it is not on record", () => {
    before();
    say(chat(CHAT, EARLIER, LATER, LATEST));
    send(LATER);
    expect(tookEffect()).toBe(true);
    expect(conversationOf(LATER).sessionId).toBe(sessionOf(LATEST)!.id);
    expect(sessionOf(LATER)!.endedAt).not.toBeNull();
  });
});

test("a run the conversation holds under a session the host no longer lists is resumed once that session ended", () => {
  say(chat(CHAT, EARLIER));
  start(EARLIER);
  stop(EARLIER);
  say(chat(CHAT, LATER));
  call(LATER);
  expect(onlyRun().endedAt).not.toBeNull();
  withStore((store) => store.endSession(HOST, EARLIER));
  call(LATER);
  expect(onlyRun().endedAt).toBeNull();
});

test("a tool call that is no decision records no decision and no session, and asks the host only when it could be one", () => {
  start(EARLIER);
  const before = gateDecisions().length;
  asked = [];
  say(chat(CHAT, EARLIER, LATER));
  call(LATER);
  call(LATER, "agent-2");
  expect(asked).toEqual([]);
  start(LATER, "agent-2");
  expect(asked).toEqual([LATER]);
  expect(gateDecisions()).toHaveLength(before);
  expect(sessionOf(LATER)).toBeNull();
  expect(conversationOf(EARLIER).hostConversationId).toBeNull();
});

test("a main agent's event does not ask the host", () => {
  asked = [];
  decide(event({ type: "main-agent-prompt", host: HOST, role: "main-agent", action: "go on", hostSessionId: LATER }));
  expect(asked).toEqual([]);
});

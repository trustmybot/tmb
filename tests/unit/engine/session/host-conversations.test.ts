// A planner's session goes on in the conversation its host lists it in, whenever the host first lists it, and the sessions recorded before
// tmb asked are grouped once. The host is a stand-in that says what each test tells it.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { handleEvent, type HostConversation, registerHostConversations } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { groupPastSessions, messageActs } from "../../../../src/engine/session/index.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const HOST = "host-chats";
const START = Date.parse("2026-12-01T00:00:00.000Z");
const at = (minute: number): string => new Date(START + minute * 60_000).toISOString();

let project: string;
let store: Store;
/** What the host says now, unless it fails with `failure`. */
let chats: HostConversation[];
let failure: Error | null;

/** A chat with these sessions, the last its current one. */
const chat = (id: string, ...hostSessionIds: string[]): HostConversation => ({ id, hostSessionIds, currentHostSessionId: hostSessionIds.at(-1)! });
const say = (...said: HostConversation[]): void => void (chats = said);
const answer = <T>(value: T): T => {
  if (failure !== null) throw failure;
  return value;
};

const clock = (minute: number): void => void setSystemTime(new Date(at(minute)));
const idOf = (hostSessionId: string): string => store.sessionOf(HOST, hostSessionId)!.id;
const sessionOf = (hostSessionId: string) => store.sessionOf(HOST, hostSessionId)!;
const conversationOf = (hostSessionId: string) => store.conversations.ofSession(idOf(hostSessionId))!;
const open = (hostSessionId: string, minute: number): string => {
  clock(minute);
  return store.openSession({ host: HOST, hostSessionId, role: "planner", starting: true });
};
const base = (hostSessionId: string) => ({ projectDir: project, host: HOST, hostSessionId });
const start = (hostSessionId: string, minute: number, cleared = false): string => {
  clock(minute);
  return handleEvent({ type: "session-start", ...base(hostSessionId), unattended: false, cleared, texts: { withRole: false } }).context;
};
const turn = (hostSessionId: string, minute: number, prompt = "go on"): string => {
  clock(minute);
  return handleEvent({ type: "planner-turn", ...base(hostSessionId), prompt }).context;
};
const end = (hostSessionId: string, minute: number, cleared = false): void => {
  clock(minute);
  handleEvent({ type: "session-end", ...base(hostSessionId), cleared });
};
const acts = (id: string) => messageActs(store, { kind: "agent", role: "planner", host: HOST, session: id }, {});

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-host-conversations-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  chats = [];
  failure = null;
  registerHostConversations(HOST, {
    ofSession: (id) => answer(chats.find(({ hostSessionIds }) => hostSessionIds.includes(id)) ?? null),
    holding: (ids) => answer(chats.filter(({ hostSessionIds }) => hostSessionIds.some((id) => ids.includes(id)))),
  });
});

afterEach(() => {
  setSystemTime();
  registerHostConversations(HOST, { ofSession: () => null, holding: () => [] });
  store.close();
  rmSync(project, { recursive: true, force: true });
});

describe("a session that its host lists beside an older one", () => {
  /** A named chat with labels, a claim and an untold request, and the session that asked for it. */
  function chatWithWork(): { request: string; held: string } {
    say(chat("chat-1", "a"));
    start("a", 0);
    store.sessions.setName(HUMAN, idOf("a"), "billing", "user");
    store.setSessionAreas(HUMAN, idOf("a"), ["area/billing"]);
    start("other", 1);
    const { id: held } = acts(idOf("other")).request("Fix the check", "billing");
    acts(idOf("a")).claim({ message: held });
    const { id: request } = acts(idOf("other")).request("Run the tests", "billing");
    return { request, held };
  }

  function expectGoesOn(held: string): void {
    expect(conversationOf("b")).toMatchObject({ hostConversationId: "chat-1", name: "billing", areas: ["area/billing"], sessionId: idOf("b"), sessionIds: [idOf("a"), idOf("b")], isOpen: true });
    expect(sessionOf("b").endedAt).toBeNull();
    expect(sessionOf("a").endedAt).toBe(at(5));
    expect(store.messages.get(held)!.heldBy).toBe(idOf("b"));
  }

  test("at its start: goes on with the address, the labels, the claims and what was untold, which its start's text holds", () => {
    const { request, held } = chatWithWork();
    say(chat("chat-1", "a", "b"));
    expect(start("b", 5)).toContain(request);
    expectGoesOn(held);
    end("a", 6);
    expectGoesOn(held);
  });

  test("at a later prompt: that turn's text holds what was untold, and a prompt after it writes nothing of the conversation", () => {
    const { request, held } = chatWithWork();
    expect(start("b", 5)).not.toContain(request);
    expect(conversationOf("b").id).not.toBe(conversationOf("a").id);
    expect(turn("b", 6)).not.toContain(request);
    say(chat("chat-1", "a", "b"));
    expect(turn("b", 7)).toContain(request);
    expectGoesOn(held);
    const updatedAt = [conversationOf("b").updatedAt, sessionOf("a").updatedAt];
    expect(turn("b", 8)).not.toContain(request);
    expect([conversationOf("b").updatedAt, sessionOf("a").updatedAt]).toEqual(updatedAt);
  });

  test("at the old session's end: the new one's next turn tells what was untold", () => {
    const { request, held } = chatWithWork();
    start("b", 5);
    say(chat("chat-1", "a", "b"));
    end("a", 6);
    expect(sessionOf("a").endedAt).toBe(at(6));
    expect(conversationOf("b")).toMatchObject({ name: "billing", sessionIds: [idOf("a"), idOf("b")] });
    expect(store.messages.get(held)!.heldBy).toBe(idOf("b"));
    expect(turn("b", 7)).toContain(request);
  });

  test("goes back to an older one the host names as current, which stays open though the host first still named the other", () => {
    say(chat("chat-1", "a", "b"));
    start("a", 0);
    start("b", 5);
    start("a", 9);
    expect([sessionOf("a").endedAt, sessionOf("b").endedAt]).toEqual([at(5), null]);
    say(chat("chat-1", "b", "a"));
    turn("a", 10);
    expect([sessionOf("a").endedAt, sessionOf("b").endedAt]).toEqual([null, at(10)]);
    expect(conversationOf("a")).toMatchObject({ sessionId: idOf("a"), sessionIds: [idOf("a"), idOf("b")] });
  });
});

describe("a session of its own conversation", () => {
  test("is one the host does not list, a fork with its own id, and one whose host fails, and none of their hooks fails", () => {
    say(chat("chat-1", "a"));
    start("a", 0);
    store.sessions.setName(HUMAN, idOf("a"), "billing", "user");
    store.setSessionAreas(HUMAN, idOf("a"), ["area/billing"]);
    start("inherits", 1);
    say(chat("chat-1", "a"), chat("chat-2", "fork"));
    start("fork", 2);
    failure = new Error("the host's file is broken");
    start("broken", 3);
    turn("broken", 4);
    end("broken", 5);
    for (const [id, host] of [["inherits", null], ["fork", "chat-2"], ["broken", null]] as const) {
      expect(conversationOf(id)).toMatchObject({ hostConversationId: host, name: null, areas: [], sessionIds: [idOf(id)] });
    }
    expect(conversationOf("a")).toMatchObject({ name: "billing", sessionIds: [idOf("a")], isOpen: true });
    expect(sessionOf("broken").endedAt).toBe(at(5));
  });

  test("is one that a clear started while its host names another conversation than the cleared one's; one the host says nothing of is carried on", () => {
    say(chat("chat-1", "a"));
    start("a", 0);
    end("a", 1, true);
    say(chat("chat-1", "a"), chat("chat-2", "b"));
    start("b", 1, true);
    expect(conversationOf("b").id).not.toBe(conversationOf("a").id);
    start("c", 1, true);
    expect(conversationOf("c").id).toBe(conversationOf("a").id);
  });

  test("is one a clear joined to a chat before the host named its own", () => {
    say(chat("chat-1", "a"));
    start("a", 0);
    store.sessions.setName(HUMAN, idOf("a"), "billing", "user");
    end("a", 1, true);
    start("b", 1, true);
    expect(conversationOf("b").name).toBe("billing");
    say(chat("chat-1", "a"), chat("chat-2", "b"));
    turn("b", 2);
    expect(conversationOf("a")).toMatchObject({ hostConversationId: "chat-1", name: "billing", sessionIds: [idOf("a")] });
    expect(conversationOf("b")).toMatchObject({ hostConversationId: "chat-2", name: null, sessionIds: [idOf("b")] });
  });

  test("is none for a worker's, though the host lists it, and the chat of a session that claimed a run takes its next one", () => {
    say(chat("chat-1", "w", "b"));
    clock(0);
    store.openSession({ host: HOST, hostSessionId: "w", role: "planner" });
    turn("w", 0);
    store.setSessionRole(HUMAN, idOf("w"), "worker");
    start("b", 1);
    expect(store.conversations.ofSession(idOf("w"))).toBeNull();
    expect(sessionOf("w").endedAt).toBeNull();
    expect(conversationOf("b")).toMatchObject({ hostConversationId: "chat-1", sessionIds: [idOf("b")] });
  });
});

describe("the sessions recorded before tmb asked the hosts", () => {
  /** Two chats, the first with two addresses, a session no host knows of, and a claim, a cost and an untold request on the first chat's oldest. */
  function past(): void {
    for (const [index, id] of ["a", "b", "c", "alone"].entries()) open(id, index);
    store.sessions.setName(HUMAN, idOf("a"), "billing", "user");
    store.sessions.setName(HUMAN, idOf("b"), "invoices", "user");
    store.setSessionAreas(HUMAN, idOf("a"), ["area/billing"]);
    store.endSession(HOST, "a", [{ model: "m", inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }]);
    acts(idOf("alone")).request("Run the tests", "billing");
    say(chat("chat-1", "a", "b", "c"), chat("chat-2", "elsewhere"));
  }
  const recorded = () => ({ conversations: ["a", "b", "c", "alone"].map((id) => conversationOf(id)), newest: store.newestEventId() });

  test("are grouped once at a planner session's start, by the newest address, with nothing lost", () => {
    past();
    const before = { sessions: store.sessions.plannerSessions(), messages: store.messages.openRequests().map(({ id }) => id) };
    start("new", 10);
    expect(conversationOf("a")).toMatchObject({ hostConversationId: "chat-1", name: "invoices", sessionId: idOf("c"), sessionIds: ["a", "b", "c"].map(idOf), isOpen: true });
    expect(conversationOf("alone")).toMatchObject({ hostConversationId: null, sessionIds: [idOf("alone")] });
    expect(store.sessions.plannerSessions().map(({ id, cost }) => ({ id, cost }))).toEqual([...before.sessions.map(({ id, cost }) => ({ id, cost })), { id: idOf("new"), cost: null }]);
    expect(store.messages.openRequests().map(({ id }) => id)).toEqual(before.messages);
    expect(store.deliveries.untold(idOf("c"))).toHaveLength(1);
    expect(sessionOf("b").endedAt).toBe(at(2));

    say(chat("chat-3", "alone"));
    groupPastSessions(store);
    expect(conversationOf("alone").hostConversationId).toBeNull();
  });

  test("stay as they are when the host fails or a join does, and are grouped at a later start", () => {
    past();
    const before = recorded();
    failure = new Error("the host's folder cannot be read");
    groupPastSessions(store);
    expect(recorded()).toEqual(before);
    failure = null;
    chats.push(chat(" ", "alone"));
    groupPastSessions(store);
    expect(recorded()).toEqual(before);
    expect(store.conversations.arePastGrouped()).toBe(false);
    chats.pop();
    groupPastSessions(store);
    expect(conversationOf("a").sessionIds).toHaveLength(3);
    expect(store.conversations.arePastGrouped()).toBe(true);
  });

  test("that a clear joined stay one conversation where the host has an id for each", () => {
    open("a", 0);
    store.endSession(HOST, "a", null, true);
    open("b", 1);
    store.conversations.join(HUMAN, idOf("b"), conversationOf("a").id);
    say(chat("a", "a"), chat("b", "b"));
    groupPastSessions(store);
    expect(conversationOf("a")).toMatchObject({ hostConversationId: "b", sessionIds: [idOf("a"), idOf("b")] });
  });
});

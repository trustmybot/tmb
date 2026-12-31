// A planner's session goes on in the conversation its host lists it in, whenever the host first lists it, and the sessions recorded before
// tmb asked are grouped once. The host is a stand-in that says what each test tells it.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { handleEvent, type HostConversation, registerHostConversations } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { groupPastSessions, joinSubagentConversation, listSessions, messageActs } from "../../../../src/engine/session/index.ts";
import { writeSetting } from "../../../../src/engine/workspace/index.ts";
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
/** The conversation the environment of the asking process names now. */
let named: string | null;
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
  named = null;
  failure = null;
  registerHostConversations(HOST, {
    ofSession: (id) => answer(chats.find(({ hostSessionIds }) => hostSessionIds.includes(id)) ?? null),
    holding: (ids) => answer(chats.filter(({ hostSessionIds }) => hostSessionIds.some((id) => ids.includes(id)))),
    named: () => answer(named),
  });
});

afterEach(() => {
  setSystemTime();
  registerHostConversations(HOST, { ofSession: () => null, holding: () => [], named: () => null });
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
    expect([sessionOf("a").endedAt, sessionOf("b").endedAt]).toEqual([null, null]);
    expect(conversationOf("a").id).not.toBe(conversationOf("b").id);
    say(chat("chat-1", "b", "a"));
    turn("a", 10);
    expect([sessionOf("a").endedAt, sessionOf("b").endedAt]).toEqual([null, at(10)]);
    expect(conversationOf("a")).toMatchObject({ sessionId: idOf("a"), sessionIds: [idOf("a"), idOf("b")] });
  });
});

describe("an earlier session that the user resumes on its own in a terminal, where the host says nothing", () => {
  const planner = (hostSessionId: string): Actor => ({ kind: "agent", role: "planner", host: HOST, session: idOf(hostSessionId) });
  const inTerminal = (hook: () => string): string => {
    const said = chats;
    say();
    try {
      return hook();
    } finally {
      say(...said);
    }
  };
  const claimed = (by: string, to: string): string => {
    const { id } = acts(idOf("other")).request("Fix the check", to);
    acts(idOf(by)).claim({ message: id });
    return id;
  };
  const request = (to: string): string => acts(idOf("other")).request("Run the tests", to).id;
  const holder = (id: string): string | null => store.messages.get(id)!.heldBy;
  const run = (hostSessionId: string): string => store.appendRun(planner(hostSessionId), { role: "worker" });

  /** A chat that an edit took from "a" to "b", with the address, a label and a request that "a" claimed before the edit. */
  function editedChat({ shown }: { shown: string | null } = { shown: "Billing" }): string {
    say(chat("chat-1", "a"));
    start("a", 0);
    store.sessions.setName(HUMAN, idOf("a"), "billing", "user");
    if (shown !== null) store.sessions.setHostName(HUMAN, idOf("a"), shown);
    store.setSessionAreas(HUMAN, idOf("a"), ["area/billing"]);
    start("other", 1);
    const held = claimed("a", "billing");
    say(chat("chat-1", "a", "b"));
    start("b", 5);
    end("a", 5.1);
    return held;
  }

  function expectApart(chatsClaim: string): void {
    expect(conversationOf("b")).toMatchObject({ hostConversationId: "chat-1", name: "billing", areas: ["area/billing"], sessionId: idOf("b"), sessionIds: [idOf("b")], isOpen: true });
    expect(conversationOf("a")).toMatchObject({ hostConversationId: null, hostName: "Billing", areas: [], sessionIds: [idOf("a")] });
    expect(holder(chatsClaim)).toBe(idOf("b"));
  }

  test("while the chat is open: keeps its address, claims, untold news, runs and open state through later prompts of both, and after it ended", () => {
    const chatsClaim = editedChat();
    const chatsNews = request("billing");
    inTerminal(() => start("a", 10));
    expectApart(chatsClaim);
    store.sessions.setName(HUMAN, idOf("a"), "terminal", "user");
    const ownClaim = claimed("a", "terminal");
    const [ownRun, chatsRun] = [run("a"), run("b")];
    for (const minute of [12, 14, 16]) {
      const ownNews = request("terminal");
      const told = turn("b", minute);
      expect(told.includes(chatsNews)).toBe(minute === 12);
      expect(told).not.toContain(ownNews);
      expect(inTerminal(() => turn("a", minute + 1))).toContain(ownNews);
      expectApart(chatsClaim);
      expect(conversationOf("a")).toMatchObject({ name: "terminal", isOpen: true });
      expect(holder(ownClaim)).toBe(idOf("a"));
      expect([ownRun, chatsRun].map((id) => store.conversations.ofRun(id)!.id)).toEqual([conversationOf("a").id, conversationOf("b").id]);
    }
    end("a", 18);
    turn("b", 19);
    say(chat("chat-1", "a", "b", "c"));
    start("c", 20);
    expect(conversationOf("a")).toMatchObject({ name: "terminal", sessionIds: [idOf("a")], isOpen: false });
    expect(sessionOf("a").endedAt).toBe(at(18));
    expect(conversationOf("c")).toMatchObject({ name: "billing", sessionIds: [idOf("b"), idOf("c")] });
  });

  test.each([
    ["at a prompt", (minute: number) => turn("b", minute)],
    ["at a start", (minute: number) => start("b", minute)],
  ])("with nothing else open: is split off when the chat goes on %s, and leaves it the address, labels, claims and untold news", (_, goOn) => {
    const chatsClaim = editedChat();
    end("b", 8);
    inTerminal(() => start("a", 10));
    expect(conversationOf("a")).toMatchObject({ name: "billing", sessionId: idOf("a"), sessionIds: [idOf("a"), idOf("b")] });
    const sharedClaim = claimed("a", "billing");
    const untold = request("billing");
    expect(goOn(12)).toContain(untold);
    for (const minute of [14, 16, 18]) {
      expectApart(chatsClaim);
      expect(holder(sharedClaim)).toBe(idOf("b"));
      expect(store.messages.get(untold)!.toSession).toBe(idOf("b"));
      expect([sessionOf("a").endedAt, sessionOf("b").endedAt, conversationOf("a").name]).toEqual([null, null, null]);
      expect(inTerminal(() => turn("a", minute))).not.toContain(untold);
      turn("b", minute + 1);
    }
    expect(listSessions(store, idOf("other"), {}).map(({ address }) => address)).toContain("billing-2");
  });

  /** The chat's "b", resumed in a terminal after the app closed it and cleared there into "t", which the host does not list, with what "t" got. */
  function clearedInTerminal(): { chatsClaim: string; claim: string; untold: string } {
    const chatsClaim = editedChat({ shown: null });
    end("b", 8);
    inTerminal(() => start("b", 10));
    end("b", 11, true);
    inTerminal(() => start("t", 11, true));
    expect(conversationOf("t")).toMatchObject({ name: "billing", sessionId: idOf("t"), sessionIds: ["a", "b", "t"].map(idOf) });
    return { chatsClaim, claim: claimed("t", "billing"), untold: request("billing") };
  }

  function expectTakenBack(current: string, sessions: string[], { chatsClaim, claim, untold }: ReturnType<typeof clearedInTerminal>): void {
    expect(conversationOf(current)).toMatchObject({ hostConversationId: "chat-1", name: "billing", areas: ["area/billing"], sessionId: idOf(current), sessionIds: sessions.map(idOf), isOpen: true });
    expect(conversationOf("t")).toMatchObject({ hostConversationId: null, name: null, areas: [], sessionIds: [idOf("t")], isOpen: true });
    expect([sessionOf(current).endedAt, sessionOf("t").endedAt]).toEqual([null, null]);
    expect([chatsClaim, claim].map((id) => store.conversations.isSamePlanner(holder(id), idOf(current)))).toEqual([true, true]);
    expect(store.conversations.isSamePlanner(store.messages.get(untold)!.toSession, idOf(current))).toBe(true);
  }

  test.each([
    ["at its start", (minute: number) => start("b", minute)],
    ["at a prompt", (minute: number) => turn("b", minute)],
  ])("and cleared there: the chat's session takes the conversation back %s, and the terminal's goes on in one of its own", (_, goOn) => {
    const work = clearedInTerminal();
    expect(goOn(12)).toContain(work.untold);
    expectTakenBack("b", ["a", "b"], work);
    for (const minute of [14, 16]) {
      const news = request("billing");
      expect(inTerminal(() => turn("t", minute))).not.toContain(news);
      expect(turn("b", minute + 1)).toContain(news);
      expectTakenBack("b", ["a", "b"], work);
    }
    end("b", 18);
    expect(conversationOf("b")).toMatchObject({ name: "billing", isOpen: false });
    expect(conversationOf("t")).toMatchObject({ sessionIds: [idOf("t")], isOpen: true });
  });

  test("and cleared there, then edited in the app: the edit's session takes the conversation, and the terminal's goes on in one of its own", () => {
    const work = clearedInTerminal();
    say(chat("chat-1", "a", "b", "c"));
    expect(start("c", 12)).toContain(work.untold);
    expectTakenBack("c", ["a", "b", "c"], work);
    const news = request("billing");
    expect(inTerminal(() => turn("t", 13))).not.toContain(news);
    expect(turn("c", 14)).toContain(news);
    expectTakenBack("c", ["a", "b", "c"], work);
  });

  test("and cleared there, then edited in an app that lists the edit's session late: the old one's end does not end the terminal's", () => {
    const work = clearedInTerminal();
    start("c", 12);
    say(chat("chat-1", "a", "b", "c"));
    end("b", 12.1);
    expect(sessionOf("t").endedAt).toBeNull();
    expect(conversationOf("t").name).toBe("billing");
    expect(turn("c", 13)).toContain(work.untold);
    expectTakenBack("c", ["a", "b", "c"], work);
  });

  test.each([
    ["at the start of each", (id: string, minute: number) => start(id, minute)],
    ["at the first prompt of each, after the late end of the one before", (id: string, minute: number, before: string) => {
      const said = chats;
      say();
      start(id, minute);
      say(...said);
      end(before, minute + 0.1);
      return turn(id, minute + 0.2);
    }],
  ])("and cleared there, then edited twice in the app: the terminal's goes on in one of its own, %s", (_, goOn) => {
    const work = clearedInTerminal();
    say(chat("chat-1", "a", "b", "c"));
    expect(goOn("c", 12, "b")).toContain(work.untold);
    expectTakenBack("c", ["a", "b", "c"], work);
    say(chat("chat-1", "a", "b", "c", "d"));
    goOn("d", 14, "c");
    end("c", 14.5);
    expectTakenBack("d", ["a", "b", "c", "d"], work);
    const news = request("billing");
    expect(inTerminal(() => turn("t", 15))).not.toContain(news);
    expect(turn("d", 16)).toContain(news);
    expectTakenBack("d", ["a", "b", "c", "d"], work);
  });

  test("and cleared there, then edited twice before the app lists either: the late end between them ends nothing", () => {
    const work = clearedInTerminal();
    start("c", 12);
    end("b", 12.1);
    start("d", 13);
    say(chat("chat-1", "a", "b", "c", "d"));
    end("c", 13.1);
    expect(sessionOf("t").endedAt).toBeNull();
    expect(conversationOf("t")).toMatchObject({ name: "billing", sessionIds: ["a", "b", "t"].map(idOf) });
    expect(turn("d", 14)).toContain(work.untold);
    expectTakenBack("d", ["a", "b", "c", "d"], work);
  });

  test("and cleared there, then cleared twice in the app, which lists each new session late: the terminal's goes on in one of its own", () => {
    const work = clearedInTerminal();
    named = "chat-1";
    start("c", 12);
    end("c", 13);
    start("d", 14);
    turn("d", 14.1);
    expect(sessionOf("t").endedAt).toBeNull();
    say(chat("chat-1", "a", "b", "c", "d"));
    end("c", 14.2);
    expect(sessionOf("t").endedAt).toBeNull();
    expect(turn("d", 15)).toContain(work.untold);
    expectTakenBack("d", ["a", "b", "c", "d"], work);
  });

  /** The chat's "b", resumed in a terminal while the app was closed, then ended on record by the start of an edit's "c". */
  function endedByEdit(): string {
    const chatsClaim = editedChat();
    end("b", 8);
    inTerminal(() => start("b", 10));
    say(chat("chat-1", "a", "b", "c"));
    start("c", 12);
    expect(sessionOf("b").endedAt).toBe(at(12));
    return chatsClaim;
  }

  test("and ended on record by an edit in the app: its next prompt opens it in a conversation of its own, and the chat keeps the rest", () => {
    const chatsClaim = endedByEdit();
    const news = request("billing");
    for (const minute of [13, 15]) {
      expect(turn("b", minute)).not.toContain(news);
      expect(conversationOf("b")).toMatchObject({ hostConversationId: null, hostName: "Billing", areas: [], sessionIds: [idOf("b")], isOpen: true });
      expect(turn("c", minute + 1).includes(news)).toBe(minute === 13);
      expect(conversationOf("c")).toMatchObject({ hostConversationId: "chat-1", name: "billing", areas: ["area/billing"], sessionId: idOf("c"), sessionIds: [idOf("a"), idOf("c")], isOpen: true });
      expect(holder(chatsClaim)).toBe(idOf("c"));
    }
    expect(listSessions(store, idOf("other"), {}).map(({ address }) => address)).toContain("billing-2");
    say(chat("chat-1", "a", "c", "b"));
    turn("b", 17);
    expect(conversationOf("b")).toMatchObject({ hostConversationId: "chat-1", name: "billing", sessionId: idOf("b"), sessionIds: [idOf("a"), idOf("b"), idOf("c")] });
  });

  test("and ended on record by an edit whose session has ended too: its next prompt goes on in the conversation, until the chat does", () => {
    const chatsClaim = endedByEdit();
    end("c", 13);
    const news = request("billing");
    expect(turn("b", 14)).toContain(news);
    expect(conversationOf("b")).toMatchObject({ hostConversationId: "chat-1", name: "billing", sessionId: idOf("b"), sessionIds: ["a", "b", "c"].map(idOf), isOpen: true });
    start("c", 15);
    expect(conversationOf("c")).toMatchObject({ name: "billing", areas: ["area/billing"], sessionId: idOf("c"), sessionIds: [idOf("a"), idOf("c")] });
    expect(sessionOf("b").endedAt).toBeNull();
    expect(conversationOf("b")).toMatchObject({ hostConversationId: null, sessionIds: [idOf("b")], isOpen: true });
    expect(holder(chatsClaim)).toBe(idOf("c"));
  });

  test("and ended on record by the app's return to an earlier session, which then ends: its next prompt opens it, though it is the newest", () => {
    editedChat();
    end("b", 8);
    say(chat("chat-1", "a", "b"));
    inTerminal(() => start("c", 9));
    say(chat("chat-1", "a", "b", "c"));
    turn("c", 10);
    say(chat("chat-1", "b", "c", "a"));
    start("a", 11);
    end("a", 12);
    expect(sessionOf("c").endedAt).toBe(at(11));
    expect(conversationOf("c").sessionId).toBe(idOf("c"));
    inTerminal(() => turn("c", 13));
    expect(sessionOf("c").endedAt).toBeNull();
    start("a", 14);
    expect(conversationOf("a")).toMatchObject({ name: "billing", sessionId: idOf("a") });
    expect(conversationOf("c")).toMatchObject({ hostConversationId: null, sessionIds: [idOf("c")], isOpen: true });
  });

  test("and ended on record by an edit: its next prompt opens it also when its host fails", () => {
    endedByEdit();
    failure = new Error("the host's folder cannot be read");
    turn("b", 13);
    expect(sessionOf("b").endedAt).toBeNull();
    expect(conversationOf("b").sessionIds).toEqual([idOf("b")]);
  });

  test("joins the chat again once the host names it as current, with what it got since", () => {
    const chatsClaim = editedChat();
    inTerminal(() => start("a", 10));
    store.sessions.setName(HUMAN, idOf("a"), "terminal", "user");
    const ownClaim = claimed("a", "terminal");
    say(chat("chat-1", "b", "a"));
    turn("a", 12);
    expect(conversationOf("a")).toMatchObject({ hostConversationId: "chat-1", name: "billing", areas: ["area/billing"], sessionId: idOf("a"), sessionIds: [idOf("a"), idOf("b")] });
    expect([sessionOf("a").endedAt, sessionOf("b").endedAt]).toEqual([null, at(12)]);
    expect([holder(chatsClaim), holder(ownClaim)]).toEqual([idOf("a"), idOf("a")]);
    say(chat("chat-1", "a", "b"));
    start("b", 15);
    expect(conversationOf("b")).toMatchObject({ name: "billing", sessionId: idOf("b"), sessionIds: [idOf("a"), idOf("b")] });
  });

  test("before the edit that starts the chat's next session: joins as any earlier one, and ends no earlier than it was resumed", () => {
    say(chat("chat-1", "a"));
    start("a", 0);
    end("a", 1);
    inTerminal(() => start("a", 3));
    say(chat("chat-1", "a", "b"));
    start("b", 5);
    expect(conversationOf("b").sessionIds).toEqual([idOf("a"), idOf("b")]);
    expect(sessionOf("a").endedAt).toBe(at(5));
  });

  test("before the past sessions are grouped: stays apart then and after a later edit, with the address it had", () => {
    open("a", 0);
    store.sessions.setName(HUMAN, idOf("a"), "terminal", "user");
    store.endSession(HOST, "a");
    open("b", 5);
    say(chat("chat-1", "a", "b"));
    clock(10);
    open("a", 10);
    groupPastSessions(store);
    expect(conversationOf("b")).toMatchObject({ hostConversationId: "chat-1", sessionIds: [idOf("b")] });
    say(chat("chat-1", "a", "b", "c"));
    start("c", 15);
    expect(conversationOf("a")).toMatchObject({ name: "terminal", sessionIds: [idOf("a")], isOpen: true });
    expect(conversationOf("c").sessionIds).toEqual([idOf("b"), idOf("c")]);
  });
});

describe("a session that starts beside an open one of its conversation, which has no host's id yet", () => {
  /** A chat from before the upgrade: "a", resumed in a terminal and cleared there into "t", which is open and which the host does not list. */
  function clearedBeforeUpgrade(): { claim: string; untold: string } {
    open("other", 0);
    open("a", 1);
    store.sessions.setName(HUMAN, idOf("a"), "billing", "user");
    store.setSessionAreas(HUMAN, idOf("a"), ["area/billing"]);
    store.endSession(HOST, "a", null, true);
    open("t", 2);
    store.conversations.join(HUMAN, idOf("t"), conversationOf("a").id);
    const { id: claim } = acts(idOf("other")).request("Fix the check", "billing");
    acts(idOf("t")).claim({ message: claim });
    return { claim, untold: ask() };
  }
  const ask = (): string => acts(idOf("other")).request("Run the tests", "billing").id;

  function expectHeldBy(current: string, claims: string[], other: string): void {
    expect(conversationOf(current)).toMatchObject({ name: "billing", areas: ["area/billing"], sessionId: idOf(current), isOpen: true });
    expect(claims.map((id) => store.conversations.isSamePlanner(store.messages.get(id)!.heldBy, idOf(current)))).toEqual(claims.map(() => true));
    expect(conversationOf(other)).toMatchObject({ hostConversationId: null, name: null, areas: [], sessionIds: [idOf(other)], isOpen: true });
    expect([sessionOf(current).endedAt, sessionOf(other).endedAt]).toEqual([null, null]);
  }

  test.each([
    ["the first after the upgrade", false],
    ["one after another planner's", true],
  ])("and that its host names as current, keeps the address, labels, claims and untold news at its start, %s, and at a second one", (_, isAnotherFirst) => {
    const { claim, untold } = clearedBeforeUpgrade();
    say(chat("chat-1", "a"));
    if (isAnotherFirst) start("other", 5);
    expect(start("a", 6)).toContain(untold);
    expectHeldBy("a", [claim], "t");
    expect(conversationOf("a")).toMatchObject({ hostConversationId: "chat-1", sessionIds: [idOf("a")] });
    acts(idOf("a")).claim({ message: untold });
    const later = ask();
    expect(turn("t", 7)).not.toContain(later);
    expect(start("a", 8)).toContain(later);
    expectHeldBy("a", [claim, untold], "t");
  });

  test.each([
    ["that its host lists but does not name as current", () => say(chat("chat-1", "a", "b"))],
    ["of which its host says nothing", () => say()],
    ["whose host fails", () => void (failure = new Error("the host's folder cannot be read"))],
  ])("and %s, goes on in a conversation of its own", (_, answers) => {
    const { claim, untold } = clearedBeforeUpgrade();
    answers();
    expect(start("a", 6)).not.toContain(untold);
    expectHeldBy("t", [claim], "a");
    expect(turn("t", 7)).toContain(untold);
  });

  test("and that its host names as current, is open again on a host set up as the reviewer since", () => {
    const { claim } = clearedBeforeUpgrade();
    writeSetting(store, HUMAN, "host_roles", { [HOST]: "reviewer" });
    say(chat("chat-1", "a"));
    start("a", 6);
    expectHeldBy("a", [claim], "t");
  });
});

describe("a prompt whose hook runs after its session's end", () => {
  test("opens the session again, with its conversation, and nothing ends it until its next end", () => {
    say(chat("chat-1", "a"));
    start("a", 0);
    store.sessions.setName(HUMAN, idOf("a"), "billing", "user");
    end("a", 1);
    turn("a", 1.1);
    expect(conversationOf("a")).toMatchObject({ hostConversationId: "chat-1", name: "billing", sessionIds: [idOf("a")], isOpen: true });
    start("other", 5);
    expect(sessionOf("a").endedAt).toBeNull();
    end("a", 6);
    expect(sessionOf("a").endedAt).toBe(at(6));
  });
});

describe("a session whose environment names a conversation that does not list it yet", () => {
  /** A chat on record with an address, a label, a claim and an untold request, whose session ended with no word of a clear. */
  function closedChat(): { request: string; held: string } {
    say(chat("chat-1", "a"));
    start("a", 0);
    store.sessions.setName(HUMAN, idOf("a"), "billing", "user");
    store.setSessionAreas(HUMAN, idOf("a"), ["area/billing"]);
    start("other", 1);
    const { id: held } = acts(idOf("other")).request("Fix the check", "billing");
    acts(idOf("a")).claim({ message: held });
    const { id: request } = acts(idOf("other")).request("Run the tests", "billing");
    end("a", 4);
    return { request, held };
  }

  function expectGoesOn(current: string, sessions: string[], held: string): void {
    expect(conversationOf(current)).toMatchObject({ hostConversationId: "chat-1", name: "billing", areas: ["area/billing"], sessionId: idOf(current), sessionIds: sessions.map(idOf), isOpen: true });
    expect(sessionOf(current).endedAt).toBeNull();
    expect(store.messages.get(held)!.heldBy).toBe(idOf(current));
  }

  function expectAlone(hostSessionId: string): void {
    expect(conversationOf(hostSessionId)).toMatchObject({ hostConversationId: null, name: null, areas: [], sessionIds: [idOf(hostSessionId)] });
  }

  test("goes on in it from its start, and its host's list changes nothing before and after it lists the session", () => {
    const { request, held } = closedChat();
    named = "chat-1";
    expect(start("b", 5)).toContain(request);
    expectGoesOn("b", ["a", "b"], held);
    expect(turn("b", 5.1)).not.toContain(request);
    expectGoesOn("b", ["a", "b"], held);
    say(chat("chat-1", "a", "b"));
    turn("b", 6);
    turn("b", 7);
    expectGoesOn("b", ["a", "b"], held);
    expect(sessionOf("a").endedAt).toBe(at(4));
  });

  test("is neither ended nor moved by the late end or a late subagent's event of the session the host still names as current", () => {
    const { held } = closedChat();
    named = "chat-1";
    start("b", 5);
    const newest = store.newestEventId();
    end("a", 6);
    joinSubagentConversation(store, idOf("a"), chat("chat-1", "a"));
    expect(store.newestEventId()).toBe(newest);
    expectGoesOn("b", ["a", "b"], held);
  });

  test("goes on in a conversation of its own once the session the host names as current takes a prompt, and joins again once it is named itself", () => {
    const { held } = closedChat();
    named = "chat-1";
    start("b", 5);
    turn("a", 7);
    expectGoesOn("a", ["a"], held);
    expectAlone("b");
    expect(sessionOf("b").endedAt).toBeNull();
    say(chat("chat-1", "a", "b"));
    turn("b", 10);
    expectGoesOn("b", ["a", "b"], held);
  });

  test("goes on through two clears in a row, whether the host lists the first new session by then or not", () => {
    const { held } = closedChat();
    named = "chat-1";
    start("b", 5);
    end("b", 6);
    start("c", 7);
    expectGoesOn("c", ["a", "b", "c"], held);
    say(chat("chat-1", "a", "b"));
    end("b", 7.5);
    turn("c", 8);
    expectGoesOn("c", ["a", "b", "c"], held);
    end("c", 9);
    start("d", 10);
    say(chat("chat-1", "a", "b", "c", "d"));
    turn("d", 11);
    expectGoesOn("d", ["a", "b", "c", "d"], held);
  });

  test("is asked again at its prompts when the start could not say", () => {
    const { request, held } = closedChat();
    named = "chat-1";
    failure = new Error("the host's folder cannot be read");
    start("b", 5);
    expectAlone("b");
    failure = null;
    expect(turn("b", 6)).toContain(request);
    expectGoesOn("b", ["a", "b"], held);
  });

  test("that started while a session of it was open never joins, also not once that one ended", () => {
    say(chat("chat-1", "a"));
    start("a", 0);
    store.sessions.setName(HUMAN, idOf("a"), "billing", "user");
    named = "chat-1";
    start("inside", 1);
    turn("inside", 2);
    expectAlone("inside");
    end("a", 3);
    turn("inside", 4);
    end("inside", 5);
    expectAlone("inside");
    start("b", 6);
    expect(conversationOf("b")).toMatchObject({ name: "billing", sessionIds: [idOf("a"), idOf("b")] });
  });

  test.each([
    ["with none named", null],
    ["a fork, whose own is not on record", "chat-2"],
  ])("%s, stays in a conversation of its own", (_, id) => {
    closedChat();
    named = id;
    start("b", 5);
    turn("b", 6);
    expectAlone("b");
    expect(conversationOf("a")).toMatchObject({ name: "billing", sessionIds: [idOf("a")], isOpen: false });
  });

  test("on its own since its user resumed it, stays apart", () => {
    closedChat();
    say(chat("chat-1", "a", "b"));
    start("b", 5);
    say();
    start("a", 6);
    end("a", 7);
    end("b", 8);
    named = "chat-1";
    start("a", 9);
    turn("a", 10);
    expectAlone("a");
    expect(conversationOf("b")).toMatchObject({ name: "billing", sessionIds: [idOf("b")], isOpen: false });
  });

  test("that shares a conversation already, or has one with its host's id, stays there", () => {
    closedChat();
    say(chat("chat-1", "a"), chat("chat-2", "fork"));
    start("fork", 5);
    start("x", 6);
    end("x", 7, true);
    start("y", 7, true);
    named = "chat-1";
    turn("fork", 8);
    turn("y", 8);
    expect(conversationOf("fork")).toMatchObject({ hostConversationId: "chat-2", sessionIds: [idOf("fork")] });
    expect(conversationOf("y").sessionIds).toEqual([idOf("x"), idOf("y")]);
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

  test("is, on a host that has one session in each, ends it after each turn and says when it is in use again, one whose prompt writes nothing more", () => {
    start("a", 0);
    turn("a", 1);
    handleEvent({ type: "session-usage", ...base("a"), cost: null, idle: true });
    expect(sessionOf("a").endedAt).toBe(at(1));
    handleEvent({ type: "session-in-use", ...base("a") });
    const newest = store.newestEventId();
    turn("a", 2);
    expect(store.newestEventId()).toBe(newest);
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

  test.each([["with its host's id", true], ["with no host's id yet", false]])("stay as they are where their conversation, %s, holds an open one the host does not list", (_, hasHostId) => {
    open("a", 0);
    if (hasHostId) store.conversations.joinListed(HUMAN, HOST, chat("chat-1", "a"), { isCurrentInUse: false });
    store.endSession(HOST, "a", null, true);
    open("t", 1);
    store.conversations.join(HUMAN, idOf("t"), conversationOf("a").id);
    open("b", 5);
    const before = ["a", "t", "b"].map((id) => [conversationOf(id), sessionOf(id)]);
    say(chat("chat-1", "a", "b"));
    groupPastSessions(store);
    expect(["a", "t", "b"].map((id) => [conversationOf(id), sessionOf(id)])).toEqual(before);
    expect(store.conversations.arePastGrouped()).toBe(true);
    turn("b", 6);
    expect(conversationOf("b")).toMatchObject({ hostConversationId: "chat-1", sessionIds: [idOf("a"), idOf("b")] });
    expect(conversationOf("t")).toMatchObject({ sessionIds: [idOf("t")], isOpen: true });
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

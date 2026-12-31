// The conversations above the planner sessions, as the record keeps them: when one is made, what a join does to both sides, which session
// is the current one, and what a claim, a resume and a rebuild leave.
import { afterEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { messageSteps, readersOf } from "../../../../src/engine/session/message-reads.ts";
import { expectRebuildEqual, HUMAN, openTestStore, peek, PLANNER, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});
afterEach(() => void setSystemTime());

const HOST = "host-a";
const actor = (role: "planner" | "worker", session?: string): Actor => ({ kind: "agent", role, host: HOST, ...(session === undefined ? {} : { session }) });
const START = Date.parse("2026-12-01T00:00:00.000Z");
const at = (minute: number): string => new Date(START + minute * 60_000).toISOString();

/** An open record whose clock stands at the minute given with each act. */
function setUp() {
  const s = (store = openTestStore());
  const open = (hostSessionId: string, minute: number, starting = false): string => {
    setSystemTime(new Date(at(minute)));
    return s.openSession({ host: HOST, hostSessionId, role: "planner", starting });
  };
  const end = (hostSessionId: string, minute: number): void => {
    setSystemTime(new Date(at(minute)));
    s.endSession(HOST, hostSessionId);
  };
  const conversation = (id: string): string => s.conversations.ofSession(id)!.id;
  const join = (id: string, other: string): void => s.conversations.join(PLANNER, id, conversation(other));
  const outside = (): string => {
    s.createIssue(HUMAN, { title: "Outside" });
    return s.newestEventId()!;
  };
  return { s, open, end, conversation, join, outside };
}

describe("a conversation is made", () => {
  test("with each planner's session, open while the session is, and with none for a worker's, a reviewer's or one in a task's worktree", () => {
    const { s, open, end } = setUp();
    const a = open("a", 0);
    expect(open("a", 1)).toBe(a);
    const held = s.conversations.ofSession(a)!;
    expect(held).toEqual({ id: held.id, host: HOST, hostConversationId: null, name: null, nameSource: null, hostName: null, areas: [], sessionId: a, sessionIds: [a], isOpen: true, createdBy: { kind: "tmb", source: "lifecycle" }, createdAt: at(0), updatedAt: at(0) });
    expect(s.conversations.get(held.id)).toEqual(held);
    expect(s.getSession(a)!.conversationId).toBe(held.id);
    expect(s.conversations.ofSession(open("b", 1))!.id).not.toBe(held.id);
    end("a", 2);
    expect(s.conversations.get(held.id)!.isOpen).toBe(false);

    const task = s.appendTask(PLANNER, { issueId: s.createIssue(HUMAN, { title: "Work" }), title: "Work" });
    const others = [
      s.openSession({ host: HOST, hostSessionId: "w", role: "worker" }),
      s.openSession({ host: HOST, hostSessionId: "r", role: "reviewer" }),
      s.openSession({ host: HOST, hostSessionId: "t", role: "planner", startedInTask: task }),
    ];
    for (const id of others) {
      expect(s.conversations.ofSession(id)).toBeNull();
      expect(s.sessions.newestOf(id)).toBe(id);
      expect(() => s.setSessionAreas(HUMAN, id, ["area/a"])).toThrow("has no conversation");
    }
    expect([s.conversations.get("none"), s.conversations.ofSession("none"), s.conversations.ofRun("none")]).toEqual([null, null, null]);
  });

  test("a session that claims a run leaves it, and one with no session left is read nowhere, though its address stays taken", () => {
    const { s, open, conversation, join } = setUp();
    const [a, b] = [open("a", 0), open("b", 1)];
    const left = conversation(a);
    s.sessions.setName(HUMAN, a, "billing", "user");
    s.setSessionRole(PLANNER, a, "worker");
    expect(s.getSession(a)).toMatchObject({ role: "worker", conversationId: null, name: null });
    expect(s.conversations.get(left)).toBeNull();
    expect(s.sessions.currentPlannerSessions().map(({ id }) => id)).toEqual([b]);
    expect(() => s.sessions.setName(HUMAN, b, "Billing", "user")).toThrow('has the name "billing" already');
    expect(() => s.conversations.join(PLANNER, b, left)).toThrow(`no conversation ${left}`);

    const c = open("c", 2);
    join(c, b);
    s.setSessionRole(PLANNER, c, "worker");
    expect(s.conversations.ofSession(b)!.sessionIds).toEqual([b]);
    expectRebuildEqual(s);
  });
});

describe("a join", () => {
  test("keeps the conversation's address, shown name, labels and untold news, ends its open sessions at the joiner's start, and twice changes nothing", () => {
    const { s, open, conversation, join, outside } = setUp();
    const [a, b] = [open("a", 0), open("b", 5)];
    const [kept, left] = [conversation(a), conversation(b)];
    s.sessions.setName(HUMAN, a, "billing", "user");
    s.sessions.setHostName(PLANNER, a, "Billing");
    s.setSessionAreas(HUMAN, a, ["area/billing"]);
    s.sessions.setName(PLANNER, b, "host-a", "tmb");
    s.sessions.setHostName(PLANNER, b, "Edited");
    s.setSessionAreas(HUMAN, b, ["area/other"]);
    const { id: request } = s.messages.create(PLANNER, { kind: "request", fromSession: a, body: "Review it" });
    s.messages.claim(PLANNER, request, a);
    const [untold, told] = [outside(), outside()];
    s.deliveries.add(untold, [{ sessionId: a, rule: "worked" }]);
    s.deliveries.add(told, [a, b].map((sessionId) => ({ sessionId, rule: "all" as const })));
    s.deliveries.markTold(a, [told]);

    setSystemTime(new Date(at(9)));
    join(b, a);
    expect(s.conversations.get(kept)).toMatchObject({ name: "billing", nameSource: "user", hostName: "Billing", areas: ["area/billing"], sessionId: b, sessionIds: [a, b], isOpen: true });
    expect(s.conversations.get(left)).toBeNull();
    expect([s.getSession(a)!.endedAt, s.getSession(b)!.endedAt]).toEqual([at(5), null]);
    expect(s.messages.get(request)).toMatchObject({ fromSession: b, heldBy: b, fromConversationId: kept, heldByConversationId: kept, toConversationId: null });
    expect(s.deliveries.untold(b).map(({ eventId }) => eventId)).toEqual([untold]);
    s.deliveries.add(told, [{ sessionId: b, rule: "all" }]);
    expect(s.deliveries.untold(b)).toHaveLength(1);

    const newest = s.newestEventId();
    join(b, a);
    expect(s.newestEventId()).toBe(newest);
    expectRebuildEqual(s);
    const c = open("c", 10);
    s.sessions.setName(PLANNER, c, "host-a", "tmb");
    expect(s.getSession(c)!.name).toBe("host-a");
  });

  test("gives a conversation what it has none of from the joiner's own, whose address is free only once its last session left", () => {
    const { s, open, conversation, join } = setUp();
    const [a, b, c] = [open("a", 0), open("b", 1), open("c", 2)];
    join(c, b);
    s.sessions.setName(HUMAN, b, "billing", "user");
    s.sessions.setHostName(PLANNER, b, "Billing");
    s.setSessionAreas(HUMAN, b, ["area/billing"]);
    const left = conversation(b);
    join(b, a);
    expect(s.conversations.ofSession(a)).toMatchObject({ name: null, hostName: null, areas: [] });
    expect(s.conversations.get(left)).toMatchObject({ name: "billing", sessionIds: [c] });
    join(c, a);
    expect(s.conversations.ofSession(a)).toMatchObject({ name: "billing", nameSource: "user", hostName: "Billing", areas: ["area/billing"], sessionIds: [a, b, c] });
    expectRebuildEqual(s);
  });

  test("ends no session before its own start, and none that is in use after a joiner that ended", () => {
    const { s, open, end, join } = setUp();
    const [early, late] = [open("early", 0), open("late", 5)];
    join(early, late);
    expect([s.getSession(late)!.endedAt, s.getSession(early)!.endedAt]).toEqual([at(5), null]);
    const past = open("past", 6);
    end("past", 7);
    const live = open("live", 8);
    join(past, live);
    expect(s.getSession(live)!.endedAt).toBeNull();
    expect(s.sessions.newestOf(past)).toBe(live);
  });

  test("ends no session before it was last resumed", () => {
    const { s, open, end, join } = setUp();
    const [a, b] = [open("a", 0), open("b", 5)];
    end("a", 6);
    open("a", 9, true);
    join(b, a);
    expect(s.getSession(a)!.endedAt).toBe(at(9));
  });

  test("is refused for a session that is no planner's and between two hosts, and writes nothing then", () => {
    const { s, open, conversation } = setUp();
    const a = open("a", 0);
    const worker = s.openSession({ host: HOST, hostSessionId: "w", role: "worker" });
    const elsewhere = s.openSession({ host: "host-b", hostSessionId: "a", role: "planner" });
    const newest = s.newestEventId();
    expect(() => s.conversations.join(PLANNER, worker, conversation(a))).toThrow("is no planner's");
    expect(() => s.conversations.join(PLANNER, elsewhere, conversation(a))).toThrow("cannot join");
    expect(s.newestEventId()).toBe(newest);
  });
});

describe("the current session", () => {
  test("is the open one, else the newest started, whichever session of the conversation asks", () => {
    const { s, open, end, join } = setUp();
    const [a, b] = [open("a", 0), open("b", 1)];
    join(b, a);
    const current = () => [a, b].map((id) => s.sessions.newestOf(id));
    expect(current()).toEqual([b, b]);
    end("b", 2);
    expect(current()).toEqual([b, b]);
    open("a", 3, true);
    expect(current()).toEqual([a, a]);
    expect(s.sessions.currentPlannerSessions().map(({ id }) => id)).toEqual([a]);
  });

  test("an older session resumed with none other open goes on in the conversation, with its address, areas and untold news", () => {
    const { s, open, end, conversation, join, outside } = setUp();
    const [a, b] = [open("a", 0), open("b", 1)];
    join(b, a);
    s.sessions.setName(HUMAN, b, "billing", "user");
    s.setSessionAreas(HUMAN, b, ["area/billing"]);
    const change = outside();
    s.deliveries.add(change, [{ sessionId: b, rule: "worked" }]);
    end("b", 2);
    open("a", 3, true);
    expect(conversation(a)).toBe(conversation(b));
    expect(s.getSession(a)).toMatchObject({ endedAt: null, name: "billing", areas: ["area/billing"] });
    expect(s.deliveries.untold(a).map(({ eventId }) => eventId)).toEqual([change]);
    expectRebuildEqual(s);
  });

  test("one resumed while another is open has a conversation of its own, by its start alone, and leaves the address and the news", () => {
    const { s, open, conversation, join, outside } = setUp();
    const [a, b] = [open("a", 0), open("b", 1)];
    join(b, a);
    s.sessions.setName(HUMAN, b, "billing", "user");
    s.sessions.setHostName(PLANNER, b, "Billing");
    s.deliveries.add(outside(), [{ sessionId: b, rule: "worked" }]);
    const newest = s.newestEventId();
    open("a", 2);
    expect(s.newestEventId()).toBe(newest);
    open("a", 3, true);
    expect(conversation(a)).not.toBe(conversation(b));
    expect(s.getSession(a)).toMatchObject({ endedAt: null, name: null, hostName: "Billing", areas: [] });
    expect(s.conversations.ofSession(b)).toMatchObject({ name: "billing", sessionIds: [b], isOpen: true });
    expect([a, b].map((id) => s.deliveries.untold(id).length)).toEqual([0, 1]);
    expectRebuildEqual(s);
  });
});

describe("a conversation as its host lists it", () => {
  const says = (current: string, hostSessionIds: string[]) => ({ id: "chat-1", hostSessionIds, currentHostSessionId: current });
  const listed = (s: Store, current: string, ...hostSessionIds: string[]): boolean => s.conversations.joinListed(PLANNER, HOST, says(current, hostSessionIds), { isCurrentInUse: false });
  const inUse = (s: Store, current: string, ...hostSessionIds: string[]): boolean => s.conversations.joinListed(PLANNER, HOST, says(current, hostSessionIds), { isCurrentInUse: true });

  test("splits off a session resumed on its own, whichever way, keeps it out by the list alone, and a rebuild gives the same rows", () => {
    const { s, open, end, conversation } = setUp();
    const [a, b] = [open("a", 0, true), open("b", 5, true)];
    expect(listed(s, "b", "a", "b")).toBe(true);
    const chat = conversation(b);
    s.sessions.setName(HUMAN, b, "billing", "user");
    end("b", 6);
    open("a", 10, true);
    expect(conversation(a)).toBe(chat);
    const { id: request } = s.messages.create(PLANNER, { kind: "request", fromSession: a, body: "Review it" });
    s.messages.claim(PLANNER, request, a);
    expect(listed(s, "b", "a", "b")).toBe(true);
    expect([conversation(a) === chat, conversation(b) === chat, s.getSession(a)!.endedAt]).toEqual([false, true, null]);
    expect(s.messages.get(request)!.heldBy).toBe(b);
    expectRebuildEqual(s);

    const newest = s.newestEventId();
    expect(listed(s, "b", "a", "b")).toBe(false);
    expect(s.newestEventId()).toBe(newest);
    expect(listed(s, "unknown", "a")).toBe(false);
    expect(listed(s, "a", "b", "a")).toBe(true);
    expect([conversation(a), conversation(b)]).toEqual([chat, chat]);
    open("b", 20, true);
    expect(conversation(b)).not.toBe(chat);
    expectRebuildEqual(s);
  });

  test.each([
    ["the old session", "b", ["a", "b"]],
    ["a new one after an edit", "c", ["a", "b", "c"]],
  ])("splits off an open session it does not list only once %s is in use, which takes what that one held, and a rebuild gives the same rows", (_, current, hostSessionIds) => {
    const { s, open, end, conversation, join } = setUp();
    const [a, b] = [open("a", 0, true), open("b", 5, true)];
    listed(s, "b", "a", "b");
    s.sessions.setName(HUMAN, b, "billing", "user");
    const chat = conversation(b);
    end("b", 6);
    const t = open("t", 10, true);
    join(t, b);
    const { id: request } = s.messages.create(PLANNER, { kind: "request", fromSession: a, body: "Review it" });
    s.messages.claim(PLANNER, request, t);
    const asking = open(current, 12, true);

    const newest = s.newestEventId();
    expect(listed(s, current, ...hostSessionIds)).toBe(false);
    expect(s.newestEventId()).toBe(newest);
    expect(inUse(s, current, ...hostSessionIds)).toBe(true);
    expect(s.conversations.get(chat)).toMatchObject({ name: "billing", sessionId: asking, sessionIds: [...new Set([a, b, asking])] });
    expect(conversation(t)).not.toBe(chat);
    expect(s.getSession(t)!.endedAt).toBeNull();
    expect(peek((db) => db.query("SELECT apart FROM sessions WHERE id IN (?, ?) ORDER BY apart").all(asking, t))).toEqual([{ apart: 0 }, { apart: 1 }]);
    expect(s.messages.get(request)!.heldBy).toBe(asking);
    expectRebuildEqual(s);
    expect(inUse(s, current, ...hostSessionIds)).toBe(false);
  });

  test("splits off an open session it does not list also when that one started before the listed ones, and a rebuild gives the same rows", () => {
    const { s, open, end, conversation, join } = setUp();
    const [t, a] = [open("t", 0, true), open("a", 5, true)];
    listed(s, "a", "a");
    end("a", 6);
    join(t, a);
    const b = open("b", 10, true);
    const newest = s.newestEventId();
    expect(listed(s, "b", "a", "b")).toBe(false);
    expect(s.newestEventId()).toBe(newest);
    expect(inUse(s, "b", "a", "b")).toBe(true);
    expect(s.getSession(t)!.endedAt).toBeNull();
    expect(s.conversations.get(conversation(b))!.sessionIds).toEqual([a, b]);
    expectRebuildEqual(s);
  });

  test("ends a session at the start of the one after it, but not before it was last resumed", () => {
    const { s, open, end } = setUp();
    const [a, b, c] = [open("a", 0, true), open("b", 5, true), open("c", 6, true)];
    listed(s, "b", "a", "b");
    end("b", 6);
    open("a", 9, true);
    listed(s, "a", "b", "a");
    open("c2", 12, true);
    listed(s, "c2", "b", "a", "c2");
    expect([a, b, c].map((id) => s.getSession(id)!.endedAt)).toEqual([at(9), at(6), null]);
  });
});

test("a run's conversation is that of its planner's session, itself or its parent, and null under neither", () => {
  const { s, open, conversation } = setUp();
  const a = open("a", 0);
  const child = s.openSession({ host: "host-b", hostSessionId: "w", role: "worker", parentId: a });
  const alone = s.openSession({ host: "host-b", hostSessionId: "x", role: "worker" });
  const runIn = (session?: string): string => s.appendRun(actor("worker", session), { role: "worker" });
  const own = s.appendRun(actor("planner", a), { role: "worker" });
  expect([own, runIn(child), runIn(alone), runIn()].map((id) => s.conversations.ofRun(id)?.id ?? null)).toEqual([conversation(a), conversation(a), null, null]);
});

test("each session that a message's readers and steps name comes with its conversation's id", () => {
  const { s, open, conversation } = setUp();
  const [a, b] = [open("a", 0), open("b", 1)];
  const { id } = s.messages.create(actor("planner", a), { kind: "request", fromSession: a, toSession: b, body: "Review it" });
  s.deliveries.add(s.newestEventId()!, [{ sessionId: b, messageId: id }]);
  s.messages.claim(actor("planner", b), id, b);
  expect([...readersOf(s, id).conversationIds]).toEqual([[b, conversation(b)]]);
  expect(messageSteps(s, id).map(({ byConversationId, toConversationId, heldByConversationId }) => [byConversationId, toConversationId, heldByConversationId])).toEqual([
    [conversation(a), conversation(b), undefined],
    [conversation(b), undefined, conversation(b)],
  ]);
  const notice = s.messages.create(HUMAN, { kind: "notice", fromSession: null, body: "Hold" });
  expect(messageSteps(s, notice.id)).toMatchObject([{ by: null, byConversationId: null }]);
});

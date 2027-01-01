// A change reaches a session that can act on it (trustmybot/tmb#1146): the session a clear started carries on the one it ended, a change
// left untold by every session picked for it is offered to the others, and a host that raises no turn is no dead end.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { handleEvent, hearingOf, projectDbPath, registerNewsAtStartOnly } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { changeClaims, listSessions, openWakeFile, routeOutsideChanges, takeClaimNews, takeOutsideChanges } from "../../../../src/engine/session/index.ts";
import { CLEAR_WITHIN_MS } from "../../../../src/engine/session/addresses.ts";
import { OFFER_ON_AFTER_MS } from "../../../../src/engine/session/routing.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
/** A host that tells its session nothing at a turn. */
const QUIET_HOST = "host-quiet";
registerNewsAtStartOnly(QUIET_HOST);

let project: string;
let store: Store;
/** The host's ids that a running tool server's lease names. */
let connected: string[];
let a: string;
let b: string;
let c: string;

const hostOf = (hostSessionId: string): string => (hostSessionId.startsWith("quiet") ? QUIET_HOST : "host-a");
const open = (hostSessionId: string): string => store.openSession({ host: hostOf(hostSessionId), hostSessionId, role: "planner" });
const by = (id: string): Actor => ({ kind: "agent", role: "planner", host: store.getSession(id)!.host, session: id });
const signs = { connections: () => ({ sessions: connected.map((hostSessionId) => ({ host: hostOf(hostSessionId), hostSessionId })), unnamed: false, namingHosts: ["host-a", QUIET_HOST] }) };
const claimsOf = (id: string) => changeClaims(store, by(id), signs);
const conversationOf = (id: string): string => store.getSession(id)!.conversationId!;
/** How many sessions the conversation of `id` has. */
const sizeOf = (id: string): number => store.conversations.ofSession(id)!.sessionIds.length;
const lines = (text: string): string[] => text.split("\n").filter((line) => line.startsWith("- "));
const ask = (id: string): string[] => {
  routeOutsideChanges(store, id, signs);
  return lines(takeOutsideChanges(store, id));
};
const end = (hostSessionId: string, cleared = true): void => void handleEvent({ type: "session-end", projectDir: project, host: "host-a", hostSessionId, cleared });
let toldAtStart = "";
/** The start of a session after a clear; returns its record id. */
const startCleared = (hostSessionId: string): string => {
  toldAtStart = handleEvent({ type: "session-start", projectDir: project, unattended: false, host: "host-a", hostSessionId, cleared: true, texts: { withRole: false } }).context;
  return store.sessionOf("host-a", hostSessionId)!.id;
};
/** The start of a session the user resumes. */
const resume = (hostSessionId: string): void => void handleEvent({ type: "session-start", projectDir: project, unattended: false, host: hostOf(hostSessionId), hostSessionId, texts: { withRole: false } });
const clear = (from: string, to: string): string => {
  end(from);
  return startCleared(to);
};
/** An issue that `id` works on. */
const workOf = (id: string): string => {
  const issueId = store.createIssue(by(id), { title: "Export", labels: [] });
  store.appendTask(by(id), { issueId, title: "Work" });
  return issueId;
};
/** The user's note on an issue; returns its event. */
const note = (issueId: string, body = "Look at this"): string => store.history(store.appendComment(HUMAN, { issueId, kind: "note", body }))[0]!.id;
const rulesOf = (event: string): Record<string, string | null> => Object.fromEntries(store.deliveries.ofEvents([event]).map(({ sessionId, rule }) => [store.getSession(sessionId)!.hostSessionId, rule]));

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-reach-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  [a, b, c] = ["a", "b", "c"].map(open) as [string, string, string];
  connected = ["a", "b", "c"];
  ask(a);
});

afterEach(() => {
  setSystemTime();
  store.close();
  rmSync(project, { recursive: true, force: true });
});

describe("a clear", () => {
  test("once and twice: the live session takes over the address, the names, the labels, the untold news, the claims and the work, while the lease keeps the first id", () => {
    store.sessions.setHostName(HUMAN, b, "Billing");
    store.setSessionAreas(HUMAN, b, ["area/dashboard"]);
    const issueId = workOf(b);
    const [held, passedOn] = [note(issueId, "held"), note(issueId, "passed on")];
    ask(b);
    claimsOf(b).claim(held);
    claimsOf(b).claim(passedOn);
    let waiting = "before the clear";
    note(issueId, waiting);
    routeOutsideChanges(store, a, signs);

    let live = b;
    const conversation = conversationOf(b);
    for (const next of ["b2", "b3"]) {
      const before = live;
      live = clear(store.getSession(before)!.hostSessionId, next);
      expect(toldAtStart).toContain(waiting);
      expect(store.getSession(live)).toMatchObject({ name: "billing", hostName: "Billing", areas: ["area/dashboard"], conversationId: conversation });
      expect(store.conversations.get(conversation)!.sessionIds.slice(-2)).toEqual([before, live]);
      expect(store.history(before).find(({ data }) => typeof data.ended_at === "string")!.data.end_reason).toBe("clear");
      expect(listSessions(store, a, signs).map(({ address }) => address).toSorted()).toEqual(["billing", "host-a", "host-a-2"]);
      expect([held, passedOn].map((change) => store.messages.ofChange(change)!.heldBy)).toEqual([live, live]);
      expect(() => claimsOf(c).claim(held)).toThrow("claimed by billing");
      note(issueId, (waiting = `after ${next}`));
      expect(ask(a)).toEqual([]);
      expect(rulesOf(store.newestEventId()!)).toEqual({ [next]: "doing" });
    }
    expect(ask(live)).toEqual([expect.stringContaining(waiting)]);

    claimsOf(live).giveUp(passedOn, "No time");
    claimsOf(a).claim(passedOn);
    expect(takeClaimNews(store, live)).toContain(`session host-a claimed the change ${passedOn}`);
    expect(claimsOf(live).done(held)).toEqual({ change: held, state: "completed" });
  });

  test("two sessions cleared in the same minute continue nothing, and each one cleared is closed whatever its lease says", () => {
    end("a");
    end("b");
    const [x, y] = [startCleared("a2"), startCleared("b2")];
    expect([x, y].map(sizeOf)).toEqual([1, 1]);
    expect(listSessions(store, null, signs)).toHaveLength(1);
  });

  test("one that ended otherwise, on another host, over a minute ago or continued already is not continued", () => {
    end("a", false);
    expect(sizeOf(startCleared("a2"))).toBe(1);
    store.endSession(QUIET_HOST, (open("quiet"), "quiet"), null, true);
    expect(sizeOf(startCleared("a3"))).toBe(1);
    end("b");
    setSystemTime(new Date(Date.now() + CLEAR_WITHIN_MS + 1_000));
    expect(sizeOf(startCleared("b2"))).toBe(1);
    clear("c", "c2");
    expect(sizeOf(startCleared("c3"))).toBe(1);
  });

  test("one the user resumes while the one that carries it on is open has a conversation of its own", () => {
    const live = clear("b", "b2");
    expect(store.sessions.newestOf(b)).toBe(live);
    resume("b");
    expect(store.sessions.newestOf(b)).toBe(b);
    expect(listSessions(store, null, signs)).toHaveLength(3);
  });

  test("of one that was cleared and resumed once the one that carried it on had ended is carried on by the newest, with the address and the areas", () => {
    store.sessions.setHostName(HUMAN, b, "Billing");
    store.setSessionAreas(HUMAN, b, ["area/dashboard"]);
    listSessions(store, b, signs);
    const b2 = clear("b", "b2");
    end("b2", false);
    resume("b");
    expect(store.getSession(b)).toMatchObject({ conversationId: conversationOf(b2), endedAt: null, name: "billing", areas: ["area/dashboard"] });
    expect([b, b2].map((id) => store.sessions.newestOf(id))).toEqual([b, b]);
    const issueId = workOf(b);
    const held = note(issueId, "held");
    ask(b);
    claimsOf(b).claim(held);

    const b3 = clear("b", "b3");
    expect(store.conversations.ofSession(b3)!.sessionIds).toEqual([b, b2, b3]);
    // The tool server and its lease keep the id "b".
    expect([store.sessions.newestOf(b), store.sessions.newestOf(b2)]).toEqual([b3, b3]);
    expect(listSessions(store, b3, signs).filter(({ you }) => you)).toHaveLength(1);
    expect(listSessions(store, null, signs)).toHaveLength(3);
    expect(store.messages.ofChange(held)!.heldBy).toBe(b3);
    const change = note(issueId, "for the newest");
    expect(ask(a)).toEqual([]);
    expect(rulesOf(change)).toEqual({ b3: "doing" });
    expect(ask(b3)).toEqual([expect.stringContaining("for the newest")]);
  });

  test("keeps its conversation when an event other than a prompt, or a tool call, still comes under the old id", () => {
    const b2 = clear("b", "b2");
    handleEvent({ type: "session-in-use", projectDir: project, host: "host-a", hostSessionId: "b" });
    expect(open("b")).toBe(b);
    expect(conversationOf(b2)).toBe(conversationOf(b));
    expect(store.sessions.newestOf(b)).toBe(b2);
    expect(store.getSession(b)!.endedAt).not.toBeNull();
    expect(listSessions(store, null, signs)).toHaveLength(3);
  });
});

describe("a change left untold", () => {
  test("by a session that closed is offered to each open one, which hears whom it waits for, and to nobody once one was told", () => {
    const change = note(workOf(b));
    expect(ask(a)).toEqual([]);
    connected = ["a", "c"];
    for (const id of [a, c]) expect(ask(id)).toEqual([expect.stringMatching(/claim with change \w+; it waits for session "host-a[-\d]*", not told of it yet$/)]);
    expect(rulesOf(change)).toEqual({ a: "waits_for_other", b: "doing", c: "waits_for_other" });
    open("d");
    connected.push("d");
    expect([ask(a), ask(c), ask(store.sessionOf("host-a", "d")!.id)]).toEqual([[], [], []]);
  });

  test("by every session it was offered to as well reaches the next one that opens, until one is told", () => {
    const change = note(workOf(b));
    connected = ["a", "c"];
    routeOutsideChanges(store, a, signs);
    expect(rulesOf(change)).toEqual({ a: "waits_for_other", b: "doing", c: "waits_for_other" });
    const d = open("d");
    connected = ["c", "d"];
    expect(ask(d)).toEqual([]);
    connected = ["d"];
    routeOutsideChanges(store, d, signs);
    const e = open("e");
    connected = ["e"];
    expect(ask(e)).toEqual([expect.stringContaining("it waits for session")]);
    expect(rulesOf(change)).toEqual({ a: "waits_for_other", b: "doing", c: "waits_for_other", d: "waits_for_other", e: "waits_for_other" });
    const f = open("f");
    connected = ["f"];
    expect(ask(f)).toEqual([]);
    expect(rulesOf(change)).not.toHaveProperty("f");
  });

  test("for 24 hours by an open session is offered on, and not a moment earlier", () => {
    const change = note(workOf(b));
    ask(a);
    const from = Date.parse(store.deliveries.ofEvents([change])[0]!.createdAt);
    setSystemTime(new Date(from + OFFER_ON_AFTER_MS - 1));
    expect(ask(a)).toEqual([]);
    setSystemTime(new Date(from + OFFER_ON_AFTER_MS));
    expect(ask(a)).toHaveLength(1);
    expect(ask(c)).toHaveLength(1);
  });

  test("by none of its sessions only: one told, claimed or being told now is offered to nobody", () => {
    const issueId = workOf(b);
    store.appendTask(by(c), { issueId, title: "Also mine" });
    const told = note(issueId, "told");
    expect(ask(c)).toHaveLength(1);
    const claimed = note(issueId, "claimed");
    ask(a);
    claimsOf(a).claim(claimed);
    connected = ["a"];
    expect(ask(a)).toEqual([]);
    expect([told, claimed].map(rulesOf)).toEqual([{ b: "doing", c: "doing" }, { b: "doing", c: "doing" }]);
    const own = note(workOf(a), "mine");
    connected = ["a", "b"];
    ask(b);
    setSystemTime(new Date(Date.now() + 2 * OFFER_ON_AFTER_MS));
    expect(ask(a)).toEqual([expect.stringMatching(/"mine", by the user at \S+$/)]);
    expect(rulesOf(own)).toEqual({ a: "doing" });
  });

  test("the owner that returns is told to claim it first, and exactly one gets it", () => {
    const change = note(workOf(b));
    ask(a);
    connected = ["a", "c"];
    ask(a);
    connected = ["a", "b", "c"];
    expect(ask(b)).toEqual([expect.stringContaining(`; claim it before you act on it: change_claim claim with change ${change}`)]);
    claimsOf(b).claim(change);
    expect(() => claimsOf(a).claim(change)).toThrow("is claimed by");
    expect(ask(c)).toEqual([expect.stringMatching(/claimed it; session "[^"]+" was told of it too$/)]);
  });
});

describe("a host that raises no turn", () => {
  test("a session can be woken by its file or its host's command, or hears at its next turn, or only at its start or when it lists", () => {
    const COMMAND_HOST = "host-command";
    openWakeFile(store, project, store.getSession(a)!);
    const hearing = (host: string, hostSessionId: string) =>
      hearingOf(project, store.getSession(store.openSession({ host, hostSessionId, role: "planner" }))!, (named) => (named === COMMAND_HOST ? () => {} : undefined));
    expect([hearing("host-a", "a"), hearing(COMMAND_HOST, "c-1")]).toEqual(["woken", "woken"]);
    expect([hearing("host-a", "b"), hearing(COMMAND_HOST, "-c")]).toEqual(["next_turn", "next_turn"]);
    expect(hearing(QUIET_HOST, "quiet")).toBe("start_or_list");
  });

  test("a change for its open session is offered to the others at once, and its list shows it with how to claim it, once", () => {
    const quiet = open("quiet");
    connected.push("quiet");
    const change = note(workOf(quiet));
    expect(ask(a)).toEqual([expect.stringContaining("it waits for session")]);
    expect(rulesOf(change)).toEqual({ a: "waits_for_other", b: "waits_for_other", c: "waits_for_other", quiet: "doing" });
    expect(claimsOf(quiet).list().changes).toContain(`claim with change ${change}`);
    expect(claimsOf(quiet).list().changes).toBeUndefined();
  });

  test("its list routes and shows a change when no other session is open; a session told at its turns gets none there", () => {
    const quiet = open("quiet");
    connected = ["quiet"];
    const change = note(workOf(b));
    expect(claimsOf(quiet).list().changes).toContain("Look at this");
    expect(store.deliveries.ofEvents([change])).toMatchObject([{ sessionId: quiet, rule: "only_open", toldAt: expect.any(String) }]);
    connected = ["a"];
    note(workOf(b));
    expect(claimsOf(a).list().changes).toBeUndefined();
  });
});

test("a quiet turn writes nothing and reads only the untold deliveries, each change's others by its event, with 300 sessions, 500 untold rows and 10,000 told ones", () => {
  const sessions = Array.from({ length: 300 }, (_, i) => open(`old-${i}`));
  ask(a);
  const db = new Database(projectDbPath(project));
  try {
    const event = store.newestEventId()!;
    const at = new Date().toISOString();
    db.run("PRAGMA foreign_keys = OFF");
    const insert = db.query("INSERT INTO deliveries (session_id, event_id, rule, created_at, told_at) VALUES (?, ?, 'all', ?, ?)");
    db.transaction(() => {
      for (let i = 0; i < 10_000; i++) insert.run(b, `${event}-${i}`, at, at);
      for (let i = 0; i < 500; i++) insert.run(sessions[i % 300]!, `${event}-${i}`, at, null);
    })();
  } finally {
    db.close();
  }
  const read = store.deliveries.toldToNone.bind(store.deliveries);
  let sql = "";
  const { db: record } = store.deliveries["log"];
  const held = record.query.bind(record);
  record.query = ((text: string) => held((sql = text))) as typeof record.query;
  expect(read()).toEqual([]);
  record.query = held;
  const plan = (held(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map(({ detail }) => detail);
  expect(plan.filter((detail) => detail.includes("picked"))).toEqual(["SCAN picked USING INDEX idx_deliveries_untold"]);
  expect(plan.filter((detail) => /\bother\b/.test(detail))).toEqual([expect.stringMatching(/^SEARCH other USING COVERING INDEX idx_deliveries_event \(event_id=\? AND told_at>\?\)/)]);
  const before = held("SELECT total_changes() AS n").get();
  expect(ask(a)).toEqual([]);
  expect(held("SELECT total_changes() AS n").get()).toEqual(before);
});

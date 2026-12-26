// The session_message tool (trustmybot/tmb#1146): each action takes its own fields, only a planner may call it, and it acts as the
// session the call came from.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { openProjectStore } from "../../../../../src/engine/index.ts";
import { openWakeFile } from "../../../../../src/engine/session/index.ts";
import { OPERATIONS, type SessionMessageResult, toolsOutOfReach } from "../../../../../src/engine/tools/handlers/index.ts";
import { defaultPermissions } from "../../../../../src/engine/gates/index.ts";
import type { Actor } from "../../../../../src/engine/record/index.ts";
import { context, HUMAN, PLANNER, project, REVIEWER, refusal, store, useTaskProject, WORKER } from "./tasks-fixtures.ts";

setDefaultTimeout(30_000);

useTaskProject();

const planner = (hostSessionId: string): Actor => ({ ...PLANNER, session: store.openSession({ host: "host-a", hostSessionId, role: "planner" }) }) as Actor;
const call = (actor: Actor, input: Record<string, unknown>, extra = {}) => OPERATIONS.session_message.run(store, actor, input, { ...context(), ...extra }) as SessionMessageResult;

describe("session_message", () => {
  test("a request about an issue goes to the session its host's name names, and is claimed and answered through the tool", () => {
    const [from, to] = [planner("one"), planner("two")];
    const issue = store.createIssue(HUMAN, { title: "Export", labels: [] });
    const sessionNames = (host: string) => new Map(host === "host-a" ? [["two", "Billing work"]] : []);
    const sent = call(from, { action: "request", text: "Run the tests", to: "Billing work", issue_id: issue }, { sessionNames }) as { id: string };
    expect(sent).toMatchObject({ from: "host-a", to: "billing-work", issue_id: issue, state: "submitted" });
    expect(call(to, { action: "claim", message: sent.id })).toMatchObject({ held_by: "billing-work" });
    call(to, { action: "answer", message: sent.id, text: "Green" });
    expect(call(from, { action: "list", thread: sent.id })).toMatchObject({ messages: [{ state: "completed" }, { kind: "answer", text: "Green" }] });
  });

  test("a call with a field its action does not take, or without one it needs, is refused and writes nothing", () => {
    const actor = planner("one");
    const before = store.newestEventId();
    for (const [input, why] of [
      [{ action: "notice", text: "x", to: "two" }, "does not take to"],
      [{ action: "answer", text: "x" }, "needs message"],
      [{ action: "claim" }, "needs message, a request's id, or change"],
      [{ action: "claim", message: "01KA0000000000000000000000", change: "01KA0000000000000000000000" }, "not both"],
      [{ action: "request", text: "x", issue_id: "01KA0000000000000000000000" }, "no issue"],
      [{ action: "claim", message: "01KA0000000000000000000000" }, "no message"],
    ] as const) {
      expect(refusal(() => call(actor, input)).message).toContain(why);
    }
    expect(store.newestEventId()).toBe(before);
  });

  test("the planner alone holds it", () => {
    for (const actor of [HUMAN, WORKER, REVIEWER]) expect(refusal(() => call(actor, { action: "list" })).message).toContain("session.message");
    for (const role of ["worker", "reviewer"]) expect(toolsOutOfReach(new Set(defaultPermissions(role)))).toContain("session_message");
    expect(toolsOutOfReach(new Set(defaultPermissions("planner")))).not.toContain("session_message");
  });
});

describe("waking an idle session", () => {
  const HOUR_MS = 60 * 60_000;
  const NAMES = ["one", "two", "three", "four"] as const;
  let actors: Record<string, Actor>;
  let files: Record<string, string>;
  const connections = (names: readonly string[]) => () => ({ sessions: names.map((hostSessionId) => ({ host: "host-a", hostSessionId })), unnamed: false, namingHosts: ["host-a"] });
  const idOf = (name: string) => (actors[name] as { session: string }).session;
  const act = (name: string, input: Record<string, unknown>, open: readonly string[] = NAMES) => call(actors[name]!, input, { connections: connections(open) }) as { id: string };
  /** The sessions whose file was written since the last ask. */
  const woken = () => NAMES.filter((name) => existsSync(files[name]!)).map((name) => (rmSync(files[name]!), name));

  /** Each session opens an hour after the one before, and the last hours ago, so all are idle. */
  beforeEach(() => {
    const now = Date.now();
    actors = {};
    files = {};
    for (const [at, name] of NAMES.entries()) {
      setSystemTime(new Date(now - (10 - at) * HOUR_MS));
      actors[name] = planner(name);
      files[name] = openWakeFile(store, project, store.getSession(idOf(name))!)!;
    }
    setSystemTime();
  });
  afterEach(() => void setSystemTime());

  test("a request to a session, and a hand-over to one, write its file alone, with the time and no text; a closed one's stays", () => {
    const { id } = act("one", { action: "request", text: "Run the tests", to: idOf("two") });
    expect(Date.parse(readFileSync(files.two!, "utf8"))).toBeGreaterThan(0);
    expect(woken()).toEqual(["two"]);
    act("two", { action: "claim", message: id });
    act("two", { action: "hand_over", message: id, to: idOf("three") });
    expect(woken()).toEqual(["three"]);
    act("one", { action: "request", text: "Run the tests", to: idOf("four") }, ["one", "two", "three"]);
    expect(woken()).toEqual([]);
  });

  test("the file is written once the record holds the request", () => {
    const seen: boolean[] = [];
    const watching = () => {
      const other = openProjectStore(project, { create: false });
      if (!other.ok) throw other.error;
      seen.push(other.store.messages.unclaimedToAll().length > 0);
      other.store.close();
      expect(existsSync(files.four!)).toBe(false);
      return connections(NAMES)();
    };
    call(actors.one!, { action: "request", text: "Who can help?" }, { connections: watching });
    expect([seen.at(0), seen.at(-1)]).toEqual([false, true]);
    expect(woken()).toEqual(["four"]);
  });

  test("a request to all wakes the last active one of those with a wake file, and none while another is at work", () => {
    act("one", { action: "request", text: "Who can help?" });
    expect(woken()).toEqual(["four"]);
    rmSync(files.four!.slice(0, -"/tmb-wake".length), { recursive: true });
    act("one", { action: "request", text: "Who can help?" });
    expect(woken()).toEqual(["three"]);
    store.createIssue(actors.two!, { title: "Busy", labels: [] });
    act("one", { action: "request", text: "Who can help?" });
    expect(woken()).toEqual([]);
  });

  test("a notice, a claim, an answer, an end and a list wake nobody", () => {
    const { id } = act("one", { action: "request", text: "Run the tests", to: idOf("two") });
    woken();
    const notice = act("one", { action: "notice", text: "Hold merges" });
    act("two", { action: "claim", message: id });
    act("two", { action: "answer", message: id, text: "Green" });
    act("one", { action: "end", message: notice.id });
    act("one", { action: "list" });
    expect(woken()).toEqual([]);
  });
});

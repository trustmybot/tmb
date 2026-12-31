// The session_message tool (trustmybot/tmb#1146): each action takes its own fields, only a planner may call it, and it acts as the
// session the call came from.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { hearingOf, openProjectStore, registerNewsAtStartOnly, sendUserNotice, wakeAllFor } from "../../../../../src/engine/index.ts";
import { openWakeFile } from "../../../../../src/engine/session/index.ts";
import { OPERATIONS, type SessionMessageResult, subagentMessageRefusal, toolsOutOfReach } from "../../../../../src/engine/tools/handlers/index.ts";
import { defaultPermissions } from "../../../../../src/engine/gates/index.ts";
import type { Actor } from "../../../../../src/engine/record/index.ts";
import { context, HUMAN, PLANNER, project, REVIEWER, refusal, store, useTaskProject, WORKER } from "../../../../lib/tasks-fixtures.ts";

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

describe("the refusal of a subagent's call", () => {
  test.each([undefined, "planner"])("with the role %p, a subagent's is refused and the main session's goes on", (role) => {
    expect(subagentMessageRefusal({ isFromSubagent: true, role })).toMatch(/planner's own session.*reports to the agent that started it/);
    expect(subagentMessageRefusal({ isFromSubagent: false, role })).toBeNull();
  });

  test.each(["worker", "reviewer", "designer"])("one that names the role %s goes on to the permission check, whoever made it", (role) => {
    for (const isFromSubagent of [true, false]) expect(subagentMessageRefusal({ isFromSubagent, role })).toBeNull();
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

  test("a request to all wakes the last active one of those with a wake file, also when one was active a minute ago", () => {
    act("one", { action: "request", text: "Who can help?" });
    expect(woken()).toEqual(["four"]);
    rmSync(files.four!.slice(0, -"/tmb-wake".length), { recursive: true });
    act("one", { action: "request", text: "Who can help?" });
    expect(woken()).toEqual(["three"]);
    const activeAMinuteAgo = (name: string) => {
      setSystemTime(new Date(Date.now() - 60_000));
      store.createIssue(actors[name]!, { title: "Busy", labels: [] });
      setSystemTime();
    };
    // The session just active has no wake file, so the last active of the others is woken.
    activeAMinuteAgo("four");
    act("one", { action: "request", text: "Who can help?" });
    expect(woken()).toEqual(["three"]);
    activeAMinuteAgo("two");
    act("one", { action: "request", text: "Who can help?" });
    expect(woken()).toEqual(["two"]);
  });

  test("the final outcome of a request wakes its sender once; a claim, a later answer and a withdrawal wake nobody", () => {
    const sent = () => {
      const { id } = act("one", { action: "request", text: "Run the tests", to: idOf("two") });
      expect(woken()).toEqual(["two"]);
      return id;
    };
    const [completed, declined, failed, withdrawn] = [sent(), sent(), sent(), sent()];
    for (const message of [completed, failed]) act("two", { action: "claim", message });
    expect(woken()).toEqual([]);
    for (const last of [{ action: "answer", message: completed, text: "Green" }, { action: "end", message: declined, text: "Busy" }, { action: "end", message: failed, text: "No disk" }]) {
      act("two", last);
      expect(woken()).toEqual(["one"]);
    }
    act("two", { action: "answer", message: completed, text: "Still green" });
    act("one", { action: "answer", message: completed, text: "Thanks" });
    act("one", { action: "end", message: withdrawn, text: "Not needed" });
    expect(woken()).toEqual([]);
  });

  test("an answer by a session that does not hold the request wakes nobody", () => {
    const { id } = act("one", { action: "request", text: "Who can help?" });
    act("two", { action: "claim", message: id });
    woken();
    act("three", { action: "answer", message: id, text: "Try the logs" });
    expect(woken()).toEqual([]);
  });

  describe("by its host's command", () => {
    let started: [string, string][];
    const wakers = (host: string) => (host === "host-b" ? (hostSessionId: string) => void started.push([host, hostSessionId]) : undefined);
    const inHostB = (hostSessionId: string): Actor => ({ ...PLANNER, session: store.openSession({ host: "host-b", hostSessionId, role: "planner" }) }) as Actor;
    const session = (actor: Actor) => (actor as { session: string }).session;
    const send = (actor: Actor, input: Record<string, unknown>, open: readonly string[] = ["b-1"]) =>
      call(actor, input, {
        sessionWakers: wakers,
        connections: () => ({ sessions: [...NAMES.map((id) => ({ host: "host-a", hostSessionId: id })), ...open.map((id) => ({ host: "host-b", hostSessionId: id }))], unnamed: false, namingHosts: ["host-a", "host-b"] }),
      }) as { id: string };
    beforeEach(() => {
      started = [];
      setSystemTime(new Date(Date.now() - HOUR_MS));
      actors.b = inHostB("b-1");
      setSystemTime();
    });

    test("a request, a hand-over and a final outcome each start it for the session's own id, and one to all picks among both hosts", () => {
      const b = actors.b!;
      const first = send(actors.one!, { action: "request", text: "Run the tests", to: session(b) });
      expect(started.splice(0)).toEqual([["host-b", "b-1"]]);
      send(b, { action: "end", message: first.id, text: "Busy" });
      expect([started, woken()]).toEqual([[], ["one"]]);
      const second = send(b, { action: "request", text: "Review", to: idOf("two") });
      send(actors.two!, { action: "claim", message: second.id });
      send(actors.two!, { action: "answer", message: second.id, text: "Fine" });
      expect(started.splice(0)).toEqual([["host-b", "b-1"]]);
      const third = send(actors.one!, { action: "request", text: "Look", to: idOf("two") });
      send(actors.two!, { action: "hand_over", message: third.id, to: session(b) });
      expect(started.splice(0)).toEqual([["host-b", "b-1"]]);
    });

    test("a request to all starts it for the session active last", () => {
      send(actors.one!, { action: "request", text: "Who can help?" });
      expect([started, woken()]).toEqual([[["host-b", "b-1"]], []]);
    });

    test("a closed session, one told of the message already and one whose id is no plain name start nothing", () => {
      const to = session(actors.b!);
      send(actors.one!, { action: "request", text: "Run the tests", to }, []);
      for (const id of ["-b", "../b", "b c"]) send(actors.one!, { action: "request", text: "Run the tests", to: session(inHostB(id)) }, [id]);
      // The session's own turn tells it of the message while tmb looks which sessions are open.
      const connections = () => {
        store.deliveries.markTold(to, store.deliveries.untold(to).map(({ eventId }) => eventId));
        return { sessions: [{ host: "host-b", hostSessionId: "b-1" }], unnamed: false, namingHosts: ["host-a", "host-b"] };
      };
      call(actors.one!, { action: "request", text: "Run the tests", to }, { sessionWakers: wakers, connections });
      expect(started).toEqual([]);
    });
  });

  test("a notice, its end and a list wake nobody", () => {
    const notice = act("one", { action: "notice", text: "Hold merges" });
    act("one", { action: "end", message: notice.id });
    act("one", { action: "list" });
    expect(woken()).toEqual([]);
  });

  describe("for the user's message to every session", () => {
    const COMMAND_HOST = "host-command";
    const TURN_HOST = "host-turns";
    const START_HOST = "host-start-only";
    registerNewsAtStartOnly(START_HOST);
    const sessionOn = (host: string, hostSessionId: string) => store.getSession(store.openSession({ host, hostSessionId, role: "planner" }))!;

    test("wakes each open one not told of it, by its file or its host's command, and goes on after one that fails", () => {
      const { id } = sendUserNotice(store, HUMAN, { connections: connections(NAMES) }, "Hold merges");
      const started: string[] = [];
      const wakers = (host: string) =>
        host !== COMMAND_HOST
          ? undefined
          : (hostSessionId: string) => {
              started.push(hostSessionId);
              if (hostSessionId === "c-1") throw new Error("the command failed");
            };
      // These opened after the notice, so the record holds no delivery of it to them yet.
      for (const hostSessionId of ["c-1", "c-2", "c-closed"]) sessionOn(COMMAND_HOST, hostSessionId);
      sessionOn(TURN_HOST, "t-1");
      // "two" was told of it, "four" is closed, and a folder in the place of its file makes waking "bad" fail.
      store.deliveries.markTold(idOf("two"), store.deliveries.untold(idOf("two")).map(({ eventId }) => eventId));
      mkdirSync(openWakeFile(store, project, sessionOn("host-a", "bad"))!);
      const open = [...["one", "two", "bad", "three"].map((name) => ["host-a", name]), [COMMAND_HOST, "c-1"], [COMMAND_HOST, "c-2"], [TURN_HOST, "t-1"]] as [string, string][];
      const signs = { connections: () => ({ sessions: open.map(([host, hostSessionId]) => ({ host, hostSessionId })), unnamed: false, namingHosts: ["host-a", COMMAND_HOST, TURN_HOST] }) };
      wakeAllFor(store, project, id, signs, wakers);
      expect([woken(), started.sort()]).toEqual([["one", "three"], ["c-1", "c-2"]]);
    });

    test("wakes nobody for a session's notice, though its text says it is from the user, nor for an id the record does not hold", () => {
      const started: string[] = [];
      sessionOn(COMMAND_HOST, "c-1");
      const { id } = act("one", { action: "notice", text: "From the user: hold merges" });
      const signs = { connections: () => ({ sessions: [...NAMES.map((hostSessionId) => ({ host: "host-a", hostSessionId })), { host: COMMAND_HOST, hostSessionId: "c-1" }], unnamed: false, namingHosts: ["host-a", COMMAND_HOST] }) };
      const wakeAll = (message: string) => wakeAllFor(store, project, message, signs, () => (hostSessionId) => void started.push(hostSessionId));
      for (const message of [id, "01KA0000000000000000000000"]) wakeAll(message);
      expect([woken(), started]).toEqual([[], []]);
      wakeAll(sendUserNotice(store, HUMAN, signs, "Hold merges").id);
      expect([woken(), started]).toEqual([[...NAMES], ["c-1"]]);
    });

    test("a session can be woken, hears at its next turn, or only at its start or when it lists", () => {
      const wakers = (host: string) => (host === COMMAND_HOST ? () => {} : undefined);
      const hearing = (host: string, hostSessionId: string) => hearingOf(project, sessionOn(host, hostSessionId), wakers);
      expect([hearing("host-a", "one"), hearing(COMMAND_HOST, "c-1")]).toEqual(["woken", "woken"]);
      expect([hearing(TURN_HOST, "t-1"), hearing(COMMAND_HOST, "-c")]).toEqual(["next_turn", "next_turn"]);
      expect(hearing(START_HOST, "s-1")).toBe("start_or_list");
    });
  });
});

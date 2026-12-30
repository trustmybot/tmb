// A request's wake through BoToB (docs/architecture/COMMUNICATION.md, "A request's wake may go through BoToB"): which requests take that
// way, what is sent, and that a request is woken for once however the send ends.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { OPERATIONS } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { type ActAnswer, BOTOB_SIGNAL, botobAddress, type BotobSendOutcome, type BotobSender, botobTurn, messageActs, sendThroughBotob, takeMessages, type ThreadAnswer } from "../../../../src/engine/session/index.ts";
import { writeSetting } from "../../../../src/engine/workspace/index.ts";
import { REPO_ROOT } from "../../../lib/paths.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const NAMES = ["a", "b", "c"] as const;
type Name = (typeof NAMES)[number];
type Message = ActAnswer & { id: string };

let project: string;
let store: Store;
let ids: Record<Name, string>;
/** The sessions whose tool server is connected: the open ones. */
let connected: string[];
/** What the stand-in client was asked, in order. */
let calls: string[];
/** The host's sessions tmb's own wake reached. */
let woken: string[];
let holds: boolean;
let sending: () => BotobSendOutcome;

const client: BotobSender["client"] = {
  ready: () => true,
  holds: (address, hostSessionId) => (calls.push(`holds ${address} ${hostSessionId}`), holds),
  send: (address, hostSessionId, text) => (calls.push(`send ${address} ${hostSessionId} ${text}`), sending()),
};
const sender = (over: Partial<BotobSender> = {}): BotobSender => ({ client, attended: true, startNamed: false, otherHostSession: false, ...over });
const connections = () => ({ sessions: connected.map((hostSessionId) => ({ host: "host-a", hostSessionId })), unnamed: false, namingHosts: ["host-a"] });
const signs = { connections };
const actor = (name: Name): Actor => ({ kind: "agent", role: "planner", host: "host-a", session: ids[name] }) as Actor;
const call = <T = Message>(name: Name, input: Record<string, unknown>, botob: BotobSender | undefined = sender()): T =>
  OPERATIONS.session_message.run(store, actor(name), input, { projectDir: project, connections, sessionWakers: () => (id: string) => void woken.push(id), botob }) as T;
const request = (to: Name = "b", over: Partial<BotobSender> = {}): Message => call("a", { action: "request", text: "Run the export tests", to: ids[to] }, sender(over));
/** A request with its route kept and nothing sent yet, as the crash of its process would leave it. */
const unsent = (): string => messageActs(store, actor("a"), signs).request("Run the export tests", ids.b, undefined, () => true).id;
const told = (name: Name): string[] => takeMessages(store, ids[name]).split("\n").filter((line) => line.startsWith("- "));
const allow = (botob: { enabled?: boolean; deliver_requests?: boolean }) => writeSetting(store, HUMAN, "botob", botob);
/** Has the session's file say it is asked, and proven or not. */
const bind = (name: Name, proven: boolean) => writeFileSync(path.join(store.folder, "botob", `${ids[name]}.json`), JSON.stringify({ asked_at: "2026-01-01T00:00:00.000Z", checks: 1, proven_at: proven ? "2026-01-01T00:00:00.000Z" : null }));
const reopen = () => {
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  return opened.store;
};
const theSend = () => `send ${botobAddress(ids.b)} a ${BOTOB_SIGNAL}`;
const theCheck = () => `holds ${botobAddress(ids.a)} a`;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-route-")));
  store = reopen();
  ids = Object.fromEntries(NAMES.map((hostSessionId) => [hostSessionId, store.openSession({ host: "host-a", hostSessionId, role: "planner" })])) as Record<Name, string>;
  connected = [...NAMES];
  [calls, woken, holds, sending] = [[], [], true, () => "accepted"];
  allow({ enabled: true });
  for (const name of NAMES) botobTurn(store, ids[name], { ...sender(), supportedSurface: () => true }, undefined);
  for (const name of NAMES) bind(name, true);
  allow({ enabled: true, deliver_requests: true });
  calls = [];
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

/** The request took tmb's own wake: nothing was sent and nothing kept or shown of BoToB. */
function tookOwnWake(sent: Message, reached = ["b"]): void {
  expect(woken).toEqual(reached);
  expect(calls.filter((made) => made.startsWith("send"))).toEqual([]);
  expect(store.messageRoutes.get(sent.id)).toBeNull();
  expect(sent).not.toHaveProperty("botob");
}

describe("the setting", () => {
  test.each([[{}], [{ enabled: true }], [{ enabled: true, deliver_requests: false }], [{ deliver_requests: true }], [{ enabled: false, deliver_requests: true }]])("%j runs no client and leaves the present wake", (botob) => {
    allow(botob);
    tookOwnWake(request());
    expect(calls).toEqual([]);
  });

  test("absent is off", () => {
    store.close();
    rmSync(path.join(project, ".tmb", "config.toml"));
    store = reopen();
    tookOwnWake(request());
    expect(calls).toEqual([]);
  });
});

describe("a request to one named session", () => {
  test("goes out as one fixed signal, checked just before, with its route kept and no wake of tmb's own", () => {
    let kept: unknown;
    sending = () => ((kept = store.messageRoutes.get(store.messages.openRequests()[0]!.id)), "accepted");
    const sent = request();
    expect(calls).toEqual([theCheck(), theSend()]);
    expect(woken).toEqual([]);
    expect(kept).toMatchObject({ sessionId: ids.b, transport: "botob", outcome: "sending" });
    expect(store.messageRoutes.get(sent.id)).toMatchObject({ sessionId: ids.b, transport: "botob", outcome: "accepted" });
    expect(sent).toMatchObject({ botob: "accepted", state: "submitted", read_by: [] });
    expect(call<{ requests: Message[] }>("a", { action: "list" }).requests).toMatchObject([{ id: sent.id, botob: "accepted" }]);
    expect(call<ThreadAnswer>("b", { action: "list", thread: sent.id }).messages).toMatchObject([{ id: sent.id, botob: "accepted" }]);
  });

  test("the signal holds nothing of the request", () => {
    const issue = store.createIssue(HUMAN, { title: "Quarterly export", labels: [] });
    const sent = call("a", { action: "request", text: "Run the export tests", to: ids.b, issue_id: issue });
    for (const part of [sent.id, issue, sent.from, sent.to!, ids.a, ids.b, "Quarterly", "Run the export tests"]) expect(BOTOB_SIGNAL).not.toContain(part);
    expect(calls.at(-1)).toBe(theSend());
  });

  test.each<[string, () => Message]>([
    ["an unbound sender", () => (bind("a", false), request())],
    ["a sender that no longer holds its name", () => ((holds = false), request())],
    ["a run no one can answer", () => request("b", { attended: false })],
    ["an environment that names a role start or a local session", () => request("b", { startNamed: true })],
    ["an environment that holds another host's session", () => request("b", { otherHostSession: true })],
    ["an environment that names another session", () => request("b", { environmentSession: "c" })],
    ["a host with no name in BoToB", () => OPERATIONS.session_message.run(store, actor("a"), { action: "request", text: "x", to: ids.b }, { projectDir: project, connections, sessionWakers: () => (id: string) => void woken.push(id) }) as Message],
    ["a recipient never asked", () => (rmSync(path.join(store.folder, "botob", `${ids.b}.json`)), request())],
    ["an unbound recipient", () => (bind("b", false), request())],
    ["a recipient whose file cannot be read", () => (writeFileSync(path.join(store.folder, "botob", `${ids.b}.json`), "{"), request())],
  ])("%s takes tmb's own wake", (_why, send) => tookOwnWake(send()));

  test("a recipient whose stale proof its own next prompt cleared takes tmb's own wake", () => {
    holds = false;
    botobTurn(store, ids.b, { ...sender(), supportedSurface: () => true }, undefined);
    holds = true;
    tookOwnWake(request());
  });

  test("a closed recipient gets no signal and no wake", () => {
    connected = ["a", "c"];
    tookOwnWake(request(), []);
  });

  test("the session itself, and one of another project, are refused before anything is sent", () => {
    expect(() => request("a")).toThrow("is this session itself");
    expect(() => call("a", { action: "request", text: "x", to: "01MA0000000000000000000000" })).toThrow("no session is called");
    expect(calls.filter((made) => made.startsWith("send"))).toEqual([]);
    expect(store.messages.openRequests()).toEqual([]);
  });
});

test("a notice, a request to all, a claim, an answer, a hand-over and an end never go through BoToB", () => {
  call("a", { action: "notice", text: "Schema freeze" });
  expect(woken).toEqual([]);
  const toAll = call("a", { action: "request", text: "Who can help?" });
  expect(woken).toHaveLength(1);
  tookOwnWake(toAll, woken);
  const { id } = request();
  [calls, woken] = [[], []];
  call("b", { action: "claim", message: id });
  expect(woken).toEqual([]);
  call("b", { action: "hand_over", message: id, to: ids.c });
  expect(woken).toEqual(["c"]);
  call("c", { action: "answer", message: id, text: "Green" });
  expect(woken).toEqual(["c", "a"]);
  const second = request();
  [calls, woken] = [[], []];
  call("b", { action: "end", message: second.id, text: "Busy" });
  expect(woken).toEqual(["a"]);
  expect(calls).toEqual([]);
});

describe("the outcome", () => {
  test("not_sent falls back to tmb's own wake", () => {
    sending = () => "not_sent";
    expect(request()).toMatchObject({ botob: "not_sent" });
    expect(woken).toEqual(["b"]);
  });

  test.each<[string, () => BotobSendOutcome]>([
    ["unknown", () => "unknown"],
    ["a client that throws", () => { throw new Error("gone"); }],
  ])("%s wakes nobody, sends once, and the request is told at the next turn", (_why, ends) => {
    sending = ends;
    const sent = request();
    expect(sent.botob).toBe("unknown");
    expect(store.messageRoutes.get(sent.id)!.outcome).toBe("unknown");
    expect(woken).toEqual([]);
    expect(calls.filter((made) => made.startsWith("send"))).toHaveLength(1);
    expect(told("b")).toHaveLength(1);
    expect(told("b")).toEqual([]);
  });

  test.each<[string, (id: string) => void]>([
    ["the setting was turned off", () => allow({ enabled: true, deliver_requests: false })],
    ["the recipient lost its proof", () => bind("b", false)],
    ["the sender lost its proof", () => bind("a", false)],
    ["the recipient closed", () => void (connected = ["a", "c"])],
    ["the request was claimed", (message) => void call("b", { action: "claim", message })],
    ["the request was told", () => void told("b")],
    ["the request ended", (message) => void call("a", { action: "end", message, text: "Not needed" })],
  ])("nothing is sent when, after the write, %s", (_why, change) => {
    const id = unsent();
    change(id);
    expect(sendThroughBotob(store, id, sender(), signs)).toBe("not_sent");
    expect(store.messageRoutes.get(id)!.outcome).toBe("not_sent");
    expect(calls).toEqual([]);
  });

  test("turning the setting off after a send changes nothing of it, and the next request takes tmb's own wake", () => {
    const sent = request();
    allow({ enabled: true });
    calls = [];
    expect(call<ThreadAnswer>("a", { action: "list", thread: sent.id }).messages[0]!.botob).toBe("accepted");
    tookOwnWake(request());
    expect(told("b")).toHaveLength(2);
  });
});

test("a signal that comes late, after the request was claimed, answered or ended, finds nothing new to tell and changes no claim", () => {
  const [claimed, answered, ended] = [request(), request(), request()];
  for (const { id } of [claimed, answered]) call("b", { action: "claim", message: id });
  call("b", { action: "answer", message: answered.id, text: "Green" });
  call("a", { action: "end", message: ended.id, text: "Not needed" });
  expect(told("b")).toEqual([]);
  expect([claimed, answered, ended].map(({ id }) => store.messages.get(id)!.state)).toEqual(["working", "completed", "canceled"]);
  expect(store.messages.get(claimed.id)!.heldBy).toBe(ids.b);
});

describe("a crash", () => {
  const afterRestart = (id: string) => {
    calls = [];
    expect(call<ThreadAnswer>("a", { action: "list", thread: id }).messages[0]!.botob).toBe("unknown");
    expect(store.messageRoutes.get(id)!.outcome).toBe("sending");
    expect(told("b")).toHaveLength(1);
    expect(told("b")).toEqual([]);
    expect({ calls, woken }).toEqual({ calls: [], woken: [] });
  };

  test("before the send leaves a row that reads as unknown, no send after a restart, and the request told once", () => {
    const id = unsent();
    store.close();
    store = reopen();
    afterRestart(id);
  });

  test("during or after the send, before its end is kept, does the same", () => {
    let id = "";
    sending = () => {
      id = store.messages.openRequests()[0]!.id;
      store.close();
      return "accepted";
    };
    expect(request().botob).toBe("accepted");
    store = reopen();
    afterRestart(id);
  });

  test("the write of a request that fails keeps no route", () => {
    expect(() => messageActs(store, actor("a"), signs).request("x", ids.b, undefined, () => { throw new Error("cut"); })).toThrow("cut");
    expect(store.messages.openRequests()).toEqual([]);
  });
});

describe("two processes at once, each on its own connection", () => {
  /** Runs one call of the tool in a process per input, all let go together. */
  async function atOnce(inputs: { name: Name; input: Record<string, unknown> }[]): Promise<{ answer?: Message; refused?: string; sent: number; woken: number }[]> {
    const go = path.join(project, "go");
    const script = `
      import { existsSync } from "node:fs";
      import { OPERATIONS, openProjectStore } from ${JSON.stringify(path.join(REPO_ROOT, "src/engine/index.ts"))};
      const { project, go, actor, input, connected } = JSON.parse(process.argv.at(-1));
      const { store } = openProjectStore(project, { create: false });
      let [sent, woken] = [0, 0];
      const client = { ready: () => true, holds: () => true, send: () => (sent++, "accepted") };
      const context = { projectDir: project, connections: () => ({ sessions: connected, unnamed: false, namingHosts: ["host-a"] }), sessionWakers: () => () => void woken++, botob: { client, attended: true, startNamed: false, otherHostSession: false } };
      console.log("ready");
      while (!existsSync(go)) await Bun.sleep(1);
      let said;
      try { said = { answer: OPERATIONS.session_message.run(store, actor, input, context) }; } catch (error) { said = { refused: error.message }; }
      console.log(JSON.stringify({ ...said, sent, woken }));
      store.close();`;
    const children = inputs.map(({ name, input }) =>
      Bun.spawn([process.execPath, "-e", script, "--", JSON.stringify({ project, go, actor: actor(name), input, connected: connections().sessions })], { stdout: "pipe", stderr: "inherit" }),
    );
    const outputs = children.map((child) => {
      const lines: string[] = [];
      let ready = () => {};
      const isReady = new Promise<void>((resolve) => (ready = resolve));
      const done = (async () => {
        const decoder = new TextDecoder();
        let text = "";
        for await (const part of child.stdout) {
          text += decoder.decode(part, { stream: true });
          if (text.includes("ready\n")) ready();
        }
        lines.push(...text.trim().split("\n"));
        ready();
        return lines.at(-1)!;
      })();
      return { isReady, done };
    });
    await Promise.all(outputs.map(({ isReady }) => isReady));
    writeFileSync(go, "");
    return (await Promise.all(outputs.map(({ done }) => done))).map((line) => JSON.parse(line));
  }

  test("two requests to one session each keep a route of their own and send once", async () => {
    const input = { action: "request", text: "Run the export tests", to: ids.b };
    const answers = await atOnce([{ name: "a", input }, { name: "c", input }]);
    expect(answers).toMatchObject([{ answer: { botob: "accepted" }, sent: 1, woken: 0 }, { answer: { botob: "accepted" }, sent: 1, woken: 0 }]);
    const [first, second] = answers.map(({ answer }) => store.messageRoutes.get(answer!.id)!);
    expect([first!.outcome, second!.outcome]).toEqual(["accepted", "accepted"]);
    expect(first!.messageId).not.toBe(second!.messageId);
    expect(told("b")).toHaveLength(2);
  });

  test("two claims of a routed request leave it with one of them, and send nothing", async () => {
    const { id } = request();
    connected = ["a", "c", "d"];
    const d = store.openSession({ host: "host-a", hostSessionId: "d", role: "planner" });
    ids = { ...ids, a: d };
    const answers = await atOnce([{ name: "a", input: { action: "claim", message: id } }, { name: "c", input: { action: "claim", message: id } }]);
    expect(answers.filter(({ answer }) => answer?.state === "working")).toHaveLength(1);
    expect(answers.find(({ refused }) => refused !== undefined)!.refused).toContain("is claimed by");
    expect(answers.map(({ sent }) => sent)).toEqual([0, 0]);
    expect([d, ids.c]).toContain(store.messages.get(id)!.heldBy!);
    expect(store.messageRoutes.get(id)!.outcome).toBe("accepted");
  });
});

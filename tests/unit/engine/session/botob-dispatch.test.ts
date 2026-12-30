import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { OPERATIONS } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { type ActAnswer, botobWakeEvidence, type BotobSender, type BotobService, type BotobServiceProvider, dispatchBotobWakes, endUserNotice, reconcileBotobWakes, sendUserNotice, takeMessages, type ThreadAnswer, wakeAllFor, wakeFor } from "../../../../src/engine/session/index.ts";
import { writeSetting } from "../../../../src/engine/workspace/index.ts";
import { openCopiedProjectStore, openedStore } from "../../../lib/record.ts";
import { connectionsOf } from "./connections-fixtures.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const NAMES = ["sender", "first", "second", "unbound"] as const;
type Name = (typeof NAMES)[number];

let project: string;
let store: Store;
let ids: Record<Name, string>;
let connected: readonly string[];
let legacy: string[];
let providerCalls: string[];
let notifications: Parameters<BotobService["notify"]>[];
let receipts: Parameters<BotobService["receipt"]>[];
let notify: BotobService["notify"];
let receipt: BotobService["receipt"];

const signs = { connections: () => connectionsOf(connected) };
const wakers = () => (hostSessionId: string) => void legacy.push(hostSessionId);
const actor = (name: Name): Actor => ({ kind: "agent", role: "planner", host: "host-a", session: ids[name] });
const reopen = (): Store => openedStore(openCopiedProjectStore(project));
const allow = (settings = { enabled: true, deliver_requests: true }) => writeSetting(store, HUMAN, "botob", settings);
const nameOf = (name: Name) => "bound-" + name;
const refOf = (name: Name) => "reference-" + name;

function bind(name: Name, overrides: { name?: string; bindingRef?: string; scope?: string; verifiedAt?: string } = {}): void {
  expect(store.botobDelivery.saveBinding({
    sessionId: ids[name], hostSessionId: name, name: nameOf(name), bindingRef: refOf(name), scope: project,
    verifiedAt: "2026-12-30T10:00:00.000Z", ...overrides,
  })).toBe(true);
}

const service: BotobService = {
  notify: (...args) => (notifications.push(args), notify(...args)),
  receipt: (...args) => (receipts.push(args), receipt(...args)),
};
const provider: BotobServiceProvider = (scope) => (providerCalls.push(scope), service);
const oldBotob: BotobSender = {
  attended: true, startNamed: false, otherHostSession: false,
  client: {
    ready: () => { throw new Error("legacy ready called"); },
    holds: () => (legacy.push("old binding"), true),
    send: () => (legacy.push("old alias"), "accepted"),
  },
};

function call<T = ActAnswer>(name: Name, input: Record<string, unknown>, botobService = provider): T {
  return OPERATIONS.session_message.run(store, actor(name), input, {
    projectDir: project, connections: signs.connections, sessionWakers: wakers, botobService, botob: oldBotob,
  }) as T;
}

const request = (to: Name, selectedProvider = provider) => call("sender", {
  action: "request", to: ids[to], text: "Read the private TMB request",
}, selectedProvider);

const broadcast = (selectedProvider = provider) => sendUserNotice(
  store, HUMAN, signs, "Read the private TMB Broadcast", undefined, { projectDir: project, provider: selectedProvider },
);
const dispatch = (id: string, selectedProvider = provider) => dispatchBotobWakes(store, id, project, signs, selectedProvider);
const wakeBroadcast = (id: string) => wakeAllFor(store, project, id, signs, wakers);

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-dispatch-")));
  store = reopen();
  ids = Object.fromEntries(NAMES.map((hostSessionId) => [hostSessionId, store.openSession({ host: "host-a", hostSessionId, role: "planner" })])) as Record<Name, string>;
  connected = NAMES;
  [legacy, providerCalls, notifications, receipts] = [[], [], [], []];
  notify = (_, targets) => targets.map(({ name }) => ({ recipient: name, status: "queued", delivery: "waiting_for_idle" }));
  receipt = (_, targets) => targets.map((recipient) => ({ recipient, status: "recorded", delivery: "host_accepted" }));
  allow();
  for (const name of ["sender", "first", "second"] as const) bind(name);
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

test("a directed request commits its binding and TMB content before submitting the wake exactly once", () => {
  const submit = notify;
  notify = (key, targets) => {
    const view = reopen();
    try {
      expect(view.messages.get(key)).toMatchObject({ body: "Read the private TMB request", state: "submitted", heldBy: null });
      expect(view.botobDelivery.routesForMessage(key)).toMatchObject([
        { sessionId: ids.first, bindingRef: refOf("first"), claimedAt: expect.any(String), enqueue: null },
      ]);
    } finally {
      view.close();
    }
    expect(dispatch(key)).toMatchObject([{ dispatchClaimed: true, enqueue: "unknown" }]);
    return submit(key, targets);
  };
  const sent = request("first");
  expect(notifications).toEqual([[sent.id, [{ name: nameOf("first"), bindingRef: refOf("first") }]]]);
  expect(sent.botob_delivery).toEqual([{
    sessionId: ids.first, transport: "botob", dispatchClaimed: true, enqueue: "queued", delivery: "waiting_for_idle",
  }]);
  expect(JSON.stringify(sent)).not.toContain(refOf("first"));
  expect(sent.read_by).toEqual([]);
  wakeFor(store, project, sent.id, ids.sender, signs, wakers);
  expect(legacy).toEqual([]);
  expect(takeMessages(store, ids.first)).toContain("Read the private TMB request");
  expect(call<ThreadAnswer>("first", { action: "list", thread: sent.id }).messages[0]?.botob_delivery).toEqual(sent.botob_delivery);
});

test("Broadcast persists one route per bound recipient and legacy wakes only the unselected recipient", () => {
  const sent = broadcast();
  expect(store.botobDelivery.routesForMessage(sent.id).map(({ sessionId, eventKey }) => [sessionId, eventKey])).toEqual(
    [ids.first, ids.second, ids.sender].sort().map((id) => [id, sent.id]),
  );
  notify = (_, targets) => targets.map(({ name }) => name === nameOf("first")
    ? { recipient: name, status: "target_changed" }
    : { recipient: name, status: "duplicate", delivery: "host_written" });
  const evidence = dispatch(sent.id);
  wakeBroadcast(sent.id);
  expect(legacy).toEqual(["unbound"]);
  expect(notifications).toHaveLength(1);
  expect(evidence.find(({ sessionId }) => sessionId === ids.first)).toMatchObject({ enqueue: "target_changed", delivery: null });
  expect(evidence.find(({ sessionId }) => sessionId === ids.second)).toMatchObject({ enqueue: "duplicate", delivery: "host_written" });
  expect(store.deliveries.ofMessage(sent.id).map(({ sessionId }) => sessionId).sort()).toEqual(Object.values(ids).sort());
  expect(() => sendUserNotice(store, actor("sender"), signs, "x", undefined, { projectDir: project, provider })).toThrow("only the user");
});

test("missing managed provider or an unverified sender/recipient uses TMB's wake without the previous BoToB client", () => {
  const folder = path.join(store.folder, "botob");
  mkdirSync(folder);
  const verifiedAt = "2026-12-30T10:00:00.000Z";
  for (const name of ["sender", "first"] as const) {
    writeFileSync(path.join(folder, ids[name] + ".json"), JSON.stringify({ asked_at: verifiedAt, checks: 1, proven_at: verifiedAt }));
  }
  const unavailable: BotobServiceProvider = () => undefined;
  expect(request("first", unavailable).botob_delivery).toBeUndefined();
  expect(request("unbound").botob_delivery).toBeUndefined();
  expect(store.botobDelivery.removeBinding(ids.sender, refOf("sender"))).toBe(true);
  expect(request("second").botob_delivery).toBeUndefined();
  expect(providerCalls).toEqual([]);
  expect(legacy).toEqual(["first", "unbound", "second"]);
  expect(notifications).toEqual([]);
});

test("disabled projects, passive notices and requests to all never resolve the service", () => {
  call("sender", { action: "notice", text: "Only a passive notice" });
  expect(legacy).toEqual([]);
  call("sender", { action: "request", text: "One planner should hear this" });
  expect(legacy).toHaveLength(1);
  legacy = [];
  allow({ enabled: false, deliver_requests: true });
  expect(request("first").botob_delivery).toBeUndefined();
  const sent = broadcast();
  expect(dispatch(sent.id)).toEqual([]);
  wakeBroadcast(sent.id);
  reconcileBotobWakes(store, project, signs, provider);
  expect(providerCalls).toEqual([]);
  expect(notifications).toEqual([]);
  expect(receipts).toEqual([]);
  expect(legacy.sort()).toEqual([...NAMES, "first"].sort());
});

test("mismatched scope and closed sessions cannot enter the routing snapshot", () => {
  expect(store.botobDelivery.removeBinding(ids.first, refOf("first"))).toBe(true);
  bind("first", { scope: path.dirname(project) });
  connected = ["sender", "first", "unbound"];
  const sent = broadcast();
  expect(dispatch(sent.id).map(({ sessionId }) => sessionId)).toEqual([ids.sender]);
  wakeBroadcast(sent.id);
  expect(legacy.sort()).toEqual(["first", "unbound"]);
});

test("target changes, withdrawal and an unread check between commit and dispatch suppress service and legacy wakes", () => {
  const sent = broadcast();
  expect(store.botobDelivery.removeBinding(ids.first, refOf("first"))).toBe(true);
  bind("first", { bindingRef: "replaced", verifiedAt: "2026-12-31T10:00:00.000Z" });
  takeMessages(store, ids.second);
  dispatch(sent.id);
  expect(notifications[0]?.[1]).toEqual([{ name: nameOf("sender"), bindingRef: refOf("sender") }]);
  wakeBroadcast(sent.id);
  expect(legacy).toEqual(["unbound"]);
  const withdrawn = broadcast();
  endUserNotice(store, HUMAN, withdrawn.id);
  dispatch(withdrawn.id);
  wakeBroadcast(withdrawn.id);
  expect(notifications).toHaveLength(1);
  expect(legacy).toEqual(["unbound"]);
});

test("a settings change during provider resolution is rechecked before the directed dispatch claim", () => {
  let times = 0;
  const change: BotobServiceProvider = () => {
    if (++times === 2) allow({ enabled: true, deliver_requests: false });
    return service;
  };
  const sent = request("first", change);
  expect(times).toBe(2);
  expect(notifications).toEqual([]);
  expect(legacy).toEqual([]);
  expect(sent.botob_delivery).toMatchObject([{ dispatchClaimed: false, enqueue: null }]);
});

test("claiming a request before dispatch prevents the conditional wake", () => {
  let calls = 0;
  const claim: BotobServiceProvider = () => {
    if (++calls === 2) {
      const sent = store.messages.openRequests().find(({ toSession }) => toSession === ids.first)!;
      call("first", { action: "claim", message: sent.id });
    }
    return service;
  };
  const sent = request("first", claim);
  expect(store.messages.get(sent.id)?.state).toBe("working");
  expect(notifications).toEqual([]);
  expect(legacy).toEqual([]);
});

test("a later handover can wake the original recipient without resubmitting the service route", () => {
  const sent = request("first");
  call("first", { action: "hand_over", message: sent.id, to: ids.second });
  call("second", { action: "hand_over", message: sent.id, to: ids.first });
  expect(legacy).toEqual(["second", "first"]);
  expect(notifications).toHaveLength(1);
  expect(botobWakeEvidence(store, sent.id)).toEqual(sent.botob_delivery!);
});

test("a transport exception keeps the original outcome uncertain and reconciles by receipt after reopen", () => {
  notify = () => { throw new Error("the service stopped after a possible commit"); };
  const sent = request("first");
  expect(sent.botob_delivery).toMatchObject([{ dispatchClaimed: true, enqueue: "unknown", delivery: null }]);
  store.close();
  store = reopen();
  expect(dispatch(sent.id)).toEqual(sent.botob_delivery!);
  reconcileBotobWakes(store, project, signs, provider);
  expect(receipts).toEqual([[sent.id, [nameOf("first")]]]);
  expect(notifications).toHaveLength(1);
  expect(botobWakeEvidence(store, sent.id)).toMatchObject([{ enqueue: "unknown", delivery: "host_accepted" }]);
  expect(store.deliveries.untold(ids.first).map(({ messageId }) => messageId)).toContain(sent.id);
  reconcileBotobWakes(store, project, signs, provider);
  expect(receipts).toHaveLength(1);
  expect(legacy).toEqual([]);
});

test("a restart reconciles only claimed current bindings and never submits an abandoned unclaimed route", () => {
  const sent = broadcast();
  const originalFirst = store.botobDelivery.claimDispatch(sent.id, ids.first);
  const originalSecond = store.botobDelivery.claimDispatch(sent.id, ids.second);
  expect([originalFirst, originalSecond]).not.toContain(null);
  expect(store.botobDelivery.removeBinding(ids.first, refOf("first"))).toBe(true);
  bind("first", { bindingRef: "replacement", verifiedAt: "2026-12-31T10:00:00.000Z" });
  store.close();
  store = reopen();
  reconcileBotobWakes(store, project, signs, provider);
  expect(receipts).toEqual([[sent.id, [nameOf("second")]]]);
  expect(notifications).toEqual([]);
  expect(botobWakeEvidence(store, sent.id).find(({ sessionId }) => sessionId === ids.sender)).toMatchObject({ dispatchClaimed: false });
});

test("a rolled-back Broadcast leaves no record or dispatch route", () => {
  let id = "";
  expect(() => store.transaction(() => {
    id = broadcast().id;
    throw new Error("roll back the message");
  })).toThrow("roll back the message");
  expect(store.messages.get(id)).toBeNull();
  expect(botobWakeEvidence(store, id)).toEqual([]);
  expect(notifications).toEqual([]);
});

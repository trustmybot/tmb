import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import type { MessageThreadDetail } from "../../../src/dashboard/answers/index.ts";
import type { GraphReads } from "../../../src/dashboard/graph/index.ts";
import { RequestGuard, type RouteRequest } from "../../../src/dashboard/http/index.ts";
import { type PullRequestRefresher, RecordQueries } from "../../../src/dashboard/record/index.ts";
import { DashboardRoutes } from "../../../src/dashboard/routes/index.ts";
import type { Actor, BotobService, BotobServiceProvider, BotobWakeEvidence } from "../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const HOST = "127.0.0.1:7477";
const RECIPIENTS = ["first", "second", "unbound"] as const;
type Recipient = (typeof RECIPIENTS)[number];
type Handler = (req: RouteRequest) => Promise<Response>;
type BroadcastResponse = { id: string; state: string; botob_delivery?: BotobWakeEvidence[] };

let record: TestRecord;
let db: Database;
let ids: Record<Recipient, string>;
let guard: RequestGuard;
let legacy: string[];
let scopes: string[];
let notifications: Parameters<BotobService["notify"]>[];
let receipts: Parameters<BotobService["receipt"]>[];
let notify: BotobService["notify"];

const provider: BotobServiceProvider = (scope) => {
  scopes.push(scope);
  return {
    notify: (...args) => {
      notifications.push(args);
      return notify(...args);
    },
    receipt: (...args) => {
      receipts.push(args);
      return args[1].map((recipient) => ({ recipient, status: "recorded", delivery: "host_accepted" }));
    },
  };
};

function bind(recipient: Recipient, scope = record.dir, verifiedAt = "2026-12-30T10:00:00.000Z"): void {
  expect(record.store.botobDelivery.saveBinding({
    sessionId: ids[recipient],
    hostSessionId: recipient,
    verifiedAt,
    name: "alias-" + recipient,
    bindingRef: "binding-" + recipient,
    scope,
  })).toBe(true);
}

function routes(botobService?: BotobServiceProvider) {
  const queries = new RecordQueries(db);
  const sideEffects = { refresh: () => undefined, route: () => () => new Response(null) };
  const connections = () => ({
    sessions: RECIPIENTS.map((hostSessionId) => ({ host: "host-a", hostSessionId })),
    unnamed: false,
    namingHosts: ["host-a"],
  });
  return new DashboardRoutes(
    record.store, HUMAN, queries, guard, sideEffects as unknown as GraphReads, sideEffects as unknown as PullRequestRefresher,
    { projectDir: record.dir, sessionWakers: () => (hostSessionId) => void legacy.push(hostSessionId), botobService },
    undefined, connections,
  ).table(null);
}

async function send(table: ReturnType<typeof routes>, text: string): Promise<BroadcastResponse> {
  const request = Object.assign(new Request(`http://${HOST}/api/broadcasts`, {
    method: "POST",
    headers: { host: HOST, "content-type": "application/json", "x-tmb-token": guard.token },
    body: JSON.stringify({ text }),
  }), { params: {} });
  const response = await (table["/api/broadcasts"].POST as Handler)(request);
  expect(response.status).toBe(200);
  return (await response.json()) as BroadcastResponse;
}

async function threadResponse(table: ReturnType<typeof routes>, id: string): Promise<Response> {
  const request = Object.assign(new Request(`http://${HOST}/api/messages/${id}`, { headers: { host: HOST } }), { params: { id } });
  return (table["/api/messages/:id"] as Handler)(request);
}

async function thread(table: ReturnType<typeof routes>, id: string): Promise<MessageThreadDetail> {
  const response = await threadResponse(table, id);
  expect(response.status).toBe(200);
  return (await response.json()) as MessageThreadDetail;
}

beforeEach(() => {
  record = openRecord({ botob: { enabled: true, deliver_requests: true } });
  db = new Database(record.path, { readonly: true });
  guard = new RequestGuard();
  guard.listenOn(7477);
  ids = Object.fromEntries(RECIPIENTS.map((hostSessionId) => [
    hostSessionId, record.store.openSession({ host: "host-a", hostSessionId, role: "planner" }),
  ])) as Record<Recipient, string>;
  [legacy, scopes, notifications, receipts] = [[], [], [], []];
  notify = (_, targets) => targets.map(({ name }) => ({ recipient: name, status: "queued", delivery: "waiting_for_idle" }));
  bind("first");
  bind("second");
});

afterEach(() => {
  db.close();
  record.close();
});

test("a Dashboard Broadcast submits one wake per eligible recipient after saving content, then wakes only the unrouted session", async () => {
  const reply = notify;
  notify = (eventKey, targets) => {
    const result = db.query("SELECT body FROM messages WHERE id = ?").get(eventKey);
    expect(result).toEqual({ body: "Keep the human Broadcast in TMB" });
    expect(legacy).toEqual([]);
    return reply(eventKey, targets);
  };
  const table = routes(provider);
  const sent = await send(table, "Keep the human Broadcast in TMB");
  expect(sent.state).toBe("active");
  expect(notifications).toEqual([[sent.id, [
    { name: "alias-first", bindingRef: "binding-first" },
    { name: "alias-second", bindingRef: "binding-second" },
  ]]]);
  expect(scopes.every((scope) => scope === record.dir)).toBe(true);
  expect(legacy).toEqual(["unbound"]);
  expect(sent.botob_delivery).toEqual([ids.first, ids.second].map((sessionId) => ({
    sessionId, transport: "botob", dispatchClaimed: true, enqueue: "queued", delivery: "waiting_for_idle",
  })));
  expect(JSON.stringify(sent)).not.toMatch(/alias-|binding-/);
  const detail = await thread(table, sent.id);
  expect(detail.messages[0]?.read_by).toEqual([]);
  expect(detail.messages[0]?.unread_by).toHaveLength(3);
});

test("thread reads reconcile uncertain dispatch without re-submission or legacy fallback", async () => {
  notify = () => { throw new Error("submission outcome unknown"); };
  const table = routes(provider);
  const unrelated = await send(table, "Unrelated thread with pending receipts");
  const ordinary = await send(routes(), "Ordinary TMB thread");
  legacy.length = 0;
  const sent = await send(table, "Read receipts for this Broadcast");
  expect(sent.botob_delivery?.map(({ enqueue, delivery }) => [enqueue, delivery])).toEqual([
    ["unknown", null], ["unknown", null],
  ]);
  expect((await threadResponse(table, "unrecorded")).status).toBe(404);
  expect((await thread(table, ordinary.id)).messages[0]).not.toHaveProperty("botob_delivery");
  expect(receipts).toEqual([]);
  const firstRead = (await thread(table, sent.id)).messages[0]!;
  expect(firstRead.botob_delivery).toEqual(sent.botob_delivery!.map((entry) => ({ ...entry, delivery: "host_accepted" })));
  expect(firstRead.read_by).toEqual([]);
  expect(JSON.stringify(firstRead)).not.toMatch(/alias-|binding-/);
  expect((await thread(table, sent.id)).messages[0]?.botob_delivery).toEqual(firstRead.botob_delivery);
  expect(notifications).toHaveLength(2);
  expect(receipts).toEqual([[sent.id, ["alias-first", "alias-second"]]]);
  expect(record.store.botobDelivery.routesForMessage(unrelated.id).every(({ delivery }) => delivery === null)).toBe(true);
  expect(legacy).toEqual(["unbound"]);
});

test.each([
  { enabled: false, deliver_requests: false },
  { enabled: true, deliver_requests: false },
])("Broadcast and thread reads make zero BoToB calls with %o", async (setting) => {
  const table = routes(provider);
  const prior = await send(table, "A pending Broadcast");
  record.set("botob", setting);
  scopes.length = 0;
  notifications.length = 0;
  legacy.length = 0;
  const sent = await send(table, "An ordinary Broadcast");
  expect(sent).not.toHaveProperty("botob_delivery");
  expect(await thread(table, prior.id)).toMatchObject({ messages: [{ botob_delivery: prior.botob_delivery }] });
  expect([scopes, notifications, receipts]).toEqual([[], [], []]);
  expect(legacy.sort()).toEqual([...RECIPIENTS].sort());
});

test("a binding from another project does not qualify for a BoToB wake", async () => {
  bind("second", record.dir + "-elsewhere", "2026-12-30T10:01:00.000Z");
  const sent = await send(routes(provider), "This project only");
  expect(notifications).toEqual([[sent.id, [{ name: "alias-first", bindingRef: "binding-first" }]]]);
  expect(legacy.sort()).toEqual(["second", "unbound"]);
  expect(sent.botob_delivery?.map(({ sessionId }) => sessionId)).toEqual([ids.first]);
});

test("a Dashboard Broadcast can use bindings consumed during recipient selection", async () => {
  for (const recipient of ["first", "second"] as const) {
    expect(record.store.botobDelivery.removeBinding(ids[recipient], "binding-" + recipient)).toBe(true);
  }
  const consumed: string[] = [];
  const enrollingProvider: BotobServiceProvider = Object.assign(provider.bind(null), {
    consumeEnrollment: (_store: typeof record.store, { hostSessionId }: { hostSessionId: string }, scope: string) => {
      consumed.push(hostSessionId);
      if (hostSessionId === "first" || hostSessionId === "second") bind(hostSessionId, scope);
    },
  });
  const sent = await send(routes(enrollingProvider), "First Broadcast after enrollment");
  expect(consumed).toEqual([...RECIPIENTS]);
  expect(sent.botob_delivery?.map(({ sessionId }) => sessionId)).toEqual([ids.first, ids.second]);
  expect(notifications).toHaveLength(1);
  expect(legacy).toEqual(["unbound"]);
});

// A comment's wake through BoToB: who is picked stays wakeForComments' choice, and a stand-in service takes the sends. No test runs btb.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { OPERATIONS } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { type BotobService, type BotobServiceProvider, routeOutsideChanges, takeOutsideChanges, wakeForComments, type WokenFor } from "../../../../src/engine/session/index.ts";
import { reconcileCommentWakes } from "../../../../src/engine/session/botob-comment-wakes.ts";
import { plannerSessionsNow } from "../../../../src/engine/session/open-sessions.ts";
import { WAKE_NEXT_AFTER_MS } from "../../../../src/engine/session/wake.ts";
import { configFilePath, writeSetting } from "../../../../src/engine/workspace/index.ts";
import { openCopiedProjectStore, openedStore } from "../../../lib/record.ts";
import { bindSession, nameOf, refOf } from "./botob-fixtures.ts";
import { connectionsOf } from "./connections-fixtures.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/trustmybot/tmb";
const SECRET = "the secret words";
/** By when each was active last, the latest last. */
const NAMES = ["unbound", "first", "second"] as const;
type Name = (typeof NAMES)[number];

let project: string;
let store: Store;
let ids: Record<Name, string>;
let issueId: string;
let connected: readonly string[];
let own: string[];
let sends: Parameters<BotobService["notify"]>[];
let receipts: Parameters<BotobService["receipt"]>[];
let reserved: number;
let released: number;
let notify: BotobService["notify"];
let receipt: BotobService["receipt"];
let woken: WokenFor;

const signs = { connections: () => connectionsOf(connected) };
const wakers = () => (hostSessionId: string) => void own.push(hostSessionId);
const actor = (name: Name): Actor => ({ kind: "agent", role: "planner", host: "host-a", session: ids[name] });
const reopen = (): Store => openedStore(openCopiedProjectStore(project));
const allow = (settings: { enabled?: boolean; deliver_requests?: boolean } = { enabled: true, deliver_requests: true }) => writeSetting(store, HUMAN, "botob", settings);
const sendTo = (event: string, name: Name): (typeof sends)[number] => [event, [{ name: nameOf(name), bindingRef: refOf(name) }]];

const bind = (name: Name, overrides?: Parameters<typeof bindSession>[4]): void => bindSession(store, ids[name], name, project, overrides);

const service: BotobService = {
  notify: (...args) => (sends.push(args), notify(...args)),
  receipt: (...args) => (receipts.push(args), receipt(...args)),
};
function providerOf(changes: Partial<BotobServiceProvider> = {}): BotobServiceProvider {
  return Object.assign(() => service, {
    reserveWriter: () => (reserved++, { service, release: () => void released++ }),
    receiptLookup: () => service,
    ...changes,
  });
}

let written = 0;
/** A new comment by a listed login that mentions the account; returns the id of its event. */
function comment(body = `@zax ${SECRET}`): string {
  const at = new Date().toISOString();
  const id = store.mirror.createMirrored(SYNCER, "comment", {
    issue_id: issueId, kind: "comment", body, mentioned: true, remote: REMOTE, remote_id: `C${++written}`, remote_author: "octo", author_association: "MEMBER", remote_created_at: at, remote_updated_at: at,
  });
  return store.history(id)[0]!.id;
}

const later = (ms: number): Date => new Date(Date.now() + ms);
const check = ({ provider = providerOf(), now = new Date(), on = store, memory = woken }: { provider?: BotobServiceProvider | null; now?: Date; on?: Store; memory?: WokenFor } = {}): void =>
  wakeForComments(on, project, memory, now, signs, wakers, provider ?? undefined);
const routesOf = (event: string) => store.botobDelivery.comments.routesFor(event);
const isUntold = (name: Name, event: string): boolean => store.deliveries.untold(ids[name]).some(({ eventId }) => eventId === event);

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-comment-")));
  store = reopen();
  writeSetting(store, HUMAN, "account", "zax");
  writeSetting(store, HUMAN, "wake_from", ["octo"]);
  allow();
  issueId = store.createIssue(HUMAN, { title: "Import" });
  ids = {} as Record<Name, string>;
  for (const name of NAMES) {
    ids[name] = store.openSession({ host: "host-a", hostSessionId: name, role: "planner" });
    Bun.sleepSync(2);
  }
  for (const name of NAMES) {
    store.appendComment(actor(name), { issueId: store.createIssue(actor(name), { title: `Own ${name}` }), kind: "note", body: "Mine" });
    Bun.sleepSync(2);
  }
  connected = NAMES;
  routeOutsideChanges(store, ids.unbound, signs);
  [own, sends, receipts, reserved, released, woken] = [[], [], [], 0, 0, new Map()];
  notify = (_, targets) => targets.map(({ name }) => ({ recipient: name, status: "queued", delivery: "waiting_for_idle" }));
  receipt = (_, targets) => targets.map((recipient) => ({ recipient, status: "recorded", delivery: "host_accepted" }));
  for (const name of ["first", "second"] as const) bind(name);
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

test("the route is stored and claimed before one send, which holds only the key, the name and the binding reference", () => {
  const event = comment();
  const submit = notify;
  notify = (key, targets) => {
    const view = reopen();
    try {
      expect(view.botobDelivery.comments.routesFor(key)).toMatchObject([{ sessionId: ids.second, bindingRef: refOf("second"), claimedAt: expect.any(String), enqueue: null }]);
    } finally {
      view.close();
    }
    return submit(key, targets);
  };
  check();
  check();
  expect(sends).toEqual([sendTo(event, "second")]);
  expect(JSON.stringify(sends)).not.toContain("secret");
  expect(own).toEqual([]);
  expect(routesOf(event)).toMatchObject([{ enqueue: "queued", scope: project }]);
  expect(isUntold("second", event)).toBe(true);
  expect(store.messages.ofChange(event)).toBeNull();
  expect(takeOutsideChanges(store, ids.second)).toContain(SECRET);
  expect(released).toBe(reserved);
});

const UNAVAILABLE: [string, () => void, Partial<BotobServiceProvider> | null][] = [
  ["off", () => allow({ enabled: false, deliver_requests: true }), {}],
  ["without delivery", () => allow({ enabled: true, deliver_requests: false }), {}],
  ["without deliver_requests", () => allow({ enabled: true }), {}],
  ["with an empty table", () => allow({}), {}],
  ["with no provider", () => undefined, null],
  ["busy or unavailable", () => undefined, { reserveWriter: () => undefined }],
  ["failing at the reservation", () => undefined, { reserveWriter: () => { throw new Error("no lock"); } }],
  ["failing at the enrollment", () => undefined, { consumeEnrollment: () => { throw new Error("no enrollment"); } }],
];
test.each(UNAVAILABLE)("with BoToB %s the session is woken its host's own way and no route is written", (_, prepare, changes) => {
  prepare();
  const event = comment();
  check({ provider: changes === null ? null : providerOf(changes) });
  expect(own).toEqual(["second"]);
  expect(sends).toEqual([]);
  expect(routesOf(event)).toEqual([]);
  expect(released).toBe(reserved);
});

test("with enabled left out and deliver_requests on, the wake goes through BoToB", () => {
  allow({ deliver_requests: true });
  const event = comment();
  check();
  expect(sends).toEqual([sendTo(event, "second")]);
  expect(own).toEqual([]);
});

test("a config file that goes missing during the check leaves the wake to the host's own way, with no BoToB call", () => {
  const event = comment();
  const enrollments: string[] = [];
  const connections = () => (rmSync(configFilePath(store.folder), { force: true }), signs.connections());
  wakeForComments(store, project, woken, new Date(), { connections }, wakers, providerOf({ consumeEnrollment: (_, { id }) => void enrollments.push(id) }));
  expect(own).toEqual(["second"]);
  expect([sends, receipts, enrollments, reserved]).toEqual([[], [], [], 0]);
  expect(routesOf(event)).toEqual([]);
});

test("with the config file missing no comment wakes anyone, as wake_from is unset with it", () => {
  const event = comment();
  rmSync(configFilePath(store.folder));
  check();
  expect([sends, receipts, own, reserved]).toEqual([[], [], [], 0]);
  expect(routesOf(event)).toEqual([]);
});

test("the writer is reserved only for a pick that goes through BoToB", () => {
  connected = ["unbound"];
  comment();
  check();
  expect(own).toEqual(["unbound"]);
  expect(reserved).toBe(0);
});

test("of the sessions a comment names, the bound go through BoToB and the unbound their host's own way", () => {
  for (const name of NAMES) store.sessions.setName(HUMAN, ids[name], `name-${name}`, "user");
  const event = comment("bro:name-unbound and bro:name-first");
  check();
  expect(own).toEqual(["unbound"]);
  expect(sends).toEqual([sendTo(event, "first")]);
});

test("a bound session whose host has no way of its own can be woken", () => {
  const event = comment();
  wakeForComments(store, project, woken, new Date(), signs, undefined, providerOf());
  expect(sends).toEqual([sendTo(event, "second")]);
});

test("the enrollment is consumed before the binding is judged", () => {
  store.botobDelivery.removeBinding(ids.second, refOf("second"));
  const event = comment();
  check({ provider: providerOf({ consumeEnrollment: (_, session) => void (session.id === ids.second && bind("second")) }) });
  expect(sends).toEqual([sendTo(event, "second")]);
});

test.each([
  ["another project's scope", () => bind("second", { scope: "/another/project", verifiedAt: "2026-12-30T11:00:00.000Z" })],
  ["the name of another bound session", () => bind("second", { name: nameOf("first"), verifiedAt: "2026-12-30T11:00:00.000Z" })],
])("a binding with %s gets no send", (_, change) => {
  change();
  const event = comment();
  check();
  expect(sends).toEqual([]);
  expect(own).toEqual(["second"]);
  expect(routesOf(event)).toEqual([]);
});

test("what changes while the writer is reserved is read again before the send", () => {
  const reservingAfter = (change: () => void) => providerOf({ reserveWriter: () => (change(), { service, release: () => undefined }) });
  const rebound = comment();
  check({ provider: reservingAfter(() => bind("second", { bindingRef: "new-reference", verifiedAt: "2026-12-30T11:00:00.000Z" })) });
  expect(sends).toEqual([[rebound, [{ name: nameOf("second"), bindingRef: "new-reference" }]]]);

  takeOutsideChanges(store, ids.second);
  sends = [];
  const told = comment();
  check({ provider: reservingAfter(() => void takeOutsideChanges(store, ids.second)), memory: new Map() });
  const off = comment();
  check({ provider: reservingAfter(() => allow({ enabled: false, deliver_requests: false })), memory: new Map() });
  expect(sends).toEqual([]);
  expect(own).toEqual(["second"]);
  expect([...routesOf(told), ...routesOf(off)]).toEqual([]);
});

test("a session that ends while the writer is reserved gets no wake, and the next one does", () => {
  const event = comment();
  check({ provider: providerOf({ reserveWriter: () => (store.endSession("host-a", "second"), connected = ["unbound", "first"], { service, release: () => undefined }) }) });
  expect(sends).toEqual([sendTo(event, "first")]);
  expect(own).toEqual([]);
});

test.each(["not_sent", "unauthorized", "not_enrolled", "target_changed"] as const)("a wake refused as %s counts as none: another session is picked at once, and the refused one is never woken for it", (status) => {
  notify = (_, targets) => targets.map(({ name }) => (name === nameOf("second") ? { recipient: name, status } : { recipient: name, status: "queued", delivery: "queued" }));
  const event = comment();
  check();
  expect(sends).toEqual([sendTo(event, "second"), sendTo(event, "first")]);
  expect(own).toEqual([]);
  expect(isUntold("second", event)).toBe(true);
  check({ now: later(WAKE_NEXT_AFTER_MS + 1000) });
  check({ now: later(2 * WAKE_NEXT_AFTER_MS + 2000) });
  expect(sends).toHaveLength(2);
  expect(own).toEqual(["unbound"]);
});

test("an uncertain send is never sent again: it counts as a wake, and only its receipt is looked up", () => {
  notify = () => { throw new Error("timed out"); };
  const event = comment();
  check();
  expect(routesOf(event)).toMatchObject([{ enqueue: "unknown", delivery: null }]);
  receipt = () => { throw new Error("no answer"); };
  check();
  expect(routesOf(event)).toMatchObject([{ delivery: null }]);
  receipt = (_, names) => names.map((recipient) => ({ recipient, status: "recorded", delivery: "host_written" }));
  check();
  check();
  expect(receipts).toEqual([[event, [nameOf("second")]], [event, [nameOf("second")]]]);
  expect(routesOf(event)).toMatchObject([{ enqueue: "unknown", delivery: "host_written" }]);
  expect(sends).toHaveLength(1);
  expect(own).toEqual([]);
  expect(takeOutsideChanges(store, ids.second)).toContain(SECRET);
});

test("no receipt is looked up once the comment was told to the session", () => {
  const event = comment();
  check();
  store.deliveries.markTold(ids.second, [event]);
  comment();
  check();
  expect(receipts).toEqual([]);
});

test("no receipt is looked up a day after the claim", () => {
  const event = comment();
  check();
  const claimedAt = Date.parse(routesOf(event)[0]!.claimedAt!);
  const DAY = 24 * 60 * 60_000;
  const { open } = plannerSessionsNow(store, null, signs);
  reconcileCommentWakes(store, project, open, new Date(claimedAt + DAY), providerOf());
  expect(receipts).toEqual([]);
  reconcileCommentWakes(store, project, open, new Date(claimedAt + DAY - 1), providerOf());
  expect(receipts).toHaveLength(1);
});

test("a crash between the claim and the result leaves a wake that counts and is not sent again after a restart", () => {
  const event = comment();
  routeOutsideChanges(store, ids.unbound, signs);
  const routes = store.botobDelivery.comments;
  store.transaction(() => {
    routes.addRoute(event, event, store.botobDelivery.getBinding(ids.second)!);
    routes.claimDispatch(event, ids.second);
  });
  check();
  expect(sends).toEqual([]);
  expect(own).toEqual([]);
  expect(receipts).toEqual([[event, [nameOf("second")]]]);
});

test("after a restart no further session is woken while one woken through BoToB holds the comment, and the next one is after 10 minutes", () => {
  const event = comment();
  check();
  check({ memory: new Map(), now: later(WAKE_NEXT_AFTER_MS - 5000) });
  expect(sends).toHaveLength(1);
  check({ memory: new Map(), now: later(WAKE_NEXT_AFTER_MS + 1000) });
  expect(sends).toEqual([sendTo(event, "second"), sendTo(event, "first")]);
  expect(own).toEqual([]);
});

test("a second process that checks during the send makes no second wake", () => {
  const event = comment();
  const submit = notify;
  notify = (key, targets) => {
    const other = reopen();
    try {
      check({ on: other, memory: new Map(), provider: providerOf() });
      check({ on: other, memory: new Map(), provider: providerOf({ reserveWriter: () => undefined }) });
    } finally {
      other.close();
    }
    return submit(key, targets);
  };
  check();
  expect(sends).toEqual([sendTo(event, "second")]);
  expect(own).toEqual([]);
});

test("a second process that wrote the route while this one reserved the writer keeps it from a send", () => {
  const event = comment();
  const provider = providerOf({
    reserveWriter: () => {
      const other = reopen();
      try {
        check({ on: other, memory: new Map(), provider: providerOf() });
      } finally {
        other.close();
      }
      return { service, release: () => undefined };
    },
  });
  check({ provider });
  expect(sends).toEqual([sendTo(event, "second")]);
  expect(own).toEqual([]);
});

test("a claim of the comment by a session leaves nobody to wake", () => {
  const event = comment();
  routeOutsideChanges(store, ids.unbound, signs);
  OPERATIONS.session_message.run(store, actor("first"), { action: "claim", change: event }, { projectDir: project, connections: signs.connections });
  check();
  expect([sends, own]).toEqual([[], []]);
});

test("turning BoToB off keeps the routes, sends nothing again and wakes for new comments the old way", () => {
  const event = comment();
  check();
  const kept = routesOf(event);
  allow({ enabled: false, deliver_requests: true });
  check({ memory: new Map(), now: later(1000) });
  expect(own).toEqual([]);
  takeOutsideChanges(store, ids.second);
  const next = comment();
  check({ memory: new Map() });
  expect(own).toEqual(["second"]);
  expect(sends).toHaveLength(1);
  expect(routesOf(event)).toEqual(kept);
  expect(routesOf(next)).toEqual([]);
  expect(isUntold("second", next)).toBe(true);
});

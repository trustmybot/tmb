import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { managedBotobProvider } from "../../../src/cli/program/botob-provider.ts";
import { botobServiceIdentity, type BotobRuntime } from "../../../src/cli/program/botob-runtime.ts";
import type { BotobService } from "../../../src/engine/index.ts";
import type { BotobServiceOptions } from "../../../src/cli/program/botob-service.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const bindingRef = "0".repeat(32);
const credential = "1".repeat(32);
const buildId = "2".repeat(40);
const settings = { enabled: true, deliver_requests: true };

let scratch: string;
let project: TestRecord;
let managedDir: string;
let executable: string;
let credentialFile: string;
let observed: BotobRuntime;
let probes: unknown[];
let launches: BotobServiceOptions[];
let notifications: Parameters<BotobService["notify"]>[];
let resumptions: BotobServiceOptions[];
let resume: () => void;
let receipts: Parameters<BotobService["receipt"]>[];
let enqueue: BotobService["notify"];

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-provider-")));
  project = openRecord({ host_roles: { codex: "planner" }, botob: settings });
  managedDir = path.join(scratch, "botob-releases");
  mkdirSync(managedDir, { mode: 0o700 });
  mkdirSync(path.join(managedDir, "services"), { mode: 0o700 });
  credentialFile = botobServiceIdentity(managedDir, project.dir, path.join(scratch, ".btb"))!.credentialFile;
  writeFileSync(credentialFile, credential, { mode: 0o600 });
  executable = path.join(managedDir, "published", "btb");
  observed = { status: "ready", integrationNoMigrate: true, managedDir, executable, version: "0.1.0-dev.22.gh22", buildId, supportedSchema: 14, storeSchema: 14, server: { state: "absent" } };
  [probes, launches, notifications, receipts] = [[], [], [], []];
  [resumptions, resume] = [[], () => undefined];
  enqueue = (_, targets) => targets.map(({ name }) => ({ recipient: name, status: "unknown" }));
});

afterEach(() => {
  project.close();
  rmSync(scratch, { recursive: true, force: true });
});

function provider(overrides: NodeJS.ProcessEnv = {}, installedDev = true) {
  const service = (options: BotobServiceOptions): BotobService => {
    launches.push(options);
    return {
      notify: (...args) => (notifications.push(args), enqueue(...args)),
      receipt: (...args) => (receipts.push(args), args[1].map(recipient => ({ recipient, status: "recorded", delivery: "host_accepted" }))),
    };
  };
  return managedBotobProvider({
    projectDir: project.dir, stateDir: scratch, installedDev,
    env: { HOME: scratch, PATH: "/stale", ...overrides },
  }, {
    inspect: (input) => (probes.push(input), observed),
    service,
    receiptLookup: options => ({ receipt: service(options).receipt }),
    resume: (options) => (resumptions.push(options), resume()),
  });
}

test("source, unattended, role and local starts cannot create a provider", () => {
  expect(provider({}, false)).toBeUndefined();
  expect(provider({ TMB_UNATTENDED: "1" })).toBeUndefined();
  expect(provider({ TMB_START_ID: "role" })).toBeUndefined();
  expect(provider({ TMB_START_ID: "" })).toBeUndefined();
  expect(provider({ TMB_START_FUTURE_ROLE: "" })).toBeUndefined();
  expect(provider({ TMB_LOCAL_MODEL: "local" })).toBeUndefined();
  expect(probes).toEqual([]);
});

test("checks scope and credential before probing and ignores managed install opt-out for existing integration", () => {
  const userStore = path.join(scratch, "exact-btb-home");
  const localCredential = botobServiceIdentity(managedDir, project.dir, userStore)!.credentialFile;
  writeFileSync(localCredential, credential, { mode: 0o600 });
  const resolve = provider({ TMB_NO_BOTOB_INSTALL: "1", BTB_HOME: userStore })!;
  expect(probes).toEqual([]);
  expect(resolve(scratch)).toBeUndefined();
  chmodSync(localCredential, 0o644);
  expect(resolve(project.dir)).toBeUndefined();
  unlinkSync(localCredential);
  expect(resolve(project.dir)).toBeUndefined();
  expect(probes).toEqual([]);
  writeFileSync(localCredential, credential, { mode: 0o600 });
  const qualified = resolve(project.dir)!;
  expect(qualified).toBeDefined();
  qualified.receipt("event", ["first"]);
  expect(probes).toEqual(Array(2).fill({ enabled: true, stateDir: scratch, home: scratch, botobHome: userStore }));
  expect(launches).toEqual([expect.objectContaining({ executable, credentialFile: localCredential, scope: project.dir, home: scratch, botobHome: userStore })]);
});

test("uses each store’s own credential, and has no service before approval",  () => {
  const otherStore = path.join(scratch, "other-store");
  mkdirSync(otherStore, { mode: 0o700 });
  expect(provider({ BTB_HOME: otherStore })!(project.dir)).toBeUndefined();
  expect(probes).toEqual([]);

  const otherCredential = botobServiceIdentity(managedDir, project.dir, otherStore)!.credentialFile;
  writeFileSync(otherCredential, "2".repeat(32), { mode: 0o600 });
  const other = provider({ BTB_HOME: otherStore })!(project.dir)!;
  other.receipt("event", ["first"]);
  const original = provider()!(project.dir)!;
  original.receipt("event", ["first"]);
  expect(launches.map(call => [call.botobHome, call.credentialFile])).toEqual([
    [otherStore, otherCredential],
    [path.join(scratch, ".btb"), credentialFile],
  ]);
});

test("requalifies runtime before an operation and never uses a stale adapter", () => {
  const managed = provider()!(project.dir)!;
  observed = { status: "blocked", reason: "Server differs" };
  expect(managed.notify("event", [{ name: "first", bindingRef }])).toEqual([{ recipient: "first", status: "not_sent" }]);
  expect(managed.receipt("event", ["first"])).toEqual([{ recipient: "first", status: "unknown" }]);
  expect(notifications).toEqual([]);
  expect(receipts).toEqual([]);
});

test.each([
  ["executable", "/staged/other/btb"],
  ["version", "0.1.0-dev.23.gh23"],
  ["buildId", "3".repeat(40)],
] as const)("declines both notifications when the selected %s changes after qualification", (field, value) => {
  const resolve = provider()!;
  const managed = resolve(project.dir)!;
  if (observed.status !== "ready") throw new Error("Expected fixture runtime");
  observed = { ...observed, [field]: value };

  const targets = [{ name: "first", bindingRef }, { name: "second", bindingRef }];
  expect(managed.notify("event", targets)).toEqual([
    { recipient: "first", status: "not_sent" },
    { recipient: "second", status: "not_sent" },
  ]);
  expect(probes).toHaveLength(2);
  expect(launches).toEqual([]);
  expect(notifications).toEqual([]);

  expect(resolve.receiptLookup!(project.dir)!.receipt("event", ["first"])).toEqual([
    { recipient: "first", status: "recorded", delivery: "host_accepted" },
  ]);
  expect(receipts).toEqual([["event", ["first"]]]);
  expect(launches).toEqual([expect.objectContaining({ executable: observed.executable })]);
  expect(notifications).toEqual([]);
});

test("submits both notifications when the verified build stays selected", () => {
  const managed = provider()!(project.dir)!;
  const targets = [{ name: "first", bindingRef }, { name: "second", bindingRef }];
  expect(managed.notify("event", targets)).toEqual([
    { recipient: "first", status: "unknown" },
    { recipient: "second", status: "unknown" },
  ]);
  expect(probes).toHaveLength(2);
  expect(launches).toEqual([expect.objectContaining({ executable })]);
  expect(notifications).toEqual([["event", targets]]);
});

test.each([["off", { enabled: false, deliver_requests: true }], ["unset", {}]])("a project with delivery %s has no service and no probe", (_, botob) => {
  project.set("botob", botob);
  const resolve = provider()!;
  expect(resolve(project.dir)).toBeUndefined();
  expect(resolve.reserveWriter!(project.dir)).toBeUndefined();
  expect(probes).toEqual([]);
});

test("a fixture without migration protection cannot plan a wake but can read receipts",  () => {
  if (observed.status !== "ready") throw new Error("Expected fixture runtime");
  observed = { ...observed, integrationNoMigrate: false };
  const gated = provider()!;
  expect(gated(project.dir)).toBeUndefined();
  expect(notifications).toEqual([]);
  expect(gated.receiptLookup!(project.dir)!.receipt("event", ["first"])).toEqual([
    { recipient: "first", status: "recorded", delivery: "host_accepted" },
  ]);
});

test("a fixture rechecks the capability before submitting a planned wake", () => {
  const managed = provider()!(project.dir)!;
  if (observed.status !== "ready") throw new Error("Expected fixture runtime");
  observed = { ...observed, integrationNoMigrate: false };
  expect(managed.notify("event", [{ name: "first", bindingRef }])).toEqual([{ recipient: "first", status: "not_sent" }]);
  expect(notifications).toEqual([]);
});

test("a service reserved with the writer lock sends under it, and its release frees the lock also after a transport error", () => {
  const lock = path.join(scratch, ".btb.tmb-writer.lock");
  enqueue = () => {
    expect(existsSync(lock)).toBe(true);
    throw new Error("transport outcome is unknown");
  };
  const reserved = provider()!.reserveWriter!(project.dir)!;
  expect(existsSync(lock)).toBe(true);
  expect(reserved.service.notify("event", [{ name: "first", bindingRef }])).toEqual([{ recipient: "first", status: "unknown" }]);
  expect(notifications).toHaveLength(1);
  reserved.release();
  expect(existsSync(lock)).toBe(false);
});

test("a busy writer lock gives no reserved service, and stays", () => {
  const lock = path.join(scratch, ".btb.tmb-writer.lock");
  mkdirSync(lock, { mode: 0o700 });
  expect(provider()!.reserveWriter!(project.dir)).toBeUndefined();
  expect({ probes, launches }).toEqual({ probes: [], launches: [] });
  expect(existsSync(lock)).toBe(true);
});

test("a busy writer lock prevents the final probe and notification", () => {
  const managed = provider()!(project.dir)!;
  const lock = path.join(scratch, ".btb.tmb-writer.lock");
  mkdirSync(lock, { mode: 0o700 });
  expect(managed.notify("event", [{ name: "first", bindingRef }])).toEqual([{ recipient: "first", status: "not_sent" }]);
  expect(probes).toHaveLength(1);
  expect(launches).toEqual([]);
  expect(existsSync(lock)).toBe(true);
});

const canResume = (changes: object = {}) => { observed = { ...observed, resumeDelivery: true, ...changes } as BotobRuntime; };

test("resumes delivery once under the writer lock, which it holds for that call alone, also when the call fails", () => {
  const lock = path.join(scratch, ".btb.tmb-writer.lock");
  canResume();
  const resolve = provider()!;
  resume = () => expect(existsSync(lock)).toBe(true);
  resolve.resumeDelivery!(project.dir);
  expect(resumptions).toEqual([expect.objectContaining({ executable, scope: project.dir, home: scratch, botobHome: path.join(scratch, ".btb") })]);
  expect(existsSync(lock)).toBe(false);
  resume = () => { throw new Error("transport error"); };
  expect(() => resolve.resumeDelivery!(project.dir)).toThrow("transport error");
  expect(existsSync(lock)).toBe(false);
  expect({ notifications, receipts }).toEqual({ notifications: [], receipts: [] });
});

test.each<[string, () => void]>([
  ["without the capability", () => canResume({ resumeDelivery: false })],
  ["that may migrate the store", () => canResume({ integrationNoMigrate: false })],
  ["with no store yet", () => canResume({ status: "empty", storeSchema: null })],
  ["that is blocked", () => { observed = { status: "blocked", reason: "Server differs" }; }],
  ["of a project with delivery off", () => { canResume(); project.set("botob", { enabled: false, deliver_requests: true }); }],
])("a runtime %s is not asked to resume delivery, and takes no lock", async (_, prepare) => {
  prepare();
  const resolve = provider()!;
  expect(await touchesHome(() => resolve.resumeDelivery!(project.dir))).toBe(false);
  expect(resumptions).toEqual([]);
});

test("a busy writer lock keeps delivery from being resumed, and stays", () => {
  const lock = path.join(scratch, ".btb.tmb-writer.lock");
  mkdirSync(lock, { mode: 0o700 });
  canResume();
  provider()!.resumeDelivery!(project.dir);
  expect(resumptions).toEqual([]);
  expect(existsSync(lock)).toBe(true);
});

test("a runtime that changes before the writer lock is held is not asked to resume delivery", () => {
  const lock = path.join(scratch, ".btb.tmb-writer.lock");
  canResume();
  const resolve = managedBotobProvider({ projectDir: project.dir, stateDir: scratch, installedDev: true, env: { HOME: scratch } }, {
    inspect: () => existsSync(lock) ? { status: "blocked", reason: "Server differs" } : observed,
    resume: options => void resumptions.push(options),
  })!;
  resolve.resumeDelivery!(project.dir);
  expect(resumptions).toEqual([]);
  expect(existsSync(lock)).toBe(false);
});

test("turning off project delivery after qualification prevents a notification", () => {
  const managed = provider()!(project.dir)!;
  project.set("botob", { enabled: false, deliver_requests: true });
  expect(managed.notify("event", [{ name: "first", bindingRef }])).toEqual([{ recipient: "first", status: "not_sent" }]);
  expect(probes).toHaveLength(1);
  expect(launches).toEqual([]);
});

/** Whether `act` made or removed anything beside the BoToB folders, as taking the writer lock does. */
async function touchesHome(act: () => unknown): Promise<boolean> {
  utimesSync(scratch, 1, 1);
  await act();
  return statSync(scratch).mtimeMs !== 1000;
}

test("a state folder set up with another BoToB folder gives no service, receipt, lock or enrollment", async () => {
  const other = path.join(scratch, "other-store");
  writeFileSync(botobServiceIdentity(managedDir, project.dir, other)!.credentialFile, credential, { mode: 0o600 });
  const resolve = provider()!;
  const managed = resolve(project.dir)!;
  probes.length = 0;
  writeFileSync(path.join(managedDir, "botob-home.json"), JSON.stringify({ botobHome: other }), { mode: 0o600 });

  const hostSessionId = "6a62b45c-2f02-4a69-b9d4-cea20c9a71c0";
  const results = path.join(managedDir, "enrollment", "results");
  mkdirSync(results, { recursive: true, mode: 0o700 });
  const pending = path.join(results, `${hostSessionId}-${createHash("sha256").update(project.dir + "\0" + path.join(scratch, ".btb")).digest("hex")}.json`);
  writeFileSync(pending, "{}", { mode: 0o600 });

  expect(await touchesHome(async () => {
    expect(resolve(project.dir)).toBeUndefined();
    expect(resolve.reserveWriter!(project.dir)).toBeUndefined();
    expect(resolve.receiptLookup!(project.dir)).toBeUndefined();
    resolve.consumeEnrollment!(project.store, { host: "codex", hostSessionId } as never, project.dir);
    expect(managed.notify("event", [{ name: "first", bindingRef }])).toEqual([{ recipient: "first", status: "not_sent" }]);
    expect(managed.receipt("event", ["first"])).toEqual([{ recipient: "first", status: "unknown" }]);
  })).toBe(false);
  expect({ probes, launches }).toEqual({ probes: [], launches: [] });
  expect(existsSync(pending)).toBe(true);
  expect(provider({ BTB_HOME: other + "/" })!(project.dir)).toBeDefined();
});

test.each<[string, () => void]>([
  ["cannot be entered", () => chmodSync(managedDir, 0)],
  ["is a file", () => { rmSync(managedDir, { recursive: true }); writeFileSync(managedDir, ""); }],
  ["is a link loop", () => { rmSync(managedDir, { recursive: true }); symlinkSync(managedDir, managedDir); }],
])("gives no service and no lock when the managed BoToB folder %s", (_name, spoil) => {
  spoil();
  try {
    const resolve = provider()!;
    expect(resolve(project.dir)).toBeUndefined();
    expect(resolve.reserveWriter!(project.dir)).toBeUndefined();
    expect({ probes, launches, notifications }).toEqual({ probes: [], launches: [], notifications: [] });
  } finally {
    if (existsSync(managedDir)) chmodSync(managedDir, 0o700);
  }
});

test.each(["", "relative"])("BTB_HOME=%j gives no service", value => {
  const resolve = provider({ BTB_HOME: value })!;
  expect(resolve(project.dir)).toBeUndefined();
  expect(resolve.reserveWriter!(project.dir)).toBeUndefined();
  expect(probes).toEqual([]);
});

test("the writer lock is not taken without the project's private credential", async () => {
  expect(await touchesHome(() => provider()!.reserveWriter!(project.dir)!.release())).toBe(true);
  probes.length = 0;
  chmodSync(credentialFile, 0o644);
  expect(await touchesHome(() => expect(provider()!.reserveWriter!(project.dir)).toBeUndefined())).toBe(false);
  unlinkSync(credentialFile);
  expect(await touchesHome(() => expect(provider()!.reserveWriter!(project.dir)).toBeUndefined())).toBe(false);
  expect(probes).toEqual([]);
});

test("a credential removed once the writer lock is held gives no service and frees the lock", () => {
  const lock = path.join(scratch, ".btb.tmb-writer.lock");
  let removed = false;
  const env: NodeJS.ProcessEnv = {
    HOME: scratch,
    get BTB_HOME() {
      if (existsSync(lock) && !removed) {
        unlinkSync(credentialFile);
        removed = true;
      }
      return path.join(scratch, ".btb");
    },
  };
  const resolve = managedBotobProvider({ projectDir: project.dir, stateDir: scratch, installedDev: true, env }, { inspect: input => (probes.push(input), observed) })!;
  expect(resolve.reserveWriter!(project.dir)).toBeUndefined();
  expect(removed).toBe(true);
  expect(probes).toEqual([]);
  expect(existsSync(lock)).toBe(false);
});

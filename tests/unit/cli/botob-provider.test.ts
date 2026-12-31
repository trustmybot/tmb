import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { acceptsCodexBotobCall, managedBotobProvider } from "../../../src/cli/program/botob-provider.ts";
import { botobServiceIdentity, type BotobRuntime } from "../../../src/cli/program/botob-runtime.ts";
import { dispatchBotobWakes, type BotobService, type OperationContext } from "../../../src/engine/index.ts";
import type { BotobServiceOptions } from "../../../src/cli/program/botob-service.ts";
import { openRecord, runTool, sendUserNotice, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const bindingRef = "0".repeat(32);
const credential = "1".repeat(32);
const buildId = "2".repeat(40);
const sessions = ["sender", "first", "second"] as const;
const settings = { enabled: true, deliver_requests: true };
const meta = (source: string, threadId = "sender") => ({
  sessionId: "sender", threadId, "x-codex-turn-metadata": { thread_source: source },
});

let scratch: string;
let project: TestRecord;
let managedDir: string;
let executable: string;
let credentialFile: string;
let ids: Record<(typeof sessions)[number], string>;
let observed: BotobRuntime;
let probes: unknown[];
let launches: BotobServiceOptions[];
let notifications: Parameters<BotobService["notify"]>[];
let receipts: Parameters<BotobService["receipt"]>[];
let woken: string[];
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
  [probes, launches, notifications, receipts, woken] = [[], [], [], [], []];
  ids = Object.fromEntries(sessions.map(hostSessionId => {
    const sessionId = project.store.openSession({ host: "codex", hostSessionId, role: "planner" });
    project.store.botobDelivery.saveBinding({ sessionId, hostSessionId, scope: project.dir, name: hostSessionId, bindingRef, verifiedAt: new Date().toISOString() });
    return [hostSessionId, sessionId];
  })) as typeof ids;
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
  });
}

const connections = () => ({ sessions: sessions.map(hostSessionId => ({ host: "codex", hostSessionId })), unnamed: false, namingHosts: ["codex"] });

function call(input: Record<string, unknown>, botobService = provider(), overrides: Partial<OperationContext> = {}, session = ids.sender) {
  return runTool("session_message", project.store, { kind: "agent", role: "planner", host: "codex", session }, input, {
    projectDir: project.dir, botobService, connections, sessionWakers: () => (id: string) => void woken.push(id), ...overrides,
  });
}

const request = () => ({ action: "request", to: ids.first, text: "private work" });

test("requires the concrete Codex chat UUID and main turn metadata on every call", () => {
  const chatId = "5dc26009-2d7d-45f6-b08b-6130dbec0311";
  const main = { ...meta("user", chatId), sessionId: chatId };
  expect(acceptsCodexBotobCall(main, chatId, chatId)).toBe(true);
  expect(acceptsCodexBotobCall({ ...main, ...meta("subagent", chatId), sessionId: chatId }, chatId)).toBe(false);
  expect(acceptsCodexBotobCall({ ...main, threadId: "aac26009-2d7d-45f6-b08b-6130dbec0311" }, chatId)).toBe(false);
  expect(acceptsCodexBotobCall(main, chatId, "other-environment")).toBe(false);
  expect(acceptsCodexBotobCall({ ...main, threadId: undefined }, chatId, chatId)).toBe(false);
  expect(acceptsCodexBotobCall(meta("user"), "sender")).toBe(false);
  expect(acceptsCodexBotobCall({ sessionId: chatId, threadId: chatId }, chatId)).toBe(false);
});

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

test("uses each store’s own credential and keeps the ordinary route before approval", async () => {
  const otherStore = path.join(scratch, "other-store");
  mkdirSync(otherStore, { mode: 0o700 });
  expect(await call(request(), provider({ BTB_HOME: otherStore }))).not.toHaveProperty("botob_delivery");
  expect(probes).toEqual([]);
  expect(notifications).toEqual([]);
  expect(woken).toEqual(["first"]);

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

test("disabled directions and unbound senders do not probe", async () => {
  project.set("botob", { enabled: false, deliver_requests: false });
  expect(await call(request())).not.toHaveProperty("botob_delivery");
  project.set("botob", settings);
  expect(project.store.botobDelivery.removeBinding(ids.sender, bindingRef)).toBe(true);
  expect(await call(request())).not.toHaveProperty("botob_delivery");
  expect(probes).toEqual([]);
  expect(notifications).toEqual([]);
});

test("preflight unavailability keeps the ordinary TMB route", async () => {
  observed = { status: "blocked", reason: "Schema differs" };
  expect(await call(request())).not.toHaveProperty("botob_delivery");
  expect(notifications).toEqual([]);
  expect(woken).toEqual(["first"]);
});

test("a fixture without migration protection cannot plan a wake but can read receipts", async () => {
  if (observed.status !== "ready") throw new Error("Expected fixture runtime");
  observed = { ...observed, integrationNoMigrate: false };
  const gated = provider()!;
  expect(await call(request(), gated)).not.toHaveProperty("botob_delivery");
  expect(woken).toEqual(["first"]);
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

test("a busy writer lock prevents the final probe and notification", () => {
  const managed = provider()!(project.dir)!;
  const lock = path.join(scratch, ".btb.tmb-writer.lock");
  mkdirSync(lock, { mode: 0o700 });
  expect(managed.notify("event", [{ name: "first", bindingRef }])).toEqual([{ recipient: "first", status: "not_sent" }]);
  expect(probes).toHaveLength(1);
  expect(launches).toEqual([]);
  expect(existsSync(lock)).toBe(true);
});

test("turning off project delivery after qualification prevents a notification", () => {
  const managed = provider()!(project.dir)!;
  project.set("botob", { enabled: false, deliver_requests: true });
  expect(managed.notify("event", [{ name: "first", bindingRef }])).toEqual([{ recipient: "first", status: "not_sent" }]);
  expect(probes).toHaveLength(1);
  expect(launches).toEqual([]);
});

function managedClientFixture() {
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const activeVersion = "0.1.0-dev.23.gh23";
  const stagedVersion = "0.1.0-dev.24.gh24";
  const botobHome = path.join(scratch, ".btb");
  const pinFile = botobHome + ".tmb-active.json";
  const trace = path.join(scratch, "client.jsonl");
  const source = path.join(scratch, "client.m");
  const binary = path.join(scratch, "fixture-client");
  writeFileSync(trace, "");
  writeFileSync(source, `
    #import <Foundation/Foundation.h>
    int main(int argc, const char **argv) {
      @autoreleasepool {
        if (argc < 2) return 1;
        NSString *command = @(argv[1]);
        NSString *folder = [@(argv[0]) stringByDeletingLastPathComponent].lastPathComponent;
        NSString *version = [folder substringToIndex:folder.length - ${arch.length + 1}];
        NSDictionary *env = NSProcessInfo.processInfo.environment;
        NSMutableDictionary *call = [@{@"command": command, @"version": version} mutableCopy];
        NSDictionary *answer;
        if ([command isEqual:@"capabilities"]) {
          NSMutableArray *capabilities = [@[@"enrollment", @"integration_enrollment", @"enrollment_binding_references",
            @"service_notifications", @"service_notification_directories", @"service_receipts"] mutableCopy];
          if ([version isEqual:@"${activeVersion}"]) [capabilities addObject:@"integration_no_migrate_v1"];
          answer = @{@"version": @1, @"result": command, @"capabilities": capabilities};
        } else if ([command isEqual:@"runtime"]) {
          answer = @{@"version": @1, @"result": command,
            @"client": @{@"version": version, @"build_id": @"${buildId}", @"supported_schema": @14},
            @"store": @{@"state": @"present", @"schema": @14}, @"server": @{@"state": @"absent"},
            @"compatibility": @{@"client_store": @"compatible", @"server_store": @"not_applicable"}};
        } else {
          BOOL notify = [command isEqual:@"service-notify"];
          NSData *input = [NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile];
          NSDictionary *request = [NSJSONSerialization JSONObjectWithData:input options:0 error:NULL];
          call[@"args"] = [NSProcessInfo.processInfo.arguments subarrayWithRange:NSMakeRange(1, argc - 1)];
          call[@"locked"] = @([NSFileManager.defaultManager fileExistsAtPath:[env[@"BTB_HOME"] stringByAppendingString:@".tmb-writer.lock"]]);
          call[@"recipients"] = request[@"recipients"];
          call[@"keys"] = [request.allKeys sortedArrayUsingSelector:@selector(compare:)];
          NSMutableArray *results = [NSMutableArray array];
          for (id recipient in request[@"recipients"]) {
            [results addObject:notify
              ? @{@"recipient": recipient[@"name"], @"enqueue": @"queued", @"delivery": @"host_accepted"}
              : @{@"recipient": recipient, @"status": @"recorded", @"delivery": @"host_accepted"}];
          }
          answer = @{@"version": request[@"version"], @"results": results};
        }
        NSFileHandle *log = [NSFileHandle fileHandleForWritingAtPath:[env[@"HOME"] stringByAppendingPathComponent:@"client.jsonl"]];
        [log seekToEndOfFile];
        [log writeData:[NSJSONSerialization dataWithJSONObject:call options:0 error:NULL]];
        [log writeData:[NSData dataWithBytes:"\\n" length:1]];
        [log closeFile];
        NSData *reply = [NSJSONSerialization dataWithJSONObject:answer options:0 error:NULL];
        return fwrite(reply.bytes, 1, reply.length, stdout) != reply.length;
      }
    }
  `);
  const build = Bun.spawnSync(["/usr/bin/xcrun", "clang", "-arch", arch === "x64" ? "x86_64" : arch,
    "-fobjc-arc", "-framework", "Foundation", source, "-o", binary]);
  expect(build.stderr.toString()).toBe("");
  expect(build.exitCode).toBe(0);
  const executableSha256 = createHash("sha256").update(readFileSync(binary)).digest("hex");
  function stage(version: string) {
    const release = path.join(managedDir, `${version}-${arch}`);
    mkdirSync(release, { mode: 0o700 });
    const file = path.join(release, "btb");
    copyFileSync(binary, file);
    chmodSync(file, 0o700);
    writeFileSync(path.join(release, "release.json"), JSON.stringify({
      version, commit: buildId, arch, archiveId: 1, checksumId: 2, archiveDigest: null, checksumDigest: null, executableSha256,
    }), { mode: 0o600 });
    return file;
  }
  const activeExecutable = stage(activeVersion);
  stage(stagedVersion);
  const selection = path.join(managedDir, `selection-${arch}.json`);
  writeFileSync(selection, JSON.stringify({ version: stagedVersion }), { mode: 0o600 });
  const activate = () => writeFileSync(pinFile, JSON.stringify({
    format: 1, botobHome, executable: activeExecutable, version: activeVersion, buildId, arch, executableSha256,
  }), { mode: 0o600 });
  const log = () => readFileSync(trace, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
  const resolve = managedBotobProvider({
    projectDir: project.dir, installedDev: true, stateDir: scratch, env: { HOME: scratch, PATH: "/stale", BTB_HOME: botobHome },
  })!;
  return { activeVersion, stagedVersion, botobHome, selection, activate, log, resolve };
}

test.skipIf(process.platform !== "darwin")("production process uses the pinned build for directed and Broadcast wakes and sends each route once", async () => {
  const f = managedClientFixture();
  expect(f.resolve(project.dir)).toBeUndefined();
  expect(f.log()).toEqual([]);
  f.activate();

  const directed = await call(request(), f.resolve) as { id: string };
  expect(directed).toMatchObject({ botob_delivery: [{ sessionId: ids.first, enqueue: "queued", delivery: "host_accepted" }] });
  expect(woken).toEqual([]);
  unlinkSync(f.selection);
  const signs = { connections };
  const broadcast = sendUserNotice(project.store, { kind: "human" }, signs, "private notice", undefined, {
    projectDir: project.dir, provider: f.resolve,
  });
  const dispatch = (id: string) => dispatchBotobWakes(project.store, id, project.dir, signs, f.resolve);
  expect(dispatch(broadcast.id)).toHaveLength(3);
  dispatch(broadcast.id);
  dispatch(directed.id);

  const calls = f.log().filter(call => call.command === "service-notify");
  const expected = (name: string) => ({ name, expected_binding_ref: bindingRef });
  expect(calls.map(call => call.recipients.sort((a: {name: string}, b: {name: string}) => a.name.localeCompare(b.name)))).toEqual([
    [expected("first")], ["first", "second", "sender"].map(expected),
  ]);
  for (const sent of calls) {
    expect(sent).toMatchObject({ version: f.activeVersion, args: ["service-notify", "--no-migrate"], locked: true,
      keys: ["credential", "event_key", "recipients", "service", "version"] });
  }
  expect(f.log().every(call => call.version === f.activeVersion)).toBe(true);
  expect(existsSync(f.botobHome + ".tmb-writer.lock")).toBe(false);
});

test.skipIf(process.platform !== "darwin")("production receipt lookup works with only a verified staged client and sends no notification", () => {
  const f = managedClientFixture();
  expect(f.resolve.receiptLookup!(project.dir)?.receipt("event", ["first"])).toEqual([
    { recipient: "first", status: "recorded", delivery: "host_accepted" },
  ]);
  expect(f.log().filter(call => call.command.startsWith("service-"))).toEqual([
    expect.objectContaining({ version: f.stagedVersion, args: ["service-receipt"], locked: false, recipients: ["first"] }),
  ]);
});

test("directed wake records uncertainty once and a bound planner's thread read only looks up its receipt", async () => {
  const answer = await call(request()) as { id: string };
  expect(answer).toMatchObject({ botob_delivery: [{ sessionId: ids.first, enqueue: "unknown" }] });
  expect(notifications).toEqual([[answer.id, [{ name: "first", bindingRef }]]]);
  expect(woken).toEqual([]);
  const unrelated = await call({ ...request(), to: ids.second }) as { id: string };
  expect(unrelated.id).not.toBe(answer.id);
  const unbound = project.store.openSession({ host: "codex", hostSessionId: "unbound", role: "planner" });
  await call({ action: "list", thread: answer.id }, provider(), {}, unbound);
  expect(receipts).toEqual([]);
  const thread = await call({ action: "list", thread: answer.id });
  expect(thread).toMatchObject({ messages: [{ id: answer.id, botob_delivery: [{ sessionId: ids.first, enqueue: "unknown", delivery: "host_accepted" }] }] });
  expect(receipts).toEqual([[answer.id, ["first"]]]);
  expect(notifications).toHaveLength(2);
  expect(woken).toEqual([]);
});

test("the human Broadcast can select all verified recipients without a sender binding", () => {
  const sent = sendUserNotice(project.store, { kind: "human" }, { connections }, "private notice", undefined, {
    projectDir: project.dir, provider: provider()!,
  });
  expect(project.store.botobDelivery.routesForMessage(sent.id).map(({ name }) => name).sort()).toEqual([...sessions].sort());
  expect(probes).toHaveLength(1);
  expect(notifications).toEqual([]);
});

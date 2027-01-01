import { Database } from "bun:sqlite";
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildEnrollmentHelper, enrollmentHelperDefine, verifyEnrollmentHelper } from "../../../scripts/botob-enrollment-helper.ts";
import { compileOptions } from "../../../scripts/build.ts";
import { botobEnrollmentHandoff, botobGroupPostsHandoff, materializeBotobEnrollmentHelper, takeBotobEnrollmentResult } from "../../../src/cli/program/botob-enrollment-helper.ts";
import { isBotobName } from "../../../src/cli/program/botob-service.ts";
import { BTB_CAPABILITIES, builtEnrollmentHelper, capabilitiesAnswer, enrollmentAnswer, machHeader, placeSharedBtb, runtimeAnswer, startCodex } from "../../lib/shared-btb.ts";

setDefaultTimeout(30_000);

const sessionId = "5dc26009-2d7d-45f6-b08b-6130dbec0311";
const otherSessionId = sessionId.replace(/^5/, "6");
const NAMES = ["desk-a", "Desk_1.a", "7", "a".repeat(64), "btb-2", `codex-${otherSessionId}`];
const WRONG_NAMES = ["", "-desk", ".desk", "_desk", "desk a", "desk/a", "desk\n", "désk", "a".repeat(65), "btb", "BtB"];
const directories: string[] = [];

function temporaryDir(): string {
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-helper-")));
  directories.push(directory);
  return directory;
}

function resultFixture() {
  const base = temporaryDir();
  const managedDir = path.join(base, "state");
  const scope = path.join(base, "project");
  const results = path.join(managedDir, "enrollment", "results");
  mkdirSync(scope, { mode: 0o700 });
  mkdirSync(results, { recursive: true, mode: 0o700 });
  const botobHome = path.join(base, "store-é");
  const hash = createHash("sha256").update(scope + "\0" + botobHome).digest("hex");
  const record = { version: 2 as const, scope, botobHome, nonce: "e".repeat(32), sessionId, name: `codex-${sessionId}`, bindingRef: "a".repeat(32), occurredMs: Date.now() };
  return { file: path.join(results, `${sessionId}-${hash}.json`), address: { managedDir, sessionId, scope, botobHome }, record };
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

test("source builds do not materialize an authority", () => {
  const dir = temporaryDir();
  expect(materializeBotobEnrollmentHelper(dir)).toBeNull();
});

test("only the intended session and scope consume a result and only once", () => {
  const { address, file, record } = resultFixture();
  writeFileSync(file, JSON.stringify(record), { mode: 0o600 });
  expect(takeBotobEnrollmentResult({ ...address, scope: path.dirname(address.scope) })).toBeNull();
  expect(takeBotobEnrollmentResult({ ...address, sessionId: sessionId.replace(/^5/, "6") })).toBeNull();
  expect(takeBotobEnrollmentResult(address)).toEqual(record);
  expect(takeBotobEnrollmentResult(address)).toBeNull();
});

test.each(NAMES)("a result with the name %s is taken as it is", name => {
  const { address, file, record } = resultFixture();
  writeFileSync(file, JSON.stringify({ ...record, name }), { mode: 0o600 });
  expect(takeBotobEnrollmentResult(address)).toEqual({ ...record, name });
});

test("malformed, stale, public and linked results are refused", () => {
  const { address, file, record } = resultFixture();
  for (const [value, mode] of [
    [{ ...record, sessionId: "another" }, 0o600],
    [{ ...record, occurredMs: Date.now() - 600_000 }, 0o600],
    [{ ...record, bindingRef: "wrong" }, 0o600],
    [{ ...record, nonce: "wrong" }, 0o600],
    ...[...WRONG_NAMES, 7, undefined].map(name => [{ ...record, name }, 0o600] as const),
    [{ ...record, botobHome: address.scope }, 0o600],
    [record, 0o644],
  ] as const) {
    writeFileSync(file, JSON.stringify(value), { mode });
    expect(takeBotobEnrollmentResult(address)).toBeNull();
  }
  const target = path.join(path.dirname(address.scope), "target.json");
  writeFileSync(target, JSON.stringify(record), { mode: 0o600 });
  symlinkSync(target, file);
  expect(takeBotobEnrollmentResult(address)).toBeNull();
  expect(JSON.parse(readFileSync(target, "utf8"))).toEqual(record);
});

test.skipIf(process.platform !== "darwin")("signed native helper bundles in dev and materializes the verified binary at a stable private path", async () => {
  const scratch = temporaryDir();
  const artifact = path.join(scratch, "helper");
  buildEnrollmentHelper(artifact);
  verifyEnrollmentHelper(artifact);
  const define = enrollmentHelperDefine(artifact);
  const before = process.env.TMB_BOTOB_ENROLLMENT_HELPER_FILE;
  const build = { outfile: path.join(scratch, "test"), gitSha: "fixture", version: "0.1.0-dev.1" };
  try {
    process.env.TMB_BOTOB_ENROLLMENT_HELPER_FILE = artifact;
    expect(compileOptions({ ...build, target: "darwin-arm64" }).define?.TMB_BOTOB_ENROLLMENT_HELPER).toBe(define);
    expect(compileOptions({ ...build, target: "darwin-x64" }).define?.TMB_BOTOB_ENROLLMENT_HELPER).toBe(define);
    expect(compileOptions({ ...build, target: "linux-x64" }).define?.TMB_BOTOB_ENROLLMENT_HELPER).toBeUndefined();
    expect(compileOptions({ ...build, version: "0.1.0", target: "darwin-arm64" }).define?.TMB_BOTOB_ENROLLMENT_HELPER).toBeUndefined();
  } finally {
    if (before === undefined) delete process.env.TMB_BOTOB_ENROLLMENT_HELPER_FILE;
    else process.env.TMB_BOTOB_ENROLLMENT_HELPER_FILE = before;
  }

  const entry = path.join(scratch, "entry.ts");
  const source = path.resolve(import.meta.dir, "../../../src/cli/program/botob-enrollment-helper.ts");
  writeFileSync(entry, `
    import { materializeBotobEnrollmentHelper } from ${JSON.stringify(source)};
    console.log(materializeBotobEnrollmentHelper(process.argv[2]!) ?? "unavailable");
  `);
  const buildResult = await Bun.build({ entrypoints: [entry], compile: { outfile: build.outfile },
    define: { TMB_BOTOB_ENROLLMENT_HELPER: define } });
  expect(buildResult.success).toBe(true);
  const managedDir = path.join(scratch, "state");
  mkdirSync(managedDir, { mode: 0o700 });
  const materialize = () => Bun.spawnSync([build.outfile, managedDir]).stdout.toString("utf8").trim();
  const installed = materialize();
  expect(installed).toBe(path.join(managedDir, "enrollment", "tmb-codex-enrollment"));
  expect(statSync(installed).mode & 0o777).toBe(0o700);
  expect(readFileSync(installed).equals(readFileSync(artifact))).toBe(true);
  verifyEnrollmentHelper(installed);
  expect(materialize()).toBe(installed);
  writeFileSync(installed, "altered");
  expect(materialize()).toBe(installed);
  expect(readFileSync(installed).equals(readFileSync(artifact))).toBe(true);

  const call = Bun.spawnSync([installed, "SessionStart", sessionId, scratch, path.join(scratch, "missing"), String(Date.now()), "f".repeat(32)], {
    cwd: scratch, env: { PATH: "/usr/bin:/bin", HOME: scratch, CODEX_HOME: scratch, BTB_HOME: scratch },
  });
  expect(call.exitCode).toBe(0);
  expect(call.stdout.byteLength).toBe(0);
  expect(call.stderr.byteLength).toBe(0);
  expect(takeBotobEnrollmentResult({ managedDir, sessionId, scope: scratch, botobHome: path.join(scratch, ".btb") })).toBeNull();
});

test.skipIf(process.platform !== "darwin")("native fixture requires the exact capability and never retries enrollment after a restored store is refused", () => {
  const scratch = temporaryDir();
  const fixture = path.join(scratch, "contract.m");
  const runner = path.join(scratch, "contract");
  const source = path.resolve(import.meta.dir, "../../../native/botob-enrollment/main.m");
  writeFileSync(fixture, `
    #define main shippedMain
    #include ${JSON.stringify(source)}
    #undef main

    static NSString *advertised;
    static NSMutableArray *calls;
    static BOOL grantAccepted;
    static BOOL restored;
    static NSInteger schema;
    static BOOL wokePending;

    static NSDictionary *client(__unused NSString *executable, __unused NSString *scope, __unused NSDictionary *environment,
                                NSArray<NSString *> *arguments, __unused NSData *input) {
        [calls addObject:arguments];
        if ([arguments.firstObject isEqual:@"capabilities"]) {
            return @{@"version": @1, @"result": @"capabilities", @"capabilities": advertised ? @[advertised] : @[]};
        }
        if (restored) schema = 9;
        if (![arguments.lastObject isEqual:@"--no-migrate"]) schema = 14;
        wokePending = schema == 14 && grantAccepted;
        return schema != 14 || !grantAccepted ? nil : @{@"bound": @YES};
    }

    int main(int argc, const char *argv[]) {
        @autoreleasepool {
            if (argc != 4) return 1;
            advertised = [NSString stringWithUTF8String:argv[1]];
            grantAccepted = strcmp(argv[2], "accepted") == 0;
            restored = strcmp(argv[3], "restored") == 0;
            calls = [NSMutableArray new];
            schema = 14;
            NSDictionary *reply = enrollWithoutMigration(@"/fake/btb", @"/fixture", @{}, NSData.data, client, ^BOOL{ return YES; });
            NSData *result = [NSJSONSerialization dataWithJSONObject:@{
                @"calls": calls, @"bound": @((BOOL)(reply != nil)), @"schema": @(schema), @"wokePending": @(wokePending),
            } options:0 error:NULL];
            puts([[NSString alloc] initWithData:result encoding:NSUTF8StringEncoding].UTF8String);
            return 0;
        }
    }
  `);
  const built = Bun.spawnSync(["/usr/bin/xcrun", "clang", "-fobjc-arc", "-framework", "Foundation", "-lsqlite3", fixture, "-o", runner]);
  expect(built.stderr.toString("utf8")).toBe("");
  expect(built.exitCode).toBe(0);
  const run = (advertised: string, grant: string, store: string) => {
    const call = Bun.spawnSync([runner, advertised, grant, store]);
    expect(call.exitCode).toBe(0);
    return JSON.parse(call.stdout.toString("utf8"));
  };

  const readCapability = ["capabilities", "--json"];
  const strictEnroll = ["enroll", "--json", "--host", "codex", "--binding-ref", "--no-migrate"];
  expect(run("integration_no_migrate_v2", "accepted", "restored")).toEqual({
    calls: [readCapability], bound: false, schema: 14, wokePending: false,
  });
  for (const grant of ["accepted", "denied"]) {
    expect(run("integration_no_migrate_v1", grant, "restored")).toEqual({
      calls: [readCapability, strictEnroll], bound: false, schema: 9, wokePending: false,
    });
  }
  expect(run("integration_no_migrate_v1", "denied", "current")).toEqual({
    calls: [readCapability, strictEnroll], bound: false, schema: 14, wokePending: false,
  });
  expect(run("integration_no_migrate_v1", "accepted", "current")).toEqual({
    calls: [readCapability, strictEnroll], bound: true, schema: 14, wokePending: true,
  });
});

function nativeGuardFixture() {
  const scratch = temporaryDir();
  const fixture = path.join(scratch, "guard.m");
  const runner = path.join(scratch, "guard");
  const source = path.resolve(import.meta.dir, "../../../native/botob-enrollment/main.m");
  writeFileSync(fixture, `
    #define main shippedMain
    #include ${JSON.stringify(source)}
    #undef main

    int main(int argc, const char *argv[]) {
        @autoreleasepool {
            if (argc != 6) return 1;
            umask(077);
            NSString *operation = @(argv[1]), *root = @(argv[2]), *candidate = @(argv[3]);
            NSString *home = @(argv[4]), *scope = @(argv[5]);
            __block BOOL passed = NO;
            if ([operation isEqual:@"program"]) {
                NSString *identity = sharedProgram(root, candidate);
                passed = identity != nil;
                if (passed) puts(identity.UTF8String);
            } else if ([operation isEqual:@"name"]) {
                passed = botobName(candidate);
            } else if ([operation isEqual:@"publish"]) {
                long long time = nowMs() - 1000 + candidate.longLongValue;
                withWriterLock(home, ^{
                    passed = publishEnrollmentResult(root, @"${sessionId}", scope, home, @"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
                        time, @"desk-a", @"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
                });
            } else if ([operation isEqual:@"publish-at"]) {
                withWriterLock(home, ^{
                    passed = publishEnrollmentResult(root, @"${sessionId}", scope, home, @"ffffffffffffffffffffffffffffffff",
                        candidate.longLongValue, @"desk-b", @"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
                });
            } else if ([operation isEqual:@"marker"]) {
                passed = approvedEnrollment(root, scope, home);
            } else if ([operation isEqual:@"lock"]) {
                withWriterLock(home, ^{ passed = YES; });
            } else if ([operation isEqual:@"handoff"]) {
                passed = consumeHandoff(root, candidate, @{@"event": @"SessionStart", @"sessionId": @"session",
                    @"scope": scope, @"executable": @"/fixture/btb", @"occurredMs": @1234567890123LL, @"botobHome": home}) != nil;
            } else if ([operation isEqual:@"rollout"]) {
                passed = mainRollout(root, @"${sessionId}", scope, candidate);
            } else {
                NSDictionary *store = @{@"state": @"present", @"schema": [operation isEqual:@"legacy"] ? @9 : @14};
                NSDictionary *server = @{@"state": @"active", @"pid": @42, @"schema": [operation isEqual:@"other-schema"] ? @15 : @14,
                    @"version": @"0.1.0", @"build_id": NSNull.null};
                passed = runtimeReady(@{@"version": @1, @"result": @"runtime", @"store": store, @"server": server,
                    @"client": @{@"version": @"0.2.0", @"build_id": @"newer", @"supported_schema": @14},
                    @"compatibility": @{@"client_store": @"compatible", @"server_store": @"compatible"}});
            }
            return passed ? 0 : 2;
        }
    }
  `);
  const built = Bun.spawnSync(["/usr/bin/xcrun", "clang", "-fobjc-arc", "-framework", "Foundation", "-lsqlite3", fixture, "-o", runner]);
  expect(built.stderr.toString("utf8")).toBe("");
  expect(built.exitCode).toBe(0);
  const root = path.join(scratch, "managed");
  const botobHome = path.join(scratch, "data");
  const lock = botobHome + ".tmb-writer.lock";
  const program = path.join(scratch, ".local", "bin", "btb");
  mkdirSync(root, { mode: 0o700 });
  const run = (operation: string, parent = root, file = program, scope = scratch, home = botobHome) =>
    Bun.spawnSync([runner, operation, parent, file, home, scope]).exitCode;
  const identity = (file = program) => Bun.spawnSync([runner, "program", scratch, file, botobHome, scratch]).stdout.toString("utf8").trim();
  return { scratch, root, program, botobHome, lock, run, identity };
}

test.skipIf(process.platform !== "darwin")("native verification takes only the safe shared program, knows a changed one, and accepts any server of the same store", () => {
  const { scratch, program, lock, run, identity } = nativeGuardFixture();
  const folder = path.dirname(program);
  expect(identity()).toBe("");
  mkdirSync(folder, { recursive: true, mode: 0o755 });
  const place = (bytes = machHeader()) => { rmSync(program, { recursive: true, force: true }); writeFileSync(program, bytes, { mode: 0o755 }); utimesSync(program, 1_000, 1_000); };
  place();
  const original = identity();
  expect(original).toMatch(/:[0-9a-f]{64}$/);
  expect(identity()).toBe(original);

  const sameSize = machHeader();
  sameSize[31] = 1;
  writeFileSync(program, sameSize);
  utimesSync(program, 1_000, 1_000);
  const rewritten = identity();
  expect(rewritten.split(":").slice(0, -1)).toEqual(original.split(":").slice(0, -1));
  expect(rewritten).not.toBe(original);

  const other = path.join(scratch, "btb");
  copyFileSync(program, other);
  expect(identity(other)).toBe("");
  for (const mode of [0o775, 0o757, 0o644]) {
    chmodSync(program, mode);
    expect([mode, identity()]).toEqual([mode, ""]);
  }
  for (const bytes of [machHeader(process.arch === "arm64" ? "x64" : "arm64"), Buffer.from("#!/bin/sh\n"), Buffer.alloc(0)]) {
    place(bytes);
    expect(identity()).toBe("");
  }
  rmSync(program);
  symlinkSync(other, program);
  expect(identity()).toBe("");
  place();
  chmodSync(folder, 0o777);
  expect(identity()).toBe("");
  chmodSync(folder, 0o755);
  renameSync(path.join(scratch, ".local"), path.join(scratch, "elsewhere"));
  symlinkSync(path.join(scratch, "elsewhere"), path.join(scratch, ".local"));
  expect(identity()).not.toBe("");

  expect(run("lock")).toBe(0);
  expect(existsSync(lock)).toBe(false);
  mkdirSync(lock, { mode: 0o700 });
  expect(run("lock")).toBe(2);
  expect(existsSync(lock)).toBe(true);
  expect(run("current")).toBe(0);
  expect(run("other-schema")).toBe(2);
  expect(run("legacy")).toBe(2);
});

test.skipIf(process.platform !== "darwin")("the native helper and the reader of its result take the same names", () => {
  const { root, run } = nativeGuardFixture();
  for (const [names, isTaken] of [[NAMES, true], [WRONG_NAMES, false]] as const) {
    for (const name of names) expect([name, isBotobName(name), run("name", root, name) === 0]).toEqual([name, isTaken, isTaken]);
  }
});

describe.skipIf(process.platform !== "darwin")("the built helper with a stand-in at the shared place", () => {
  const ENROLL = "enroll --json --host codex --binding-ref --no-migrate";

  function enrollment() {
    const home = temporaryDir();
    const scope = path.join(home, "project");
    const managedDir = path.join(home, "state", "botob-releases");
    const results = path.join(managedDir, "enrollment", "results");
    const services = path.join(managedDir, "services");
    const sessions = path.join(home, ".codex", "sessions");
    for (const dir of [scope, results, services, sessions]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const helper = path.join(managedDir, "enrollment", "tmb-codex-enrollment");
    copyFileSync(builtEnrollmentHelper(), helper);
    chmodSync(helper, 0o700);
    const botobHome = path.join(home, ".btb");
    const marker = path.join(services, createHash("sha256").update(JSON.stringify([scope, botobHome])).digest("hex") + ".key.enrollment");
    writeFileSync(marker, "", { mode: 0o600 });
    const rollout = path.join(sessions, `rollout-first-${sessionId}.jsonl`);
    writeFileSync(rollout, JSON.stringify({ type: "session_meta", payload: { id: sessionId, cwd: scope, originator: "codex-tui", source: "cli", thread_source: "user" } }) + "\n", { mode: 0o600 });
    const btb = placeSharedBtb(home);
    btb.answer("enroll", enrollmentAnswer(sessionId, "a".repeat(32)));
    const env = { HOME: home, BTB_HOME: botobHome };

    /** One hook's enrollment, and the result it left. */
    async function resultOf({ executable = btb.program, age = 0, trusted = true } = {}) {
      const codex = trusted ? await startCodex(scope, env) : null;
      const occurredMs = Date.now() - age;
      const nonce = randomBytes(16).toString("hex");
      writeFileSync(path.join(results, `${nonce}.handoff`), JSON.stringify({ event: "SessionStart", sessionId, scope, executable, occurredMs, botobHome, rollout }), { mode: 0o600 });
      const args = [helper, "SessionStart", sessionId, scope, executable, String(occurredMs), nonce];
      if (codex) await codex.run(args);
      else expect(Bun.spawnSync(args, { cwd: scope, env }).exitCode).toBe(0);
      return takeBotobEnrollmentResult({ managedDir, sessionId, scope, botobHome }, { nonce, occurredMs });
    }
    /** What the helper passed on when it was started for group posts, or as `change` makes its arguments and its handoff. */
    async function posts({ executable = btb.program, age = 0, trusted = true, change = (_args: string[], _handoff: Record<string, unknown>) => {} } = {}) {
      const codex = trusted ? await startCodex(scope, env) : null;
      const occurredMs = Date.now() - age;
      const nonce = randomBytes(16).toString("hex");
      const args = [helper, "UserPromptSubmit", sessionId, scope, executable, String(occurredMs), nonce, "group-posts", "9000"];
      const handoff = { event: "UserPromptSubmit", sessionId, scope, executable, occurredMs, botobHome, rollout, purpose: "group-posts", maxBytes: 9000 };
      change(args, handoff);
      writeFileSync(path.join(results, `${nonce}.handoff`), JSON.stringify(handoff), { mode: 0o600 });
      if (codex) return await codex.run(args);
      const { exitCode, stdout, stderr } = Bun.spawnSync(args, { cwd: scope, env });
      expect(exitCode).toBe(0);
      return { pid: 0, out: stdout.toString(), err: stderr.toString() };
    }
    const enroll = async (hook?: Parameters<typeof resultOf>[0]) => (await resultOf(hook))?.bindingRef;
    const enrolled = () => btb.calls().some(({ args }) => args === ENROLL);
    return { home, scope, managedDir, results, helper, rollout, env, botobHome, marker, btb, resultOf, posts, enroll, enrolled };
  }

  test("enrolls through it under the writer lock, whatever earlier builds left and whichever version the server has", async () => {
    const f = enrollment();
    writeFileSync(f.botobHome + ".tmb-active.json", "{}", { mode: 0o600 });
    f.btb.answer("runtime", runtimeAnswer({
      server: { state: "active", pid: 42, schema: 14, version: "0.1.0", build_id: null },
      compatibility: { client_store: "compatible", server_store: "compatible" },
    }));
    expect(await f.enroll()).toBe("a".repeat(32));
    expect(f.btb.calls()).toEqual([
      expect.objectContaining({ args: "runtime --json", locked: true }),
      expect.objectContaining({ args: "capabilities --json", locked: true }),
      expect.objectContaining({ args: ENROLL, botobHome: f.botobHome, locked: true }),
    ]);
    expect(existsSync(f.botobHome + ".tmb-writer.lock")).toBe(false);
  });

  test.each(["Desk_1.a", `codex-${otherSessionId}`])("leaves the name %s as BoToB gives it", async name => {
    const f = enrollment();
    f.btb.answer("enroll", enrollmentAnswer(sessionId, "a".repeat(32), name));
    expect(await f.resultOf()).toMatchObject({ sessionId, name, bindingRef: "a".repeat(32) });
  });

  test.each<[string, object]>([
    ["another session", { session_id: otherSessionId }],
    ["another session under this chat's name", { ...enrollmentAnswer(otherSessionId, "a".repeat(32)), name: `codex-${sessionId}` }],
    ["another host app", { host_app: "claude-code" }],
    ["a name of a wrong form", { name: "desk a" }],
    ["the name of BoToB itself", { name: "btb" }],
    ["a name that is no text", { name: 7 }],
  ])("leaves no result of an answer for %s", async (_name, over) => {
    const f = enrollment();
    f.btb.answer("enroll", { ...enrollmentAnswer(sessionId, "a".repeat(32)), ...over });
    expect(await f.resultOf()).toBeNull();
    expect(f.enrolled()).toBe(true);
  });

  test.each(["runtime", "capabilities"])("does not enroll when the program is replaced during %s, and the next hook enrolls with the new one", async command => {
    const f = enrollment();
    f.btb.replaceDuring(command);
    expect(await f.enroll()).toBeUndefined();
    expect(f.btb.calls().at(-1)?.args).toBe(`${command} --json`);
    expect(f.enrolled()).toBe(false);
    unlinkSync(path.join(f.home, "stand-in-btb", `${command}.sh`));
    expect(await f.enroll()).toBe("a".repeat(32));
  });

  type Enrollment = ReturnType<typeof enrollment>;
  test.each<[string, (f: Enrollment) => Parameters<Enrollment["enroll"]>[0] | void]>([
    ["a program at another path", f => {
      const executable = path.join(f.home, "btb");
      copyFileSync(f.btb.program, executable);
      return { executable };
    }],
    ["a linked program", f => { renameSync(f.btb.program, f.btb.program + ".real"); symlinkSync(f.btb.program + ".real", f.btb.program); }],
    ["a program its group can write", f => chmodSync(f.btb.program, 0o775)],
    ["no program", f => rmSync(f.btb.program)],
    ["no owner approval", f => rmSync(f.marker)],
    ["a busy writer", f => mkdirSync(f.botobHome + ".tmb-writer.lock", { mode: 0o700 })],
    ["a stale hook", () => ({ age: 11_000 })],
    ["a parent that is not Codex", () => ({ trusted: false })],
  ])("runs nothing with %s", async (_name, spoil) => {
    const f = enrollment();
    expect(await f.enroll(spoil(f) ?? {})).toBeUndefined();
    expect(f.btb.calls()).toEqual([]);
  });

  test.each<[string, (f: Enrollment) => void]>([
    ["a program that may migrate the store", f => f.btb.answer("capabilities", capabilitiesAnswer(BTB_CAPABILITIES.slice(0, -1)))],
    ["a store of another schema", f => f.btb.answer("runtime", runtimeAnswer({ store: { state: "present", schema: 13 } }))],
    ["no store", f => f.btb.answer("runtime", runtimeAnswer({ store: { state: "absent" }, compatibility: { client_store: "not_applicable", server_store: "not_applicable" } }))],
    ["an unknown server", f => f.btb.answer("runtime", runtimeAnswer({ server: { state: "unknown" } }))],
  ])("asks but does not enroll with %s", async (_name, spoil) => {
    const f = enrollment();
    spoil(f);
    expect(await f.enroll()).toBeUndefined();
    expect(f.btb.calls()).not.toEqual([]);
    expect(f.enrolled()).toBe(false);
  });

  describe("for group posts", () => {
    const POSTS = "group-unread --hook --host codex --max-bytes 9000";
    const answer = (text = "a post") => ({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: text } });

    test("starts BoToB as its child, with the event, the project's folder and Codex's own standard output, and runs nothing else", async () => {
      const f = enrollment();
      f.btb.answer("group-unread", answer());
      f.btb.complainOnPosts("a word on standard error");
      const before = Date.now();
      const { pid, out, err } = await f.posts();
      expect({ out, err }).toEqual({ out: JSON.stringify(answer()), err: "" });
      const [call, ...others] = f.btb.calls();
      expect(others).toEqual([]);
      expect(call).toMatchObject({ args: POSTS, botobHome: f.botobHome, locked: false });
      const { occurred_ms, ...event } = JSON.parse(call!.input);
      expect(event).toEqual({ version: 1, event: "UserPromptSubmit", session_id: sessionId, role: "main", cwd: f.scope });
      expect(occurred_ms).toBeGreaterThanOrEqual(before);
      expect(f.btb.askedForPostsWith()).toMatchObject({ parent: pid, cwd: f.scope, streams: ["other blocking", "other blocking", "other blocking"] });
      expect(readdirSync(f.results)).toEqual([]);
    });

    test("an answer longer than a registration's and later than its 2 seconds arrives whole", async () => {
      const f = enrollment();
      const long = answer("é".repeat(100_000));
      f.btb.answer("group-unread", long);
      f.btb.delay("group-unread", 3);
      expect((await f.posts()).out).toBe(JSON.stringify(long));
    });

    test.each(["exit 1", "kill -KILL $PPID"])("ends well and silently when the program breaks off by %s", async how => {
      const f = enrollment();
      f.btb.answer("group-unread", answer());
      f.btb.breakOff("group-unread", how);
      expect(await f.posts()).toMatchObject({ out: "", err: "" });
      expect(f.btb.calls()).toHaveLength(1);
    });

    test("a held writer lock changes nothing, and is left as it is", async () => {
      const f = enrollment();
      f.btb.answer("group-unread", answer());
      mkdirSync(f.botobHome + ".tmb-writer.lock", { mode: 0o700 });
      expect((await f.posts()).out).toBe(JSON.stringify(answer()));
      expect(f.btb.calls()).toMatchObject([{ args: POSTS, locked: true }]);
      expect(existsSync(f.botobHome + ".tmb-writer.lock")).toBe(true);
    });

    test.each<[string, (f: Enrollment) => Parameters<Enrollment["posts"]>[0] | void]>([
      ["a linked program", f => { renameSync(f.btb.program, f.btb.program + ".real"); symlinkSync(f.btb.program + ".real", f.btb.program); }],
      ["a program its group can write", f => chmodSync(f.btb.program, 0o775)],
      ["no program", f => rmSync(f.btb.program)],
      ["no owner approval", f => rmSync(f.marker)],
      ["a rollout that is not the chat's", f => writeFileSync(f.rollout, JSON.stringify({ type: "session_meta", payload: { id: otherSessionId } }) + "\n")],
      ["a hook that took its 2 seconds", () => ({ age: 2_000 })],
      ["a parent that is not Codex", () => ({ trusted: false })],
      ["a session start", () => ({ change: (args, handoff) => { args[1] = handoff.event = "SessionStart"; } })],
      ["another number of bytes than its handoff", () => ({ change: args => { args[8] = "9001"; } })],
      ["a number of bytes that is none", () => ({ change: (args, handoff) => { args[8] = "-1"; handoff.maxBytes = -1; } })],
      ["another purpose", () => ({ change: (args, handoff) => { args[7] = "other"; handoff.purpose = "other"; } })],
      ["a registration's handoff", () => ({ change: (_args, handoff) => { delete handoff.purpose; delete handoff.maxBytes; } })],
    ])("runs nothing with %s", async (_name, spoil) => {
      const f = enrollment();
      f.btb.answer("group-unread", answer());
      expect(await f.posts(spoil(f) ?? {})).toMatchObject({ out: "", err: "" });
      expect(f.btb.calls()).toEqual([]);
    });

    test("its handoff registers nothing", async () => {
      const f = enrollment();
      expect(await f.posts({ change: args => { args.splice(7); } })).toMatchObject({ out: "", err: "" });
      expect(f.btb.calls()).toEqual([]);
      expect(readdirSync(f.results)).toEqual([]);
    });

    test("takes what tmb writes for each of the two, and tmb clears away the handoffs that nobody took", async () => {
      const f = enrollment();
      f.btb.answer("group-unread", answer());
      const input = () => ({ managedDir: f.managedDir, home: f.home, executable: f.btb.program, scope: f.scope, botobHome: f.botobHome, sessionId, occurredMs: Date.now(), rollout: f.rollout });
      const abandoned = ["1", "2"].map((digit, at) => path.join(f.results, `${digit.repeat(32)}.handoff${at === 0 ? "" : ".claimed"}`));
      const fresh = path.join(f.results, `${"3".repeat(32)}.handoff`);
      const result = path.join(f.results, `${sessionId}.json`);
      for (const file of [...abandoned, fresh, result]) writeFileSync(file, "{}", { mode: 0o600 });
      for (const file of [...abandoned, result]) utimesSync(file, Date.now() / 1000 - 120, Date.now() / 1000 - 120);

      const first = await startCodex(f.scope, f.env);
      const posts = botobGroupPostsHandoff({ ...input(), maxBytes: 9000 }, () => f.helper)!;
      expect(readdirSync(f.results).sort()).toEqual([fresh, result, posts.file].map(file => path.basename(file)).sort());
      expect((await first.run(posts.args)).out).toBe(JSON.stringify(answer()));

      const second = await startCodex(f.scope, f.env);
      expect((await second.run(botobEnrollmentHandoff({ ...input(), event: "UserPromptSubmit" }, () => f.helper)!.args)).out).toBe("");
      expect(f.btb.calls().map(({ args }) => args)).toEqual([POSTS, "runtime --json", "capabilities --json", ENROLL]);
    });
  });
});

test.skipIf(process.platform !== "darwin")("native enrollment requires a private approval matching the JavaScript key and consumes handoffs once", () => {
  const { scratch, root, botobHome, run } = nativeGuardFixture();
  const services = path.join(root, "services");
  mkdirSync(services, { mode: 0o700 });
  for (const directory of ["project", "quoted \" backslash \\ tab \t control \u0001 separator \u2028 \u000b \u000e café 🚀"]) {
    const scope = path.join(scratch, directory);
    mkdirSync(scope, { mode: 0o700 });
    const digest = createHash("sha256").update(JSON.stringify([scope, botobHome])).digest("hex");
    const marker = path.join(services, digest + ".key.enrollment");
    expect(run("marker", root, "", scope)).toBe(2);
    writeFileSync(marker, "", { mode: 0o600 });
    expect(run("marker", root, "", scope)).toBe(0);
    writeFileSync(marker, "unexpected");
    expect(run("marker", root, "", scope)).toBe(2);
    writeFileSync(marker, "");
    chmodSync(marker, 0o644);
    expect(run("marker", root, "", scope)).toBe(2);
  }
  const results = path.join(root, "results");
  mkdirSync(results, { mode: 0o700 });
  const nonce = "a".repeat(32);
  const handoff = path.join(results, nonce + ".handoff");
  const expected = { event: "SessionStart", sessionId: "session", scope: scratch, executable: "/fixture/btb",
    occurredMs: 1234567890123, botobHome, rollout: "/fixture/rollout" };
  const consume = () => run("handoff", results, nonce);
  expect(consume()).toBe(2);
  writeFileSync(handoff, JSON.stringify({ ...expected, scope: "/wrong" }), { mode: 0o600 });
  expect(consume()).toBe(2);
  expect(existsSync(handoff)).toBe(false);
  writeFileSync(handoff, JSON.stringify(expected), { mode: 0o600 });
  expect(consume()).toBe(0);
  expect(consume()).toBe(2);
});

test.skipIf(process.platform !== "darwin")("native rollout proof binds only the exact user-main chat", () => {
  const { scratch, root, run } = nativeGuardFixture();
  const sessions = path.join(root, "sessions");
  mkdirSync(sessions, { mode: 0o700 });
  const rollout = path.join(sessions, `rollout-fixture-${sessionId}.jsonl`);
  const unrelatedId = sessionId.replace(/^5/, "6");
  const base = { id: sessionId, cwd: scratch, thread_source: "user", originator: "codex-tui", source: "cli" };
  const write = (file: string, payload: Record<string, unknown> = base) =>
    writeFileSync(file, JSON.stringify({ type: "session_meta", payload }) + "\n", { mode: 0o600 });
  write(rollout);
  expect(run("rollout", root, rollout)).toBe(0);
  write(rollout, { ...base, forked_from_id: unrelatedId });
  expect(run("rollout", root, rollout)).toBe(0);
  for (const changed of [
    { id: unrelatedId }, { thread_id: unrelatedId }, { root_thread_id: unrelatedId }, { parent_thread_id: sessionId },
    { agent_id: "worker" }, { thread_source: "subagent" }, { cwd: root },
  ]) {
    write(rollout, { ...base, ...changed });
    expect(run("rollout", root, rollout)).toBe(2);
  }
  write(rollout);
  const linked = path.join(sessions, `rollout-symlink-${sessionId}.jsonl`);
  symlinkSync(rollout, linked);
  expect(run("rollout", root, linked)).toBe(2);
  const another = path.join(sessions, `rollout-fixture-${unrelatedId}.jsonl`);
  write(another);
  expect(run("rollout", root, another)).toBe(2);
});

/** `state` holds one live row that `accepts` takes; it is left the same. */
function expectLiveRowRequired(state: Database, accepts: () => boolean) {
  for (const archived of ["1", "2", "4294967296", "NULL", "'0'", "x'30'", "0.0"]) {
    state.exec(`UPDATE threads SET archived = ${archived}`);
    expect([archived, accepts()]).toEqual([archived, false]);
  }
  state.exec("UPDATE threads SET archived = 0");
  expect(accepts()).toBe(true);
  state.exec("ALTER TABLE threads RENAME COLUMN archived TO other");
  expect(accepts()).toBe(false);
  state.exec("ALTER TABLE threads RENAME COLUMN other TO archived");
  expect(accepts()).toBe(true);
}

test.skipIf(process.platform !== "darwin")("native rollout proof accepts only the paginated page Codex maps now", () => {
  const { scratch, root, run } = nativeGuardFixture();
  const sessions = path.join(root, "sessions");
  mkdirSync(sessions, { mode: 0o700 });
  const pageId = sessionId.replace(/^5/, "b");
  const forkId = sessionId.replace(/^5/, "a");
  const first = path.join(sessions, `rollout-first-${sessionId}.jsonl`);
  const later = path.join(sessions, `rollout-later-${sessionId}_${pageId}.jsonl`);
  const thirdId = sessionId.replace(/^5/, "c");
  const third = path.join(sessions, `rollout-third-${sessionId}_${thirdId}.jsonl`);
  const fork = path.join(sessions, `rollout-fork-${forkId}.jsonl`);
  const base = { id: sessionId, session_id: sessionId, cwd: scratch, thread_source: "user", originator: "Codex Desktop", source: "vscode", history_mode: "paginated" };
  const basedOn = (thread_id: unknown) => ({ ...base, history_base: { thread_id, end_ordinal_exclusive: 4, end_byte_offset: 900 } });
  const laterBase = basedOn(sessionId);
  const write = (file: string, payload: Record<string, unknown>) =>
    writeFileSync(file, JSON.stringify({ type: "session_meta", payload }) + "\n", { mode: 0o600 });
  const accepts = (file: string) => run("rollout", root, file) === 0;
  write(first, base);
  write(later, laterBase);
  write(fork, { ...base, id: forkId, forked_from_id: sessionId });
  expect([first, later].map(accepts)).toEqual([false, false]);
  expect(readdirSync(root).filter(name => name.startsWith("state_5"))).toEqual([]);

  const stateFile = path.join(root, "state_5.sqlite");
  const state = new Database(stateFile);
  try {
    state.exec("PRAGMA journal_mode = WAL; CREATE TABLE threads (id TEXT, rollout_path, cwd TEXT, archived, archived_at INTEGER)");
    expect(accepts(later)).toBe(false);
    state.query("INSERT INTO threads (id, rollout_path, archived) VALUES (?, ?, 0)").run(sessionId, first);
    expect([first, later, fork].map(accepts)).toEqual([true, false, false]);
    state.query("UPDATE threads SET rollout_path = ?").run(later);
    const files = [stateFile, `${stateFile}-wal`, `${stateFile}-shm`];
    const snapshot = () => files.map(file => [statSync(file).ino, statSync(file).mtimeMs, readFileSync(file).toString("base64")]);
    const before = snapshot();
    expect([first, later, fork].map(accepts)).toEqual([false, true, false]);
    expect(snapshot()).toEqual(before);

    // A history base names the rollout page before, so another page there is no other conversation.
    write(third, basedOn(pageId));
    expect(accepts(third)).toBe(false);
    state.query("UPDATE threads SET rollout_path = ?").run(third);
    expect([first, later, third].map(accepts)).toEqual([false, false, true]);
    unlinkSync(later);
    expect(accepts(third)).toBe(true);
    write(third, { ...basedOn(pageId), id: forkId });
    expect(accepts(third)).toBe(false);
    for (const history of [base, laterBase, basedOn(pageId)]) {
      write(fork, { ...history, id: forkId, forked_from_id: sessionId });
      state.query("UPDATE threads SET rollout_path = ?").run(fork);
      expect(accepts(fork)).toBe(false);
    }
    write(later, laterBase);
    state.query("UPDATE threads SET rollout_path = ?").run(later);

    write(first, { ...base, history_mode: undefined });
    expect(accepts(first)).toBe(false);
    write(later, base);
    expect(accepts(later)).toBe(true);
    for (const changed of [
      { id: pageId }, { session_id: forkId }, { thread_id: pageId }, { agent_role: "worker" }, { thread_source: "subagent" }, { cwd: root },
      { history_mode: undefined }, { history_mode: "legacy" }, { history_mode: "future" },
      { history_base: { thread_id: pageId } }, { history_base: { thread_id: "first" } }, { history_base: { thread_id: [sessionId] } }, { history_base: {} }, { history_base: "other" },
    ]) {
      write(later, { ...laterBase, ...changed });
      expect([changed, accepts(later)]).toEqual([changed, false]);
    }
    write(later, laterBase);

    for (const suffix of ["", "-wal", "-shm"]) {
      chmodSync(stateFile + suffix, 0o666);
      expect(accepts(later)).toBe(false);
      chmodSync(stateFile + suffix, 0o600);
    }
    expect(accepts(later)).toBe(true);

    state.query("INSERT INTO threads (id, rollout_path, archived) VALUES (?, ?, 0)").run(sessionId, first);
    expect(accepts(later)).toBe(false);
    state.exec("DELETE FROM threads");
    state.query("INSERT INTO threads (id, rollout_path, archived) VALUES (?, ?, 0)").run(sessionId, Buffer.from(later));
    expect(accepts(later)).toBe(false);
    state.query("UPDATE threads SET rollout_path = ?").run(later);
    expect(accepts(later)).toBe(true);
    expectLiveRowRequired(state, () => accepts(later));
    // Apple's SQLite refuses writes once a hard link to an open database is removed, so no write follows.
    for (const suffix of ["", "-wal", "-shm"]) {
      const link = path.join(scratch, `link${suffix}`);
      linkSync(stateFile + suffix, link);
      expect(accepts(later)).toBe(false);
      unlinkSync(link);
    }
    expect(accepts(later)).toBe(true);
  } finally {
    state.close();
  }
  for (const name of readdirSync(root).filter(name => name.startsWith("state_5"))) unlinkSync(path.join(root, name));
  write(first, { ...base, history_mode: "legacy" });
  expect(accepts(first)).toBe(true);
  writeFileSync(stateFile, "not a database", { mode: 0o600 });
  expect([first, later].map(accepts)).toEqual([false, false]);
});

test.skipIf(process.platform !== "darwin")("native rollout proof holds a conversation without pages to its session and live row, once Codex has state", () => {
  const { scratch, root, run } = nativeGuardFixture();
  const sessions = path.join(root, "sessions");
  mkdirSync(sessions, { mode: 0o700 });
  const rollout = path.join(sessions, `rollout-first-${sessionId}.jsonl`);
  const sibling = path.join(sessions, `rollout-second-${sessionId}.jsonl`);
  const archived = path.join(root, "archived_sessions", path.basename(rollout));
  const base = { id: sessionId, cwd: scratch, thread_source: "user", originator: "Codex Desktop", source: "vscode" };
  const write = (file: string, payload: Record<string, unknown>) =>
    writeFileSync(file, JSON.stringify({ type: "session_meta", payload }) + "\n", { mode: 0o600 });
  const accepts = () => run("rollout", root, rollout) === 0;
  const modes = [{}, { history_mode: "legacy" }];
  const expectSessionChecked = (meta: object) => {
    write(rollout, { ...base, ...meta, session_id: sessionId.replace(/^5/, "6") });
    expect(accepts()).toBe(false);
    write(rollout, { ...base, ...meta, session_id: sessionId });
    expect(accepts()).toBe(true);
  };
  for (const meta of modes) expectSessionChecked(meta);

  write(sibling, base);
  const stateFile = path.join(root, "state_5.sqlite");
  const state = new Database(stateFile);
  try {
    state.exec("PRAGMA journal_mode = WAL; CREATE TABLE threads (id TEXT, rollout_path, cwd TEXT, archived, archived_at INTEGER)");
    expect(accepts()).toBe(false);
    state.query("INSERT INTO threads (id, rollout_path, archived) VALUES (?, ?, 0)").run(sessionId, rollout);
    for (const meta of modes) {
      state.query("UPDATE threads SET rollout_path = ?").run(rollout);
      expectSessionChecked(meta);
      write(rollout, { ...base, ...meta });
      expect(accepts()).toBe(true);
      expectLiveRowRequired(state, accepts);
      for (const mapped of [sibling, archived, "", "/" + "a".repeat(2_000)]) {
        state.query("UPDATE threads SET rollout_path = ?").run(mapped);
        expect([mapped, accepts()]).toEqual([mapped, false]);
      }
      state.exec("UPDATE threads SET rollout_path = CAST(x'2fff' AS TEXT)");
      expect(accepts()).toBe(false);
    }
    state.query("INSERT INTO threads (id, rollout_path, archived) VALUES (?, ?, 0)").run(sessionId, sibling);
    state.query("UPDATE threads SET rollout_path = ?").run(rollout);
    expect(accepts()).toBe(false);
    state.exec("DELETE FROM threads WHERE rowid = (SELECT max(rowid) FROM threads)");
    expect(accepts()).toBe(true);
    chmodSync(stateFile, 0o666);
    expect(accepts()).toBe(false);
    chmodSync(stateFile, 0o600);
    state.exec("PRAGMA journal_mode = DELETE");
    expect(accepts()).toBe(true);
    state.exec("BEGIN EXCLUSIVE");
    expect(accepts()).toBe(false);
    state.exec("ROLLBACK; DROP TABLE threads");
    expect(accepts()).toBe(false);
  } finally {
    state.close();
  }
  const removeState = () => {
    for (const name of readdirSync(root).filter(name => name.startsWith("state_5"))) unlinkSync(path.join(root, name));
  };
  removeState();
  expect(accepts()).toBe(true);
  symlinkSync(path.join(root, "gone.sqlite"), stateFile);
  expect(accepts()).toBe(false);
  removeState();
  for (const contents of ["", "not a database"]) {
    writeFileSync(stateFile, contents, { mode: 0o600 });
    expect([contents, accepts()]).toEqual([contents, false]);
  }
});

test.skipIf(process.platform !== "darwin")("native publishes scoped results without letting an older attempt replace them", () => {
  const { run } = nativeGuardFixture();
  const { address, file } = resultFixture();
  const results = path.dirname(file);
  const secondHome = path.join(path.dirname(address.scope), "other-store");
  expect(run("publish", results, "0", address.scope, address.botobHome)).toBe(0);
  expect(run("publish", results, "0", address.scope, secondHome)).toBe(0);
  expect(run("publish-at", results, "1", address.scope, address.botobHome)).toBe(2);
  expect(takeBotobEnrollmentResult(address)).toMatchObject({ botobHome: address.botobHome, nonce: "e".repeat(32), bindingRef: "a".repeat(32) });
  expect(takeBotobEnrollmentResult(address)).toBeNull();
  expect(takeBotobEnrollmentResult({ ...address, botobHome: secondHome })).toMatchObject({ botobHome: secondHome });
});

test.skipIf(process.platform !== "darwin").each(["desk-a", `codex-${sessionId}`])("native keeps an earlier result named %s over one of an earlier or the same time with another name", name => {
  const { run } = nativeGuardFixture();
  const { address, file, record } = resultFixture();
  writeFileSync(file, JSON.stringify({ ...record, name }), { mode: 0o600 });
  const publishAt = (time: number) => run("publish-at", path.dirname(file), String(time), address.scope, address.botobHome);
  expect([publishAt(record.occurredMs - 1), publishAt(record.occurredMs)]).toEqual([2, 2]);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ ...record, name });
  expect(publishAt(record.occurredMs + 1)).toBe(0);
  expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ name: "desk-b", occurredMs: record.occurredMs + 1 });
});

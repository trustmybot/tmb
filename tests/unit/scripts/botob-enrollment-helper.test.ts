import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildEnrollmentHelper, enrollmentHelperDefine, verifyEnrollmentHelper } from "../../../scripts/botob-enrollment-helper.ts";
import { compileOptions } from "../../../scripts/build.ts";
import { materializeBotobEnrollmentHelper, takeBotobEnrollmentResult } from "../../../src/cli/program/botob-enrollment-helper.ts";

setDefaultTimeout(30_000);

const sessionId = "5dc26009-2d7d-45f6-b08b-6130dbec0311";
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
  const hash = createHash("sha256").update(scope).digest("hex");
  const record = { version: 1 as const, scope, sessionId, name: `codex-${sessionId}`, bindingRef: "a".repeat(32), occurredMs: Date.now() };
  return { file: path.join(results, `${sessionId}-${hash}.json`), address: { managedDir, sessionId, scope }, record };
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

test("malformed, stale, public and linked results are refused", () => {
  const { address, file, record } = resultFixture();
  for (const [value, mode] of [
    [{ ...record, sessionId: "another" }, 0o600],
    [{ ...record, occurredMs: Date.now() - 600_000 }, 0o600],
    [{ ...record, bindingRef: "wrong" }, 0o600],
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
  for (const arch of ["arm64", "x86_64"]) {
    const imports = Bun.spawnSync(["/usr/bin/nm", "-arch", arch, "-u", artifact]);
    expect(imports.exitCode).toBe(0);
    expect(imports.stdout.toString("utf8")).not.toContain("_OBJC_CLASS_$_NSTask");
  }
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

  const call = Bun.spawnSync([installed, "SessionStart", sessionId, scratch, path.join(scratch, "missing"), String(Date.now())], {
    cwd: scratch, env: { PATH: "/usr/bin:/bin", HOME: scratch, CODEX_HOME: scratch, BTB_HOME: scratch },
  });
  expect(call.exitCode).toBe(0);
  expect(call.stdout.byteLength).toBe(0);
  expect(call.stderr.byteLength).toBe(0);
  expect(takeBotobEnrollmentResult({ managedDir, sessionId, scope: scratch })).toBeNull();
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
  const built = Bun.spawnSync(["/usr/bin/xcrun", "clang", "-fobjc-arc", "-framework", "Foundation", fixture, "-o", runner]);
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

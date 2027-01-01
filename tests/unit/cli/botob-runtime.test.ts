import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { botobServiceIdentity, inspectActiveBotobRuntime, inspectBotobRuntime, withBotobWriterLock } from "../../../src/cli/program/botob-runtime.ts";

setDefaultTimeout(30_000);

const BUILD = "a".repeat(40);
const VERSION = "0.1.0-dev.22.gh22";
const SCHEMA = 14;
const CAPABILITIES = [
  "enrollment",
  "integration_enrollment",
  "enrollment_binding_references",
  "service_notifications",
  "service_notification_directories",
  "service_receipts",
];
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(path.join(realpathSync(os.tmpdir()), "tmb-botob-runtime-"));
  roots.push(root);
  const managedDir = path.join(root, "botob-releases");
  const staged = path.join(managedDir, VERSION + "-arm64");
  mkdirSync(staged, { recursive: true, mode: 0o700 });
  const executable = path.join(staged, "btb");
  const selection = path.join(managedDir, "selection-arm64.json");
  const metadata = path.join(staged, "release.json");
  const bytes = Buffer.alloc(32);
  bytes.writeUInt32LE(0xfeedfacf, 0);
  bytes.writeUInt32LE(0x0100000c, 4);
  bytes.writeUInt32LE(2, 12);
  const release = {
    version: VERSION,
    arch: "arm64",
    commit: BUILD,
    archiveId: 123,
    checksumId: 456,
    archiveDigest: null,
    checksumDigest: null,
    executableSha256: createHash("sha256").update(bytes).digest("hex"),
  };
  writeFileSync(executable, bytes, { mode: 0o700 });
  writeFileSync(selection, JSON.stringify({ version: VERSION }), { mode: 0o644 });
  writeFileSync(metadata, JSON.stringify(release), { mode: 0o600 });
  const input = { enabled: true, stateDir: root, home: root, botobHome: path.join(root, "store") };
  const runtime = {
    version: 1,
    result: "runtime",
    client: { version: VERSION, build_id: BUILD, supported_schema: SCHEMA },
    store: { state: "present", schema: SCHEMA },
    server: { state: "absent" },
    compatibility: { client_store: "compatible", server_store: "not_applicable" },
  };
  const calls: Array<{
    file: string;
    args: readonly string[];
    options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number };
  }> = [];
  const inspect = (options?: {
    enabled?: boolean;
    platform?: NodeJS.Platform;
    runtime?: object;
    capabilities?: string[];
    raw?: () => Buffer;
    arch?: string;
    active?: boolean;
    stateDir?: string;
  }) => (options?.active ? inspectActiveBotobRuntime : inspectBotobRuntime)({
    ...input, enabled: options?.enabled ?? true, stateDir: options?.stateDir ?? input.stateDir,
  }, {
    platform: options?.platform ?? "darwin",
    arch: options?.arch ?? "arm64",
    probe(file, args, probeOptions) {
      calls.push({ file, args, options: probeOptions });
      if (options?.raw) return options.raw();
      return Buffer.from(JSON.stringify(args[0] === "runtime" ? options?.runtime ?? runtime : {
        version: 1,
        result: "capabilities",
        capabilities: options?.capabilities ?? CAPABILITIES,
      }));
    },
  });
  return { root, managedDir, staged, executable, selection, metadata, bytes, release, input, runtime, calls, inspect };
}

const strictCapabilities = [...CAPABILITIES, "integration_no_migrate_v1"];

function activePin(f: ReturnType<typeof fixture>) {
  return {
    format: 1, executable: f.executable, botobHome: f.input.botobHome, version: VERSION,
    buildId: BUILD, arch: "arm64", executableSha256: f.release.executableSha256,
  };
}

const pinFile = (f: ReturnType<typeof fixture>) => f.input.botobHome + ".tmb-active.json";

test("active inspection keeps the approved build when selection changes or disappears", () => {
  const f = fixture();
  writeFileSync(pinFile(f), JSON.stringify(activePin(f)), { mode: 0o600 });
  writeFileSync(f.selection, JSON.stringify({ version: "0.1.0-dev.24" }));
  const expectActive = () => expect(f.inspect({ active: true, capabilities: strictCapabilities })).toMatchObject({
    status: "ready", integrationNoMigrate: true, version: VERSION, buildId: BUILD, executable: f.executable,
  });
  expectActive();
  rmSync(f.selection);
  expectActive();
  expect(f.calls.map(({ file }) => file)).toEqual(Array(4).fill(f.executable));
});

test("active inspection refuses missing, malformed, linked or mismatched pins before any probe", () => {
  const f = fixture();
  const file = pinFile(f);
  const pin = activePin(f);
  const blocked = () => expect(f.inspect({ active: true, capabilities: strictCapabilities }).status).toBe("blocked");
  blocked();
  for (const invalid of [
    { ...pin, format: 2 }, { ...pin, botobHome: path.join(f.root, "other-store") },
    { ...pin, executable: path.join(f.root, "btb") }, { ...pin, version: "0.1.0-dev.24" },
    { ...pin, buildId: "b".repeat(40) }, { ...pin, executableSha256: "c".repeat(64) }, { ...pin, arch: "x64" },
  ]) {
    writeFileSync(file, JSON.stringify(invalid), { mode: 0o600 });
    blocked();
  }
  writeFileSync(file, JSON.stringify(pin));
  chmodSync(file, 0o644);
  blocked();
  chmodSync(file, 0o600);
  const alternate = path.join(f.root, "alternate-pin");
  linkSync(file, alternate);
  blocked();
  rmSync(file);
  symlinkSync(alternate, file);
  blocked();
  rmSync(file);
  writeFileSync(file, JSON.stringify(pin), { mode: 0o600 });
  expect(f.inspect({ active: true, arch: "x64" }).status).toBe("blocked");
  expect(f.inspect({ active: true, stateDir: path.join(f.root, "different-state") }).status).toBe("blocked");
  expect(f.inspect({ active: true, enabled: false }).status).toBe("disabled");
  expect(f.calls).toEqual([]);
});

test("active inspection requires strict capability and a compatible store and server", () => {
  const f = fixture();
  writeFileSync(pinFile(f), JSON.stringify(activePin(f)), { mode: 0o600 });
  expect(f.inspect({ active: true })).toMatchObject({ status: "blocked", reason: expect.stringContaining("lacks protection") });
  expect(f.calls).toHaveLength(1);
  for (const runtime of [
    { ...f.runtime, store: { state: "present", schema: 9 } },
    { ...f.runtime, server: { state: "legacy", pid: 123, schema: 14 } },
    { ...f.runtime, server: { state: "active", pid: 123, version: VERSION, schema: 14, build_id: "b".repeat(40) },
      compatibility: { client_store: "compatible", server_store: "compatible" } },
  ]) {
    expect(f.inspect({ active: true, capabilities: strictCapabilities, runtime }).status).toBe("blocked");
  }
});

test("the shared-home writer lock is exclusive and is released on errors", () => {
  const f = fixture();
  const home = f.input.botobHome;
  expect(() => withBotobWriterLock(home, () => {
    expect(withBotobWriterLock(home, () => { throw new Error("unexpected writer"); })).toBeUndefined();
    throw new Error("writer error");
  })).toThrow("writer error");
  expect(existsSync(home + ".tmb-writer.lock")).toBe(false);
  expect(withBotobWriterLock(home, () => "acquired")).toBe("acquired");
});

test("uses the verified absolute executable for bounded, credential-free probes against the requested store", () => {
  const f = fixture();
  const result = f.inspect();
  expect(result).toEqual({
    status: "ready",
    integrationNoMigrate: false,
    resumeDelivery: false,
    executable: f.executable,
    managedDir: f.managedDir,
    buildId: BUILD,
    version: VERSION,
    supportedSchema: SCHEMA,
    storeSchema: SCHEMA,
    server: { state: "absent" },
  });
  expect(f.calls.map(call => call.args)).toEqual([["capabilities", "--json"], ["runtime", "--json"]]);
  for (const call of f.calls) {
    expect(call.file).toBe(f.executable);
    expect(call.options).toEqual({
      cwd: f.input.home,
      env: { HOME: f.input.home, BTB_HOME: f.input.botobHome, PATH: "/usr/bin:/bin" },
      timeout: 5_000,
      maxBuffer: 64 * 1024,
    });
  }
});

test("records only the exact advertised no-migration capability without changing read readiness", () => {
  const f = fixture();
  expect(f.inspect()).toMatchObject({ status: "ready", integrationNoMigrate: false });
  expect(f.inspect({ capabilities: [...CAPABILITIES, "integration_no_migrate_v2"] })).toMatchObject({
    status: "ready", integrationNoMigrate: false,
  });
  expect(f.inspect({ capabilities: [...CAPABILITIES, "integration_no_migrate_v1"] })).toMatchObject({
    status: "ready", integrationNoMigrate: true,
  });
});

test("tells whether the client can resume delivery, which neither read readiness nor an active build needs", () => {
  const f = fixture();
  writeFileSync(pinFile(f), JSON.stringify(activePin(f)), { mode: 0o600 });
  for (const active of [false, true]) {
    const resumes = (...extra: string[]) => f.inspect({ active, capabilities: [...strictCapabilities, ...extra] });
    expect(resumes()).toMatchObject({ status: "ready", resumeDelivery: false });
    expect(resumes("resume_delivery_v2")).toMatchObject({ status: "ready", resumeDelivery: false });
    expect(resumes("resume_delivery")).toMatchObject({ status: "ready", resumeDelivery: true });
  }
});

test("does not probe when disabled or when the platform is unsupported", () => {
  const f = fixture();
  expect(f.inspect({ enabled: false })).toEqual({ status: "disabled" });
  expect(f.inspect({ platform: "linux" }).status).toBe("blocked");
  expect(f.calls).toHaveLength(0);
});

test("does not substitute a client for a missing or invalid selection", () => {
  const f = fixture();
  writeFileSync(f.selection, JSON.stringify({ version: "../btb" }));
  expect(f.inspect()).toMatchObject({ status: "blocked" });
  rmSync(f.selection);
  expect(f.inspect()).toMatchObject({ status: "blocked" });
  expect(f.calls).toHaveLength(0);
});

test("rejects an executable or selection symlink, shared state, and writes by other users", () => {
  const f = fixture();
  const other = path.join(f.root, "other");
  writeFileSync(other, f.bytes, { mode: 0o700 });
  rmSync(f.executable);
  symlinkSync(other, f.executable);
  expect(f.inspect().status).toBe("blocked");
  rmSync(f.executable);
  writeFileSync(f.executable, f.bytes, { mode: 0o700 });
  chmodSync(f.managedDir, 0o755);
  expect(f.inspect().status).toBe("blocked");
  chmodSync(f.managedDir, 0o700);
  chmodSync(f.selection, 0o666);
  expect(f.inspect().status).toBe("blocked");
  rmSync(f.selection);
  writeFileSync(other, JSON.stringify({ version: VERSION }));
  symlinkSync(other, f.selection);
  expect(f.inspect().status).toBe("blocked");
  expect(f.calls).toHaveLength(0);
});

test("checks staged metadata, executable integrity, and machine architecture", () => {
  const f = fixture();
  const changed = Buffer.from(f.bytes);
  changed.writeUInt8(1, 31);
  writeFileSync(f.executable, changed);
  expect(f.inspect().status).toBe("blocked");
  changed.writeUInt32LE(0x01000007, 4);
  writeFileSync(f.executable, changed);
  writeFileSync(f.metadata, JSON.stringify({
    ...f.release, executableSha256: createHash("sha256").update(changed).digest("hex"),
  }));
  expect(f.inspect().status).toBe("blocked");
  writeFileSync(f.executable, f.bytes);
  writeFileSync(f.metadata, JSON.stringify({ ...f.release, archiveId: "unverified" }));
  expect(f.inspect().status).toBe("blocked");
  expect(f.calls).toHaveLength(0);
});

test("blocks when the selected client lacks capabilities or reports another build, version, or schema", () => {
  const f = fixture();
  expect(f.inspect({ capabilities: CAPABILITIES.slice(0, -1) }).status).toBe("blocked");
  expect(f.calls).toHaveLength(1);
  for (const client of [
    { ...f.runtime.client, build_id: "b".repeat(40) },
    { ...f.runtime.client, version: "0.1.1" },
    { ...f.runtime.client, supported_schema: SCHEMA - 1 },
  ]) expect(f.inspect({ runtime: { ...f.runtime, client } }).status).toBe("blocked");
});

test("requires an exact active server build, version, and schema", () => {
  const f = fixture();
  const server = { state: "active", pid: 321, version: VERSION, build_id: BUILD, schema: SCHEMA };
  const runtime = { ...f.runtime, server, compatibility: { client_store: "compatible", server_store: "compatible" } };
  expect(f.inspect({ runtime })).toMatchObject({
    status: "ready", server: { state: "active", pid: 321, version: VERSION, buildId: BUILD, schema: SCHEMA },
  });
  for (const candidate of [
    { ...server, build_id: "c".repeat(40) },
    { ...server, build_id: null },
    { ...server, version: "0.1.1" },
    { ...server, schema: SCHEMA - 1 },
    { ...server, pid: -1 },
    { state: "legacy", pid: 321, schema: SCHEMA },
    { state: "unknown" },
  ]) expect(f.inspect({ runtime: { ...runtime, server: candidate } }).status).toBe("blocked");
});

test("reports an absent store for setup only and blocks migrated, newer, or unknown stores", () => {
  const f = fixture();
  const empty = {
    ...f.runtime,
    store: { state: "absent" },
    compatibility: { client_store: "not_applicable", server_store: "not_applicable" },
  };
  expect(f.inspect({ runtime: empty })).toMatchObject({ status: "empty", storeSchema: null });
  expect(f.inspect({ runtime: { ...empty, server: { state: "unknown" } } }).status).toBe("blocked");
  for (const store of [
    { state: "present", schema: SCHEMA - 1 },
    { state: "present", schema: SCHEMA + 1 },
    { state: "unknown" },
  ]) expect(f.inspect({ runtime: { ...f.runtime, store } }).status).toBe("blocked");
});

test("blocks malformed, oversized, or failed diagnostic probes", () => {
  const f = fixture();
  for (const raw of [
    () => Buffer.from("{bad"),
    () => Buffer.alloc(64 * 1024 + 1),
    () => { throw new Error("timed out"); },
  ]) expect(f.inspect({ raw }).status).toBe("blocked");
  expect(f.calls.map(call => call.args[0])).toEqual(["capabilities", "capabilities", "capabilities"]);
});

test.skipIf(process.platform !== "darwin")("hard-stops a selected client that ignores SIGTERM", () => {
  const f = fixture();
  const source = path.join(f.root, "fixture.c");
  const architecture = process.arch === "x64" ? "x64" : "arm64";
  const staged = path.join(f.managedDir, VERSION + "-" + architecture);
  const executable = path.join(staged, "btb");
  mkdirSync(staged, { recursive: true, mode: 0o700 });
  writeFileSync(source, String.raw`
#include <signal.h>
#include <stdio.h>
#include <unistd.h>

int main(void) {
  signal(SIGTERM, SIG_IGN);
  FILE *marker = fopen("probe.pid", "wx");
  if (!marker) return 1;
  fprintf(marker, "%ld\n", (long)getpid());
  fclose(marker);
  sleep(10);
  return 0;
}
`);
  execFileSync("/usr/bin/clang", ["-arch", architecture === "x64" ? "x86_64" : architecture, source, "-o", executable], {
    timeout: 10_000, killSignal: "SIGKILL",
  });
  chmodSync(executable, 0o700);
  writeFileSync(path.join(f.managedDir, "selection-" + architecture + ".json"),
    JSON.stringify({ version: VERSION }), { mode: 0o644 });
  writeFileSync(path.join(staged, "release.json"), JSON.stringify({
    ...f.release, arch: architecture, executableSha256: createHash("sha256").update(readFileSync(executable)).digest("hex"),
  }), { mode: 0o600 });

  const start = performance.now();
  const result = inspectBotobRuntime(f.input);
  const elapsed = performance.now() - start;
  const probePid = Number(readFileSync(path.join(f.root, "probe.pid"), "utf8"));

  expect(result).toMatchObject({ status: "blocked", reason: "The selected BoToB client's runtime diagnostics failed." });
  expect(probePid).toBeGreaterThan(1);
  expect(() => process.kill(probePid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
  expect(elapsed).toBeLessThan(8_000);
});

test("derives a stable service identity for the exact scope and data home", () => {
  const f = fixture();
  const scope = path.join(f.root, "scope");
  mkdirSync(scope);
  const identity = botobServiceIdentity(f.managedDir, scope, f.input.botobHome)!;
  expect(identity.service).toMatch(/^tmb-[0-9a-f]{60}$/);
  expect(path.dirname(identity.credentialFile)).toBe(path.join(f.managedDir, "services"));
  expect(botobServiceIdentity(f.managedDir, scope, f.input.botobHome)).toEqual(identity);
  expect(botobServiceIdentity(f.managedDir, f.root, f.input.botobHome)).not.toEqual(identity);
  const otherStore = path.join(f.root, "other-store");
  mkdirSync(otherStore, { mode: 0o700 });
  const otherIdentity = botobServiceIdentity(f.managedDir, scope, otherStore)!;
  expect(otherIdentity.service).not.toBe(identity.service);
  expect(otherIdentity.credentialFile).not.toBe(identity.credentialFile);
  const alias = path.join(f.root, "alias");
  symlinkSync(scope, alias);
  expect(botobServiceIdentity(f.managedDir, alias, f.input.botobHome)).toBeNull();
});

test("rejects relative, symlinked and shared data homes", () => {
  const f = fixture();
  const store = f.input.botobHome;
  mkdirSync(store, { mode: 0o700 });
  const alias = path.join(f.root, "store-alias");
  symlinkSync(store, alias);
  const shared = path.join(f.root, "shared");
  mkdirSync(shared);
  chmodSync(shared, 0o777);
  const publicStore = path.join(f.root, "public-store");
  mkdirSync(publicStore, { mode: 0o755 });
  for (const home of ["", "store", alias, path.join(shared, "missing"), publicStore]) {
    expect(botobServiceIdentity(f.managedDir, f.root, home)).toBeNull();
  }
});

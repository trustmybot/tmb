import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { botobProgramIdentity, botobServiceIdentity, inspectBotobRuntime, withBotobWriterLock } from "../../../src/cli/program/botob-runtime.ts";
import { BTB_BUILD, BTB_CAPABILITIES, BTB_VERSION, capabilitiesAnswer, machHeader, runtimeAnswer } from "../../lib/shared-btb.ts";

setDefaultTimeout(30_000);

const SCHEMA = 14;
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Probe = NonNullable<NonNullable<Parameters<typeof inspectBotobRuntime>[1]>["probe"]>;

function fixture() {
  const root = mkdtempSync(path.join(realpathSync(os.tmpdir()), "tmb-botob-runtime-"));
  roots.push(root);
  const managedDir = path.join(root, "botob-releases");
  mkdirSync(managedDir, { mode: 0o700 });
  const folder = path.join(root, ".local", "bin");
  const executable = path.join(folder, "btb");
  mkdirSync(folder, { recursive: true, mode: 0o755 });
  const place = (bytes = machHeader("arm64"), mode = 0o755) => {
    rmSync(executable, { force: true });
    writeFileSync(executable, bytes);
    chmodSync(executable, mode);
  };
  place();
  const input = { enabled: true, home: root, botobHome: path.join(root, "store") };
  const calls: { file: string; args: readonly string[]; options: Parameters<Probe>[2] }[] = [];
  const inspect = ({ enabled = true, platform = "darwin", arch = "arm64", user, capabilities = BTB_CAPABILITIES, runtime = {}, raw, home = root, botobHome = input.botobHome }: {
    enabled?: boolean; platform?: NodeJS.Platform; arch?: string; user?: number; capabilities?: readonly string[]; runtime?: object;
    raw?: () => Buffer; home?: string; botobHome?: string;
  } = {}) => inspectBotobRuntime({ enabled, home, botobHome }, {
    platform, arch, ...(user === undefined ? {} : { user }),
    probe(file, args, options) {
      calls.push({ file, args, options });
      return raw ? raw() : Buffer.from(JSON.stringify(args[0] === "runtime" ? runtimeAnswer(runtime) : capabilitiesAnswer(capabilities)));
    },
  });
  return { root, managedDir, folder, executable, place, input, calls, inspect };
}

const activeServer = { state: "active", pid: 321, version: BTB_VERSION, build_id: BTB_BUILD, schema: SCHEMA };
const bothCompatible = { client_store: "compatible", server_store: "compatible" };

test("asks only the shared program below HOME, with bounded and credential-free probes against the requested store", () => {
  const f = fixture();
  expect(f.inspect()).toEqual({
    status: "ready", resumeDelivery: false, capabilities: BTB_CAPABILITIES, executable: f.executable, identity: botobProgramIdentity(f.root)!,
    buildId: BTB_BUILD, version: BTB_VERSION, supportedSchema: SCHEMA, storeSchema: SCHEMA, server: { state: "absent" },
  });
  expect(f.calls.map(call => call.args)).toEqual([["capabilities", "--json"], ["runtime", "--json"]]);
  for (const call of f.calls) {
    expect(call.file).toBe(f.executable);
    expect(call.options).toEqual({
      cwd: f.root, env: { HOME: f.root, BTB_HOME: f.input.botobHome, PATH: "/usr/bin:/bin" }, timeout: 5_000, maxBuffer: 64 * 1024,
    });
  }
});

test("never runs what an earlier build staged, selected or pinned", () => {
  const f = fixture();
  const staged = path.join(f.managedDir, `${BTB_VERSION}-arm64`);
  mkdirSync(staged, { mode: 0o700 });
  writeFileSync(path.join(staged, "btb"), machHeader("arm64"), { mode: 0o700 });
  writeFileSync(path.join(f.managedDir, "selection-arm64.json"), JSON.stringify({ version: BTB_VERSION }));
  writeFileSync(f.input.botobHome + ".tmb-active.json", "{}", { mode: 0o600 });
  rmSync(f.executable);
  expect(f.inspect()).toMatchObject({ status: "blocked", code: "program_missing" });
  expect(f.calls).toEqual([]);
});

describe("the program file", () => {
  test.each<[string, string, (f: ReturnType<typeof fixture>) => void]>([
    ["missing", "program_missing", f => rmSync(f.executable)],
    ["missing with its folder", "program_missing", f => rmSync(f.folder, { recursive: true })],
    ["a link to a good program", "program_unsafe", f => { renameSync(f.executable, f.executable + ".real"); symlinkSync(f.executable + ".real", f.executable); }],
    ["a link to nothing", "program_unsafe", f => { rmSync(f.executable); symlinkSync(f.executable + ".gone", f.executable); }],
    ["a folder", "program_unsafe", f => { rmSync(f.executable); mkdirSync(f.executable); }],
    ["writable by its group", "program_unsafe", f => f.place(undefined, 0o775)],
    ["writable by others", "program_unsafe", f => f.place(undefined, 0o757)],
    ["not executable", "program_unsafe", f => f.place(undefined, 0o644)],
    ["in a folder that others can write", "program_unsafe", f => chmodSync(f.folder, 0o777)],
    ["of another architecture", "program_architecture", f => f.place(machHeader("x64"))],
    ["a script", "program_architecture", f => f.place(Buffer.from("#!/bin/sh\n"))],
    ["empty", "program_architecture", f => f.place(Buffer.alloc(0))],
  ])("that is %s is refused as %s and not run", (_name, code, spoil) => {
    const f = fixture();
    spoil(f);
    expect(f.inspect()).toEqual({ status: "blocked", code, reason: expect.stringContaining("~/.local/bin/btb") } as never);
    expect(f.calls).toEqual([]);
  });

  test("of another user is refused and not run", () => {
    const f = fixture();
    expect(f.inspect({ user: process.geteuid!() + 1 })).toMatchObject({ status: "blocked", code: "program_unsafe" });
    expect(f.calls).toEqual([]);
  });

  test("may be below folders that are links, and the real folder is the one checked", () => {
    const f = fixture();
    const elsewhere = path.join(f.root, "elsewhere");
    renameSync(path.join(f.root, ".local"), elsewhere);
    symlinkSync(elsewhere, path.join(f.root, ".local"));
    expect(f.inspect()).toMatchObject({ status: "ready", executable: f.executable });
    chmodSync(path.join(elsewhere, "bin"), 0o775);
    expect(f.inspect()).toMatchObject({ status: "blocked", code: "program_unsafe" });
  });

  test("replaced while it answers is not judged by the answers of the one before, and the next look takes the new one", () => {
    const f = fixture();
    const before = botobProgramIdentity(f.root);
    expect(f.inspect({ raw: () => { f.place(Buffer.concat([machHeader("arm64"), Buffer.from("new")])); return Buffer.from("{}"); } }))
      .toMatchObject({ status: "blocked", code: "program_changed" });
    const after = f.inspect();
    expect(after).toMatchObject({ status: "ready", identity: botobProgramIdentity(f.root)! });
    expect(botobProgramIdentity(f.root)).not.toBe(before);
  });

  test("has no identity when it is missing or unsafe", () => {
    const f = fixture();
    chmodSync(f.executable, 0o777);
    expect(botobProgramIdentity(f.root)).toBeNull();
    rmSync(f.executable);
    expect(botobProgramIdentity(f.root)).toBeNull();
  });
});

test.each(BTB_CAPABILITIES)("a program without the capability %s is too old", missing => {
  const f = fixture();
  expect(f.inspect({ capabilities: [...BTB_CAPABILITIES.filter(name => name !== missing), missing + "_v2"] })).toMatchObject({ status: "blocked", code: "program_outdated" });
  expect(f.calls).toHaveLength(1);
});

test("tells whether the client can resume delivery, which a usable program need not", () => {
  const f = fixture();
  const resumes = (...extra: string[]) => f.inspect({ capabilities: [...BTB_CAPABILITIES, ...extra] });
  expect(resumes()).toMatchObject({ status: "ready", resumeDelivery: false });
  expect(resumes("resume_delivery_v2")).toMatchObject({ status: "ready", resumeDelivery: false });
  expect(resumes("resume_delivery")).toMatchObject({ status: "ready", resumeDelivery: true });
});

test("reports the version and build the client names, with none for a build from source", () => {
  const f = fixture();
  const client = { version: "0.2.0", build_id: null, supported_schema: SCHEMA };
  expect(f.inspect({ runtime: { client } })).toMatchObject({ status: "ready", version: "0.2.0", buildId: null });
  for (const wrong of [{ ...client, version: "newest" }, { ...client, build_id: 7 }, { ...client, supported_schema: "14" }]) {
    expect(f.inspect({ runtime: { client: wrong } })).toMatchObject({ status: "blocked", code: "program_unanswered" });
  }
  expect(f.inspect({ runtime: { client: { ...client, supported_schema: SCHEMA - 1 } } })).toMatchObject({ status: "blocked", code: "program_outdated", version: "0.2.0" });
});

test("accepts a newer schema that the client and the store share", () => {
  const f = fixture();
  expect(f.inspect({ runtime: { client: { version: "0.2.0", build_id: BTB_BUILD, supported_schema: 15 }, store: { state: "present", schema: 15 } } }))
    .toMatchObject({ status: "ready", supportedSchema: 15, storeSchema: 15 });
});

test.each<[string, object]>([
  ["the same version and build", {}],
  ["another version", { version: "0.1.1" }],
  ["another build", { build_id: "c".repeat(40) }],
  ["a build from source", { build_id: null }],
])("accepts an active server of %s with a compatible store", (_name, over) => {
  const f = fixture();
  const server = { ...activeServer, ...over };
  expect(f.inspect({ runtime: { server, compatibility: bothCompatible } })).toMatchObject({
    status: "ready", server: { state: "active", pid: 321, version: server.version, buildId: server.build_id, schema: SCHEMA },
  });
});

test.each<[string, object, object?]>([
  ["another schema", { ...activeServer, schema: SCHEMA - 1 }],
  ["an incompatible store", activeServer, { client_store: "compatible", server_store: "incompatible" }],
  ["an invalid process", { ...activeServer, pid: -1 }],
  ["a legacy protocol", { state: "legacy", pid: 321, schema: SCHEMA }],
  ["an unknown state", { state: "unknown" }],
])("refuses a server with %s", (_name, server, compatibility = bothCompatible) => {
  const f = fixture();
  expect(f.inspect({ runtime: { server, compatibility } })).toMatchObject({ status: "blocked", code: "server_unusable", storeSchema: SCHEMA });
});

test("reports an absent store as empty, and refuses an older, newer, unknown or incompatible one", () => {
  const f = fixture();
  const absent = { store: { state: "absent" }, compatibility: { client_store: "not_applicable", server_store: "not_applicable" } };
  expect(f.inspect({ runtime: absent })).toMatchObject({ status: "empty", storeSchema: null });
  for (const runtime of [
    { ...absent, server: { state: "unknown" } },
    { store: { state: "present", schema: SCHEMA - 1 } },
    { store: { state: "present", schema: SCHEMA + 1 } },
    { store: { state: "unknown" } },
    { compatibility: { client_store: "incompatible", server_store: "not_applicable" } },
  ]) expect(f.inspect({ runtime })).toMatchObject({ status: "blocked", code: "store_unusable", version: BTB_VERSION });
});

test("blocks malformed, oversized, or failed diagnostic probes", () => {
  const f = fixture();
  for (const raw of [
    () => Buffer.from("{bad"),
    () => Buffer.alloc(64 * 1024 + 1),
    () => { throw new Error("timed out"); },
  ]) expect(f.inspect({ raw })).toMatchObject({ status: "blocked", code: "program_unanswered" });
  expect(f.calls.map(call => call.args[0])).toEqual(["capabilities", "capabilities", "capabilities"]);
});

test("does not probe when disabled, on another platform, or with an unsafe HOME or data folder", () => {
  const f = fixture();
  expect(f.inspect({ enabled: false })).toEqual({ status: "disabled" });
  expect(f.inspect({ platform: "linux" })).toMatchObject({ status: "blocked", code: "platform_unsupported" });
  const shared = path.join(f.root, "shared");
  mkdirSync(shared, { mode: 0o755 });
  for (const folders of [{ home: "relative" }, { home: f.root + "/" }, { botobHome: "store" }, { botobHome: shared }, { botobHome: path.join(f.root, "none", "store") }]) {
    expect(f.inspect(folders)).toMatchObject({ status: "blocked", code: "folders_unsafe" });
  }
  expect(f.calls).toEqual([]);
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

test.skipIf(process.platform !== "darwin")("hard-stops a selected client that ignores SIGTERM", () => {
  const f = fixture();
  const source = path.join(f.root, "fixture.c");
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
  execFileSync("/usr/bin/clang", ["-arch", process.arch === "x64" ? "x86_64" : "arm64", source, "-o", f.executable], {
    timeout: 10_000, killSignal: "SIGKILL",
  });
  const start = performance.now();
  const result = inspectBotobRuntime(f.input);
  const elapsed = performance.now() - start;
  const probePid = Number(readFileSync(path.join(f.root, "probe.pid"), "utf8"));

  expect(result).toMatchObject({ status: "blocked", code: "program_unanswered" });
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

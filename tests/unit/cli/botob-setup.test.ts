import { Database } from "bun:sqlite";
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { activateSelectedBotob, lastBotobActivation } from "../../../src/cli/program/botob-activation.ts";
import { setupBotobForTerminal } from "../../../src/cli/program/botob-setup.ts";
import { botobServiceIdentity, readBotobPin, type BotobRuntime } from "../../../src/cli/program/botob-runtime.ts";
import { openRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const roots: string[] = [];
const credentialContents = "0123456789abcdef0123456789abcdef\n";
const capabilities = [
  "enrollment", "integration_enrollment", "enrollment_binding_references", "service_notifications",
  "service_notification_directories", "service_receipts",
];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(botob: { enabled?: boolean; deliver_requests?: boolean } | null = { enabled: true, deliver_requests: true }) {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), "tmb-botob-setup-"));
  roots.push(root);
  const scope = path.join(root, "launch");
  const unrelated = path.join(root, "outside");
  const link = path.join(root, "project-link");
  const managedDir = path.join(root, "botob-releases");
  for (const dir of [scope, unrelated, managedDir]) mkdirSync(dir, { mode: 0o700 });
  symlinkSync(scope, link);
  const record = openRecord(botob === null ? { base_branch: "main" } : { botob }, scope);
  const recordFile = record.path;
  record.close();
  const version = "0.1.0-dev.23.gh23";
  const buildId = "a".repeat(40);
  const selection = path.join(managedDir, "selection-arm64.json");
  const bytes = Buffer.alloc(32);
  bytes.writeUInt32LE(0xfeedfacf, 0);
  bytes.writeUInt32LE(0x0100000c, 4);
  bytes.writeUInt32LE(2, 12);
  const executableSha256 = createHash("sha256").update(bytes).digest("hex");
  function stage(tag: string, commit: string) {
    const staged = path.join(managedDir, tag + "-arm64");
    const file = path.join(staged, "btb");
    mkdirSync(staged, { mode: 0o700 });
    writeFileSync(file, bytes, { mode: 0o700 });
    writeFileSync(path.join(staged, "release.json"), JSON.stringify({
      version: tag, commit, arch: "arm64", archiveId: 1, checksumId: 2, archiveDigest: null, checksumDigest: null, executableSha256,
    }), { mode: 0o600 });
    writeFileSync(selection, JSON.stringify({ version: tag }), { mode: 0o644 });
    return file;
  }
  const executable = stage(version, buildId);
  const helper = path.join(managedDir, "enrollment", "tmb-codex-enrollment");
  const botobHome = path.join(root, "bo-to-b-home");
  const pinFile = botobHome + ".tmb-active.json";
  const pin = { format: 1, botobHome, executable, version, buildId, arch: "arm64", executableSha256 } as const;
  writeFileSync(pinFile, JSON.stringify(pin), { mode: 0o600 });
  const identity = botobServiceIdentity(managedDir, scope, botobHome)!;
  const output: string[] = [];
  const errors: string[] = [];
  const calls: unknown[][] = [];
  const runtime: Parameters<typeof setupBotobForTerminal>[0] = {
    compiled: true, installed: path.join(root, "tmb-dev"), attended: true,
    ports: { platform: "darwin", pid: 1 },
    env: { HOME: root, BTB_HOME: botobHome, PATH: "/untrusted-path", UNRELATED_SECRET: "private" },
    cwd: () => link,
    out: line => output.push(line),
    err: line => errors.push(line),
  };
  const updater: Parameters<typeof setupBotobForTerminal>[1] = {
    active: true,
    program: { channel: "dev" },
    options: { stateDir: root },
  };
  const ready = {
    status: "ready", integrationNoMigrate: true, managedDir, executable, version, buildId,
    supportedSchema: 14, storeSchema: 14, server: { state: "absent" },
  } as const satisfies BotobRuntime;
  const empty = { ...ready, status: "empty", storeSchema: null } as const satisfies BotobRuntime;
  const reports: BotobRuntime[] = [];
  let probed: BotobRuntime = ready;
  const ports: NonNullable<Parameters<typeof setupBotobForTerminal>[3]> = {
    foreground: () => true,
    runtimePorts: {
      arch: "arm64", platform: "darwin",
      probe: (_file, args, options) => {
        if (args[0] === "capabilities") {
          calls.push(["probe", { enabled: true, stateDir: root, home: options.env.HOME, botobHome: options.env.BTB_HOME }]);
          probed = reports.shift() ?? ready;
          return Buffer.from(JSON.stringify({
            version: 1, result: "capabilities",
            capabilities: "integrationNoMigrate" in probed && !probed.integrationNoMigrate
              ? capabilities : [...capabilities, "integration_no_migrate_v1"],
          }));
        }
        if (probed.status === "disabled") throw new Error("Unexpected disabled report");
        const server = probed.server?.state === "active" ? { ...probed.server, build_id: probed.server.buildId } : probed.server;
        return Buffer.from(JSON.stringify({
          version: 1, result: "runtime",
          client: { version: probed.version, build_id: probed.buildId, supported_schema: probed.supportedSchema },
          store: probed.status === "empty" ? { state: "absent" } : { state: "present", schema: probed.storeSchema },
          server,
          compatibility: {
            client_store: probed.status === "empty" ? "not_applicable" : "compatible",
            server_store: server?.state === "active" ? "compatible" : "not_applicable",
          },
        }));
      },
    },
    helper: dir => {
      calls.push(["helper", dir]);
      return helper;
    },
    grant: (file, args, options) => {
      calls.push(["grant", file, args, options]);
      if (args[0] === "service-enroll") writeFileSync(args[2]!, credentialContents, { flag: "wx", mode: 0o600 });
      return true;
    },
  };
  const run = (checkOnly = false) => setupBotobForTerminal(runtime, updater, { checkOnly }, ports);
  const activate = (env: NodeJS.ProcessEnv = {}) =>
    activateSelectedBotob({ env, scope, stateDir: root, home: root, botobHome: runtime.env.BTB_HOME! }, ports.runtimePorts);
  return { run, activate, runtime, updater, ports, ready, empty, reports, calls, output, errors, executable, helper, root, botobHome, managedDir, scope, unrelated, identity, recordFile, pin, pinFile, stage };
}

test("authorization waits for the selected build and never activates it", () => {
  const f = fixture();
  rmSync(f.pinFile);
  f.run();
  expect(f.calls).toEqual([]);
  expect(existsSync(f.pinFile)).toBe(false);
  expect(f.output.join("\n")).toContain("authorization waits until the selected build");
});

test("the first selected build becomes active without a grant, and setup then asks for each grant", () => {
  const f = fixture();
  rmSync(f.pinFile);
  f.reports.push(f.empty, f.empty);
  expect(f.activate()).toEqual({ status: "activated", version: f.pin.version });
  expect(readBotobPin(f.botobHome)).toEqual(f.pin);
  expect(f.calls.map(call => call[0])).toEqual(["probe", "probe"]);
  expect(existsSync(f.identity.credentialFile + ".enrollment")).toBe(false);
  expect(lastBotobActivation(f.root)).toMatchObject({ status: "activated", version: f.pin.version, botobHome: f.botobHome });

  f.calls.length = 0;
  expect(f.activate()).toEqual({ status: "unchanged" });
  expect(f.calls).toEqual([]);
  f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper", "grant", "probe", "grant"]);
  expect(f.errors).toEqual([]);
});

type Fixture = ReturnType<typeof fixture>;
const later = { version: "0.1.0-dev.24", buildId: "b".repeat(40) };
const activeServer = { state: "active", pid: 99, schema: 14, ...later } as const;

function onProbe(f: Fixture, at: number, change: () => void): () => void {
  const ports = f.ports.runtimePorts!;
  const probe = ports.probe!;
  let count = 0;
  ports.probe = (...args) => {
    if (args[1][0] === "capabilities" && ++count === at) change();
    return probe(...args);
  };
  return () => { ports.probe = probe; };
}

test.each<[string, (f: Fixture, candidate: Fixture["ready"]) => () => void]>([
  ["a server runs", (f, candidate) => { f.reports.push({ ...candidate, server: activeServer }); return () => {}; }],
  ["a server starts during verification", (f, candidate) => { f.reports.push(candidate, { ...candidate, server: activeServer }); return () => {}; }],
  ["the server is unknown", (f, candidate) => { f.reports.push({ ...candidate, status: "blocked", reason: "", server: { state: "unknown" } }); return () => {}; }],
  ["the store schema differs", (f, candidate) => { f.reports.push({ ...candidate, status: "blocked", reason: "", storeSchema: 9 }); return () => {}; }],
  ["the build can migrate the store", (f, candidate) => { f.reports.push({ ...candidate, integrationNoMigrate: false } as never); return () => {}; }],
  ["a writer is busy", f => {
    const lock = f.botobHome + ".tmb-writer.lock";
    mkdirSync(lock, { mode: 0o700 });
    return () => rmSync(lock, { recursive: true });
  }],
  ["the selection is being updated", f => {
    const lock = path.join(f.managedDir, "selection.lock");
    writeFileSync(lock, String(process.pid));
    return () => rmSync(lock);
  }],
  ["the executable is damaged", (f, candidate) => {
    const bytes = readFileSync(candidate.executable);
    writeFileSync(candidate.executable, "damaged");
    return () => writeFileSync(candidate.executable, bytes);
  }],
  ["the selection changes before the lock", f => onProbe(f, 1, () => { f.stage("0.1.0-dev.25", "c".repeat(40)); })],
  ["the selection changes under the lock", f => onProbe(f, 2, () => { f.stage("0.1.0-dev.25", "c".repeat(40)); })],
])("keeps the earlier pin when %s, then activates at the next try", (_name, prevent) => {
  const f = fixture();
  const before = readFileSync(f.pinFile);
  const executable = f.stage(later.version, later.buildId);
  const candidate = { ...f.ready, ...later, executable } as unknown as Fixture["ready"];
  const clear = prevent(f, candidate);
  expect(f.activate()).toMatchObject({ status: "waiting", version: later.version });
  expect(readFileSync(f.pinFile)).toEqual(before);
  expect(lastBotobActivation(f.root)).toMatchObject({ status: "waiting", version: later.version });

  clear();
  const selected = JSON.parse(readFileSync(path.join(f.managedDir, "selection-arm64.json"), "utf8")).version;
  const retried = selected === later.version ? candidate
    : { ...candidate, version: selected, buildId: "c".repeat(40), executable: path.join(f.managedDir, selected + "-arm64", "btb") };
  f.reports.splice(0, f.reports.length, retried, retried);
  expect(f.activate()).toEqual({ status: "activated", version: selected });
  expect(readBotobPin(f.botobHome)?.version).toBe(selected);
  expect(existsSync(f.botobHome + ".tmb-writer.lock")).toBe(false);
  expect(existsSync(path.join(f.managedDir, "selection.lock"))).toBe(false);
});

test.each([["unset", null], ["empty", {}]])("a project whose setting is %s activates the build and is asked for the enrollment grant alone", (_name, botob) => {
  const f = fixture(botob);
  rmSync(f.pinFile);
  expect(f.activate()).toEqual({ status: "activated", version: f.pin.version });
  f.calls.length = 0;
  f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper", "grant"]);
  expect(existsSync(f.identity.credentialFile)).toBe(false);
  expect(f.errors).toEqual([]);
});

test("activation leaves a project with no config file alone", () => {
  const f = fixture(null);
  rmSync(f.pinFile);
  rmSync(path.join(path.dirname(f.recordFile), "config.toml"));
  expect(f.activate()).toEqual({ status: "skipped" });
  expect(f.calls).toEqual([]);
});

test("activation leaves a disabled project, an opt-out and an unsafe pin alone", () => {
  const off = fixture({ enabled: false, deliver_requests: true });
  rmSync(off.pinFile);
  expect(off.activate()).toEqual({ status: "skipped" });
  const f = fixture();
  rmSync(f.pinFile);
  for (const name of ["TMB_NO_UPDATE", "TMB_NO_BOTOB_INSTALL"]) expect(f.activate({ [name]: "1" })).toEqual({ status: "skipped" });
  for (const each of [off, f]) {
    expect(each.calls).toEqual([]);
    expect(existsSync(each.pinFile)).toBe(false);
    expect(lastBotobActivation(each.root)).toBeNull();
  }
  writeFileSync(f.pinFile, "{}", { mode: 0o600 });
  expect(f.activate()).toMatchObject({ status: "waiting" });
  expect(f.calls).toEqual([]);
  expect(readFileSync(f.pinFile, "utf8")).toBe("{}");
});

test("disabling the project during verification prevents the switch", () => {
  const f = fixture();
  rmSync(f.pinFile);
  onProbe(f, 2, () => writeFileSync(path.join(path.dirname(f.recordFile), "config.toml"), "[botob]\nenabled = false\n"));
  expect(f.activate()).toEqual({ status: "skipped" });
  expect(existsSync(f.pinFile)).toBe(false);
});

test("withholds fixture grants when the runtime does not advertise the strict contract", () => {
  const f = fixture();
  f.reports.push({ ...f.empty, integrationNoMigrate: false });
  f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe"]);
  expect(f.errors).toEqual(["BoToB setup paused. The active BoToB client lacks protection against automatic store migration."]);
});

test("does not retry without protection when a legacy store appears during an owner prompt", () => {
  const f = fixture();
  const storeFile = path.join(f.root, "simulated-store-schema");
  f.reports.push(f.empty);
  f.ports.grant = (_, args) => {
    f.calls.push(["grant", args]);
    writeFileSync(storeFile, "9");
    if (args.at(-1) === "--no-migrate") return false;
    writeFileSync(storeFile, "14");
    return true;
  };
  f.run();
  expect(readFileSync(storeFile, "utf8")).toBe("9");
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper", "grant"]);
  expect(f.calls.at(-1)).toEqual(["grant", ["enrollment-authorize", f.scope, f.helper, "--no-migrate"]]);
  expect(f.errors.join("\n")).toContain("did not confirm owner authorization");
});

test("does not offer service approval when the strict capability disappears after enrollment", () => {
  const f = fixture();
  f.reports.push(f.ready, { ...f.ready, integrationNoMigrate: false });
  f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper", "grant", "probe"]);
  expect(f.errors.join("\n")).toContain("selected runtime is no longer verified");
});

test("requests the two owner approvals separately through the verified build and canonical project", () => {
  const f = fixture();
  f.reports.push(f.empty, f.ready);
  f.run();
  const env = { HOME: f.root, BTB_HOME: f.botobHome, PATH: "/usr/bin:/bin" };
  const probe = ["probe", { enabled: true, stateDir: f.root, home: f.root, botobHome: f.botobHome }];
  expect(f.calls).toEqual([
    probe,
    ["helper", f.managedDir],
    ["grant", f.executable, ["enrollment-authorize", f.scope, f.helper, "--no-migrate"], { cwd: f.scope, env }],
    probe,
    ["grant", f.executable, ["service-enroll", f.identity.service, f.identity.credentialFile, "--directory", f.scope, "--no-migrate"], { cwd: f.scope, env }],
  ]);
  expect(f.output.join("\n")).toContain(f.ready.buildId);
  expect(f.output.join("\n")).toContain("no store, server absent");
  expect(f.output.join("\n")).toContain("confirmed the owner's authorization for TMB wake delivery");
  expect(f.errors).toEqual([]);
  expect(f.output.join("\n")).not.toContain(credentialContents.trim());
  expect(readFileSync(f.identity.credentialFile, "utf8")).toBe(credentialContents);
});

test("skips prior approvals while acknowledging that revocation can invalidate them", () => {
  const f = fixture();
  f.run();
  f.calls.length = 0;
  f.output.length = 0;
  f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper"]);
  const marker = lstatSync(f.identity.credentialFile + ".enrollment");
  expect(marker.mode & 0o7777).toBe(0o600);
  expect(marker).toMatchObject({ nlink: 1, size: 0 });
  expect(f.output.join("\n")).toContain("checks whether the authorization still applies");
  expect(f.output.join("\n")).toContain("does not establish that the service grant is still active");
  expect(readFileSync(f.identity.credentialFile, "utf8")).toBe(credentialContents);
});

test.each(["read-only", "executable", "public", "hard-linked", "symbolic link", "nonempty"] as const)(
  "refuses the %s enrollment approval record before requesting service authorization",
  kind => {
    const f = fixture();
    const marker = f.identity.credentialFile + ".enrollment";
    const other = f.identity.credentialFile + ".fixture";
    mkdirSync(path.dirname(marker), { mode: 0o700 });
    if (kind === "hard-linked" || kind === "symbolic link") {
      writeFileSync(other, "", { mode: 0o600 });
      if (kind === "hard-linked") linkSync(other, marker);
      else symlinkSync(other, marker);
    } else {
      const mode = kind === "read-only" ? 0o400 : kind === "executable" ? 0o700 : kind === "public" ? 0o644 : 0o600;
      writeFileSync(marker, kind === "nonempty" ? "unexpected content" : "");
      chmodSync(marker, mode);
    }
    const before = lstatSync(marker);
    const contents = readFileSync(marker);
    f.run();
    expect(f.calls.filter(call => call[0] === "grant")).toEqual([]);
    expect(f.errors.join("\n")).toContain("local enrollment approval record is unsafe");
    expect(lstatSync(marker)).toMatchObject({ ino: before.ino, mode: before.mode, nlink: before.nlink });
    expect(readFileSync(marker)).toEqual(contents);
    expect(existsSync(f.identity.credentialFile)).toBe(false);
  },
);

test("keeps separate owner approvals and credentials for stores A and B", () => {
  const f = fixture();
  const legacyDir = path.dirname(f.identity.credentialFile);
  mkdirSync(legacyDir, { mode: 0o700 });
  const digest = (value: string) => createHash("sha256").update(value).digest("hex");
  const legacyCredential = path.join(legacyDir, digest(f.scope) + ".key");
  const legacyMarker = legacyCredential + "." + digest(f.botobHome) + ".enrollment";
  writeFileSync(legacyCredential, "a".repeat(32), { mode: 0o600 });
  writeFileSync(legacyMarker, "", { mode: 0o600 });

  const secondHome = path.join(f.root, "other-store");
  const secondIdentity = botobServiceIdentity(f.managedDir, f.scope, secondHome)!;
  const grants = () => f.calls.filter(call => call[0] === "grant").map(call => call[2]);
  f.run();
  expect(grants()).toEqual([
    ["enrollment-authorize", f.scope, f.helper, "--no-migrate"],
    ["service-enroll", f.identity.service, f.identity.credentialFile, "--directory", f.scope, "--no-migrate"],
  ]);

  f.calls.length = 0;
  f.runtime.env.BTB_HOME = secondHome;
  expect(f.activate().status).toBe("activated");
  f.calls.length = 0;
  f.run();
  expect(grants()).toEqual([
    ["enrollment-authorize", f.scope, f.helper, "--no-migrate"],
    ["service-enroll", secondIdentity.service, secondIdentity.credentialFile, "--directory", f.scope, "--no-migrate"],
  ]);
  expect(secondIdentity.credentialFile).not.toBe(f.identity.credentialFile);

  f.calls.length = 0;
  f.runtime.env.BTB_HOME = f.botobHome;
  f.run();
  expect(grants()).toEqual([]);
  expect(readFileSync(f.identity.credentialFile, "utf8")).toBe(credentialContents);
  expect(readFileSync(secondIdentity.credentialFile, "utf8")).toBe(credentialContents);
  expect(readFileSync(legacyCredential, "utf8")).toBe("a".repeat(32));
  expect(readFileSync(legacyMarker, "utf8")).toBe("");
});

test("leaves setup unconfirmed when enrollment is denied or interrupted", () => {
  const f = fixture();
  f.ports.grant = (_, args) => {
    f.calls.push([args[0]]);
    return false;
  };
  f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper", "enrollment-authorize"]);
  expect(f.errors.join("\n")).toContain("did not confirm owner authorization for Codex enrollment");
  expect(f.output.join("\n")).not.toContain("confirmed the owner's");
});

test("retries only service approval after the owner accepts enrollment and declines delivery", () => {
  const f = fixture();
  f.ports.grant = (_, args) => {
    f.calls.push([args[0]]);
    return args[0] === "enrollment-authorize";
  };
  f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper", "enrollment-authorize", "probe", "service-enroll"]);
  expect(f.output.join("\n")).toContain("confirmed the owner's Codex enrollment authorization");
  expect(f.errors.join("\n")).toContain("did not confirm authorization for TMB wake delivery");
  f.calls.length = 0;
  f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper", "probe", "service-enroll"]);
});

test("reports an incompatible schema and server without running grant operations", () => {
  const f = fixture();
  f.reports.push({
    ...f.ready, status: "blocked", storeSchema: 9, reason: "Store schema differs",
    server: { state: "active", pid: 22, schema: 9, version: "0.1.0", buildId: null },
  });
  f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe"]);
  expect(f.output.join("\n")).toContain("store schema 9, server 0.1.0, build unreported, schema 9, PID 22");
  expect(f.errors.join("\n")).toContain("schema differs");
});

test("stops before service approval when the runtime changes between prompts", () => {
  const f = fixture();
  f.reports.push(f.ready, { ...f.ready, buildId: "b".repeat(40) });
  f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper", "grant", "probe"]);
  expect(f.errors.join("\n")).toContain("selected runtime is no longer verified");
});

test("honors the service delivery switch independently of enrollment", () => {
  const f = fixture({ enabled: true, deliver_requests: false });
  f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper", "grant"]);
  expect(f.output.join("\n")).toContain("confirmed the owner's Codex enrollment authorization");
  expect(f.errors).toEqual([]);
});

test.each([false, true])("preserves an older TMB record during setup when opt-in is %s", enabled => {
  const f = fixture({ enabled, deliver_requests: true });
  const old = new Database(f.recordFile);
  try {
    old.run("DROP TABLE botob_wake_routes; DROP TABLE botob_bindings; PRAGMA user_version = 77");
  } finally {
    old.close();
  }
  const recordDir = path.dirname(f.recordFile);
  const filesBefore = readdirSync(recordDir).sort();
  const bytesBefore = filesBefore.map(file => readFileSync(path.join(recordDir, file)));
  rmSync(f.pinFile);
  f.activate();
  f.run();
  expect(readdirSync(recordDir).sort()).toEqual(filesBefore);
  expect(filesBefore.map(file => readFileSync(path.join(recordDir, file)))).toEqual(bytesBefore);
  const kept = new Database(f.recordFile, { readonly: true });
  try {
    expect(kept.query("PRAGMA user_version").get()).toEqual({ user_version: 77 });
  } finally {
    kept.close();
  }
  expect(f.calls.map(([action]) => action)).toEqual(enabled ? ["probe", "probe", "probe", "helper", "grant", "probe", "grant"] : []);
  expect(f.errors).toEqual([]);
});

test("skips BoToB entirely for an opted-out project or a folder with no project", () => {
  const f = fixture({ enabled: false, deliver_requests: true });
  f.run();
  setupBotobForTerminal({ ...f.runtime, cwd: () => f.unrelated }, f.updater, {}, f.ports);
  expect(f.calls).toEqual([]);
  expect(f.output).toEqual([]);
  expect(f.errors).toEqual([]);
});

test("requires readable owner configuration before probing BoToB", () => {
  const f = fixture();
  const config = path.join(path.dirname(f.recordFile), "config.toml");
  rmSync(config);
  f.run();
  writeFileSync(config, "[botob", "utf8");
  f.run();
  expect(f.calls).toEqual([]);
  expect(f.errors).toEqual([expect.stringContaining("Check the project settings")]);
});

test("skips check-only, unattended, background, host agents, roles, Linux, source and opt-outs", () => {
  const f = fixture();
  f.run(true);
  const withEnv = (name: string) => ({ env: { ...f.runtime.env, [name]: "1" } });
  const runtimeOverrides: Partial<typeof f.runtime>[] = [
    withEnv("TMB_UNATTENDED"),
    withEnv("CLAUDECODE"),
    withEnv("CODEX_THREAD_ID"),
    withEnv("TMB_START_ID"),
    withEnv("TMB_NO_UPDATE"),
    withEnv("TMB_NO_BOTOB_INSTALL"),
    { ports: { ...f.runtime.ports, platform: "linux" } },
    { attended: false },
    { compiled: false },
    { installed: null },
  ];
  for (const override of runtimeOverrides) {
    setupBotobForTerminal({ ...f.runtime, ...override }, f.updater, {}, f.ports);
  }
  setupBotobForTerminal(f.runtime, { ...f.updater, active: false }, {}, f.ports);
  setupBotobForTerminal(f.runtime, { ...f.updater, program: { channel: "stable" } }, {}, f.ports);
  setupBotobForTerminal(f.runtime, f.updater, {}, { ...f.ports, foreground: () => false });
  expect(f.calls).toEqual([]);
  expect(f.errors).toEqual([]);
});

test("preserves an existing credential and refuses unsafe service state", () => {
  const f = fixture();
  const serviceDir = path.dirname(f.identity.credentialFile);
  mkdirSync(serviceDir, { mode: 0o700 });
  const target = path.join(f.unrelated, "credential");
  writeFileSync(target, credentialContents);
  symlinkSync(target, f.identity.credentialFile);
  f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper", "grant"]);
  expect(f.errors.join("\n")).toContain("existing service credential is unsafe");
  expect(readFileSync(target, "utf8")).toBe(credentialContents);
  chmodSync(serviceDir, 0o755);
  f.calls.length = 0;
  f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper"]);
  expect(f.errors.join("\n")).toContain("private managed state");
});

test("skips service approval if the command leaves the terminal foreground after enrollment", () => {
  const f = fixture();
  let foreground = true;
  f.ports.foreground = () => foreground;
  f.ports.grant = (_, args) => {
    f.calls.push([args[0]]);
    foreground = false;
    return true;
  };
  f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper", "enrollment-authorize"]);
});

test("does not report confirmed delivery setup when the private credential is missing", () => {
  const f = fixture();
  f.ports.grant = () => true;
  f.run();
  expect(f.output.join("\n")).not.toContain("confirmed the owner's authorization for TMB wake delivery");
  expect(f.errors.join("\n")).toContain("could not verify a private service credential");
});

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BOTOB_MAX_EXPANDED_BYTES, BOTOB_MAX_JSON_BYTES, type BotobMacArchitecture, botobSha256, botobStateRoot, hasBotobArchitecture, hasBotobReleaseMetadata, isBotobVersion } from "../updates/index.ts";

const RUNTIME_PROBE_TIMEOUT_MS = 5_000;
const BINDING_SCHEMA = 14;
const NO_MIGRATION_CAPABILITY = "integration_no_migrate_v1";
const RESUME_DELIVERY_CAPABILITY = "resume_delivery";
const CAPABILITIES = [
  "enrollment",
  "integration_enrollment",
  "enrollment_binding_references",
  "service_notifications",
  "service_notification_directories",
  "service_receipts",
];

type JsonObject = Record<string, unknown>;
type Operation = "capabilities" | "runtime";
type RuntimeInputs = { enabled: boolean; stateDir: string; home: string; botobHome: string };
type ProbeOptions = { cwd: string; env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number };
type Probe = (executable: string, args: readonly [Operation, "--json"], options: ProbeOptions) => Buffer;
type RuntimePorts = { platform?: NodeJS.Platform; arch?: string; probe?: Probe };

type ActiveServer = { state: "active"; pid: number; version: string; buildId: string | null; schema: number };
type Server = { state: "absent" } | ActiveServer;
type ObservedServer = Server | { state: "legacy"; pid: number; schema: number | null } | { state: "unknown" };
type ClientAbilities = { integrationNoMigrate: boolean; resumeDelivery?: boolean };
type Release = { managedDir: string; executable: string; version: string; buildId: string };
type VerifiedRelease = Release & { executableSha256: string };
export type BotobPin = Omit<VerifiedRelease, "managedDir"> & {
  format: 1;
  botobHome: string;
  arch: BotobMacArchitecture;
};

type Diagnostics = { supportedSchema: number; storeSchema: number | null; server: ObservedServer };

export type BotobRuntime =
  | { status: "disabled" }
  | ({ status: "blocked"; reason: string } & Partial<Release & Diagnostics>)
  | (Release & ClientAbilities & { status: "ready"; supportedSchema: number; storeSchema: number; server: Server })
  | (Release & ClientAbilities & { status: "empty"; supportedSchema: number; storeSchema: null; server: { state: "absent" } });

function jsonObject(value: unknown): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object");
  return value as JsonObject;
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.exec(value)?.[0] === value;
}

function positiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function canonicalPath(file: string): boolean {
  return path.isAbsolute(file) && realpathSync(file) === file;
}

function assertPrivateDirectory(dir: string): void {
  const info = lstatSync(dir);
  if (!info.isDirectory() || info.uid !== process.geteuid?.() || (info.mode & 0o077) !== 0 || !canonicalPath(dir)) {
    throw new Error("Expected a private managed directory");
  }
}

function readOwnedFile(file: string, limit: number, requiredMode: number, forbiddenMode: number, singleLink = false): Buffer {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.geteuid?.() || info.size > limit || (singleLink && info.nlink !== 1) ||
        (info.mode & requiredMode) !== requiredMode || (info.mode & forbiddenMode) !== 0 || !canonicalPath(file)) {
      throw new Error("Unsafe managed file");
    }
    const result = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < result.length) {
      const read = readSync(fd, result, length, result.length - length, null);
      if (read === 0) break;
      length += read;
    }
    const current = lstatSync(file);
    if (length !== info.size || current.dev !== info.dev || current.ino !== info.ino
      || current.size !== info.size || current.mtimeMs !== info.mtimeMs || current.mode !== info.mode
      || (singleLink && current.nlink !== 1)) {
      throw new Error("Managed file changed while verifying");
    }
    return result.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

export function readOwnedJson(file: string, forbiddenMode: number): JsonObject {
  return jsonObject(JSON.parse(readOwnedFile(file, BOTOB_MAX_JSON_BYTES, 0o400, forbiddenMode).toString("utf8")));
}

const selectionPath = (managedDir: string, arch: BotobMacArchitecture): string => path.join(managedDir, "selection-" + arch + ".json");

function stagedVersion(managedDir: string, arch: BotobMacArchitecture): string {
  assertPrivateDirectory(managedDir);
  const selection = readOwnedJson(selectionPath(managedDir, arch), 0o7022);
  const { version, newestWhenChosen } = selection;
  if (!isBotobVersion(version) || (newestWhenChosen !== undefined && !isBotobVersion(newestWhenChosen))) {
    throw new Error("Invalid selection");
  }
  return version;
}

function readRelease(managedDir: string, arch: BotobMacArchitecture, version: string): VerifiedRelease {
  assertPrivateDirectory(managedDir);
  const folder = path.join(managedDir, version + "-" + arch);
  assertPrivateDirectory(folder);
  const metadata = readOwnedJson(path.join(folder, "release.json"), 0o7077);
  if (metadata.version !== version || metadata.arch !== arch || !hasBotobReleaseMetadata(metadata)) {
    throw new Error("Invalid release metadata");
  }
  return { managedDir, executable: path.join(folder, "btb"), version, buildId: metadata.commit, executableSha256: metadata.executableSha256 };
}

function verifyRelease(managedDir: string, arch: BotobMacArchitecture, version: string): VerifiedRelease {
  const release = readRelease(managedDir, arch, version);
  const bytes = readOwnedFile(release.executable, BOTOB_MAX_EXPANDED_BYTES, 0o500, 0o7077);
  if (!hasBotobArchitecture(bytes, arch) || botobSha256(bytes) !== release.executableSha256) {
    throw new Error("Invalid staged executable");
  }
  return release;
}

function normalizedAbsolutePath(file: string): boolean {
  return path.isAbsolute(file) && path.resolve(file) === file && !file.includes("\0");
}

const runProbe: Probe = (executable, args, options) => {
  const ended = spawnSync(executable, args, { ...options, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "pipe"] });
  if (ended.error || ended.status !== 0) throw new Error("Runtime probe failed");
  return ended.stdout;
};

function observedServer(value: unknown): ObservedServer {
  const server = jsonObject(value);
  const { state, pid, schema, version, build_id: buildId } = server;
  if (state === "absent") return { state };
  if (state === "legacy" && positiveInt(pid) && (schema === null || positiveInt(schema))) {
    return { state, pid, schema };
  }
  if (state === "active" && positiveInt(pid) && positiveInt(schema) && isBotobVersion(version)
      && (buildId === null || matches(buildId, /^[0-9A-Za-z.+_-]{1,128}$/))) {
    return { state, pid, schema, version, buildId };
  }
  return { state: "unknown" };
}

function interpretRuntime(release: Release, runtime: JsonObject, abilities: ClientAbilities): BotobRuntime {
  const client = jsonObject(runtime.client);
  const { supported_schema: supportedSchema } = client;
  if (client.build_id !== release.buildId || client.version !== release.version
      || !positiveInt(supportedSchema) || supportedSchema < BINDING_SCHEMA) {
    return { status: "blocked", reason: "The running BoToB client does not match its staged build and schema.", ...release };
  }
  const compatibility = jsonObject(runtime.compatibility);
  const store = jsonObject(runtime.store);
  const storeSchema = store.state === "present" && positiveInt(store.schema) ? store.schema : null;
  const server = observedServer(runtime.server);
  const diagnostics = { ...release, supportedSchema, storeSchema, server };

  if (store.state === "absent" && server.state === "absent"
      && compatibility.client_store === "not_applicable" && compatibility.server_store === "not_applicable") {
    return { ...release, status: "empty", ...abilities, supportedSchema, storeSchema: null, server };
  }
  if (storeSchema === null || storeSchema !== supportedSchema || compatibility.client_store !== "compatible") {
    return { ...diagnostics, status: "blocked", reason: "The BoToB store is unavailable or its schema differs from the selected client." };
  }
  if ((server.state === "absent" && compatibility.server_store === "not_applicable")
    || (server.state === "active" && compatibility.server_store === "compatible"
      && server.schema === storeSchema && server.version === release.version && server.buildId === release.buildId)) {
    return { ...release, status: "ready", ...abilities, supportedSchema, storeSchema, server };
  }
  return { ...diagnostics, status: "blocked", reason: "The BoToB server could not be verified as the selected build." };
}

function macArchitecture(ports: RuntimePorts): BotobMacArchitecture | undefined {
  const arch = ports.arch ?? process.arch;
  return (ports.platform ?? process.platform) === "darwin" && (arch === "arm64" || arch === "x64") ? arch : undefined;
}

function inspectRuntime(input: RuntimeInputs, ports: RuntimePorts, active: boolean): BotobRuntime {
  if (!input.enabled) return { status: "disabled" };
  const arch = macArchitecture(ports);
  if (arch === undefined) return { status: "blocked", reason: "Managed BoToB requires macOS arm64 or x64." };
  const { stateDir, home, botobHome } = input;
  if (![stateDir, home, botobHome].every(normalizedAbsolutePath)) {
    return { status: "blocked", reason: "BoToB requires absolute managed state and home paths." };
  }
  const managedDir = botobStateRoot(stateDir);
  let verified: VerifiedRelease;
  try {
    if (active) {
      const pin = readBotobPin(botobHome);
      if (pin === null) return { status: "blocked", managedDir, reason: "No managed BoToB build is active for this home." };
      if (pin.arch !== arch) throw new Error("Active architecture differs");
      verified = verifyRelease(managedDir, arch, pin.version);
      if (!sameBotobPin(pin, pinFor(verified, botobHome, arch))) throw new Error("Active identity differs");
    } else {
      verified = verifyRelease(managedDir, arch, stagedVersion(managedDir, arch));
    }
  } catch {
    const reason = active ? "The active BoToB pin or its verified executable is unavailable."
      : "The selected managed BoToB release could not be verified.";
    return { status: "blocked", managedDir, reason };
  }
  const { executableSha256: _, ...release } = verified;
  const probe = (operation: Operation): JsonObject => {
    const stdout = (ports.probe ?? runProbe)(release.executable, [operation, "--json"], {
      cwd: home,
      env: { HOME: home, BTB_HOME: botobHome, PATH: "/usr/bin:/bin" },
      timeout: RUNTIME_PROBE_TIMEOUT_MS,
      maxBuffer: BOTOB_MAX_JSON_BYTES,
    });
    if (stdout.length > BOTOB_MAX_JSON_BYTES) throw new Error("Unbounded probe reply");
    const response = jsonObject(JSON.parse(stdout.toString("utf8")));
    if (response.version !== 1 || response.result !== operation) throw new Error("Invalid runtime reply");
    return response;
  };
  try {
    const { capabilities } = probe("capabilities");
    if (!Array.isArray(capabilities) || !capabilities.every(value => typeof value === "string" && value.length > 0)
      || !CAPABILITIES.every(name => capabilities.includes(name))) {
      return { ...release, status: "blocked", reason: "The selected BoToB client lacks the required enrollment or service capabilities." };
    }
    const strict = capabilities.includes(NO_MIGRATION_CAPABILITY);
    if (active && !strict) {
      return { ...release, status: "blocked", reason: "The active BoToB client lacks protection against automatic store migration." };
    }
    return interpretRuntime(release, probe("runtime"), {
      integrationNoMigrate: strict, resumeDelivery: capabilities.includes(RESUME_DELIVERY_CAPABILITY),
    });
  } catch {
    return { ...release, status: "blocked", reason: "The selected BoToB client's runtime diagnostics failed." };
  }
}

export function inspectBotobRuntime(input: RuntimeInputs, ports: RuntimePorts = {}): BotobRuntime {
  return inspectRuntime(input, ports, false);
}

export function inspectActiveBotobRuntime(input: RuntimeInputs, ports: RuntimePorts = {}): BotobRuntime {
  return inspectRuntime(input, ports, true);
}

function isSafeBotobHome(home: string): boolean {
  if (!normalizedAbsolutePath(home)) return false;
  const parent = path.dirname(home);
  if (parent === home || !canonicalPath(parent)) return false;
  const container = lstatSync(parent);
  if (!container.isDirectory() || container.uid !== process.geteuid?.() || (container.mode & 0o022) !== 0) return false;
  if (lstatSync(home, { throwIfNoEntry: false }) !== undefined) assertPrivateDirectory(home);
  return true;
}

const PIN_LIMIT = 16 * 1024;
const pinPath = (botobHome: string): string => botobHome + ".tmb-active.json";

function pinFor(release: VerifiedRelease, botobHome: string, arch: BotobMacArchitecture): BotobPin {
  const { executable, version, buildId, executableSha256 } = release;
  return { format: 1, botobHome, executable, version, buildId, arch, executableSha256 };
}

export function readBotobPin(botobHome: string): BotobPin | null {
  if (!isSafeBotobHome(botobHome)) throw new Error("Unsafe BoToB home");
  const file = pinPath(botobHome);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat === undefined) return null;
  const pin = jsonObject(JSON.parse(readOwnedFile(file, PIN_LIMIT, 0o600, 0o7177, true).toString("utf8")));
  const { format, executable, version, buildId, arch, executableSha256 } = pin;
  if (Object.keys(pin).length !== 7 || format !== 1 || pin.botobHome !== botobHome ||
      typeof executable !== "string" || !normalizedAbsolutePath(executable) || path.basename(executable) !== "btb" ||
      !isBotobVersion(version) || !matches(buildId, /^[0-9a-f]{40}$/) ||
      (arch !== "arm64" && arch !== "x64") || !matches(executableSha256, /^[0-9a-f]{64}$/)) {
    throw new Error("Invalid active pin");
  }
  return { format, botobHome, executable, version, buildId, arch, executableSha256 };
}

export function sameBotobPin(first: BotobPin | null, second: BotobPin | null): boolean {
  if (first === null || second === null) return first === second;
  return first.botobHome === second.botobHome && first.executable === second.executable &&
    first.version === second.version && first.buildId === second.buildId &&
    first.arch === second.arch && first.executableSha256 === second.executableSha256;
}

/** Whether a runtime report is a migration-protected build with the pin's identity. */
export function matchesBotobPin(report: BotobRuntime, pin: BotobPin): report is Extract<BotobRuntime, { status: "ready" | "empty" }> {
  return (report.status === "ready" || report.status === "empty") && report.integrationNoMigrate &&
    report.executable === pin.executable && report.buildId === pin.buildId && report.version === pin.version;
}

/** The selected build as its metadata names it, without verifying its executable; null when none is selected. */
export function selectedBotobPin({ stateDir, botobHome }: Pick<RuntimeInputs, "stateDir" | "botobHome">, ports: RuntimePorts = {}): BotobPin | null {
  const arch = macArchitecture(ports);
  if (arch === undefined) return null;
  const managedDir = botobStateRoot(stateDir);
  if (lstatSync(selectionPath(managedDir, arch), { throwIfNoEntry: false }) === undefined) return null;
  return pinFor(readRelease(managedDir, arch, stagedVersion(managedDir, arch)), botobHome, arch);
}

export function stagedBotobPin(input: RuntimeInputs, ports: RuntimePorts = {}): BotobPin {
  const arch = macArchitecture(ports);
  if (arch === undefined || !normalizedAbsolutePath(input.stateDir) || !isSafeBotobHome(input.botobHome)) {
    throw new Error("Unsafe BoToB cutover inputs");
  }
  const managedDir = botobStateRoot(input.stateDir);
  return pinFor(verifyRelease(managedDir, arch, stagedVersion(managedDir, arch)), input.botobHome, arch);
}

export function takeBotobWriterLock(botobHome: string): (() => void) | undefined {
  if (!isSafeBotobHome(botobHome)) return undefined;
  const lock = botobHome + ".tmb-writer.lock";
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return undefined;
    throw error;
  }
  const acquired = lstatSync(lock);
  return () => {
    const current = lstatSync(lock, { throwIfNoEntry: false });
    if (current?.isDirectory() && current.dev === acquired.dev && current.ino === acquired.ino) rmdirSync(lock);
  };
}

export function withBotobWriterLock<T>(botobHome: string, fn: () => T): T | undefined {
  const release = takeBotobWriterLock(botobHome);
  if (release === undefined) return undefined;
  try {
    return fn();
  } finally {
    release();
  }
}

export function publishBotobPin(pin: BotobPin): void {
  const target = pinPath(pin.botobHome);
  const temporary = target + "." + randomUUID();
  const descriptor = openSync(temporary, "wx", 0o600);
  try {
    try {
      fchmodSync(descriptor, 0o600);
      writeFileSync(descriptor, JSON.stringify(pin) + "\n");
    } finally {
      closeSync(descriptor);
    }
    renameSync(temporary, target);
  } finally {
    try {
      unlinkSync(temporary);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

export function botobServiceIdentity(managedDir: string, scope: string, botobHome: string): { service: string; credentialFile: string } | null {
  try {
    assertPrivateDirectory(managedDir);
    if (!canonicalPath(scope) || !lstatSync(scope).isDirectory() || !isSafeBotobHome(botobHome)) return null;
    const digest = botobSha256(JSON.stringify([scope, botobHome]));
    const service = "tmb-" + digest.slice(0, 60);
    return { service, credentialFile: path.join(managedDir, "services", digest + ".key") };
  } catch {
    return null;
  }
}

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import path from "node:path";

const MAX_JSON = 64 * 1024;
const MAX_EXECUTABLE = 32 * 1024 * 1024;
const RUNTIME_PROBE_TIMEOUT_MS = 5_000;
const BINDING_SCHEMA = 14;
const MACH_CPU_TYPE = { arm64: 0x0100000c, x64: 0x01000007 };
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const COMMIT = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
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
type MacArchitecture = keyof typeof MACH_CPU_TYPE;
type RuntimeInputs = { enabled: boolean; stateDir: string; home: string; botobHome: string };
type ProbeOptions = { cwd: string; env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number };
type Probe = (executable: string, args: readonly [Operation, "--json"], options: ProbeOptions) => Buffer;
type RuntimePorts = { platform?: NodeJS.Platform; arch?: string; probe?: Probe };

type ActiveServer = { state: "active"; pid: number; version: string; buildId: string | null; schema: number };
type Server = { state: "absent" } | ActiveServer;
type ObservedServer = Server | { state: "legacy"; pid: number; schema: number | null } | { state: "unknown" };
type Release = { managedDir: string; executable: string; version: string; buildId: string };
type Diagnostics = { supportedSchema: number; storeSchema: number | null; server: ObservedServer };

export type BotobRuntime =
  | { status: "disabled" }
  | ({ status: "blocked"; reason: string } & Partial<Release & Diagnostics>)
  | (Release & { status: "ready"; supportedSchema: number; storeSchema: number; server: Server })
  | (Release & { status: "empty"; supportedSchema: number; storeSchema: null; server: { state: "absent" } });

function jsonObject(value: unknown): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object");
  return value as JsonObject;
}

function versionString(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 120) return false;
  const parsed = SEMVER.exec(value);
  return parsed?.[0] === value && !(parsed[4]?.split(".").some(part => /^0\d+$/.test(part)) ?? false);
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

function readOwnedFile(file: string, limit: number, requiredMode: number, forbiddenMode: number): Buffer {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.geteuid?.() || info.size > limit ||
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
      || current.size !== info.size || current.mtimeMs !== info.mtimeMs || current.mode !== info.mode) {
      throw new Error("Managed file changed while verifying");
    }
    return result.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

function readOwnedJson(file: string, forbiddenMode: number): JsonObject {
  return jsonObject(JSON.parse(readOwnedFile(file, MAX_JSON, 0o400, forbiddenMode).toString("utf8")));
}

function isDigest(value: unknown): boolean {
  return value === null || matches(value, SHA256);
}

function verifyRelease(managedDir: string, arch: MacArchitecture): Release {
  assertPrivateDirectory(managedDir);
  const selection = readOwnedJson(path.join(managedDir, "selection-" + arch + ".json"), 0o7022);
  const { version, newestWhenChosen } = selection;
  if (!versionString(version) || (newestWhenChosen !== undefined && !versionString(newestWhenChosen))) {
    throw new Error("Invalid selection");
  }
  const folder = path.join(managedDir, version + "-" + arch);
  assertPrivateDirectory(folder);
  const metadata = readOwnedJson(path.join(folder, "release.json"), 0o7077);
  if (metadata.version !== version || metadata.arch !== arch || !matches(metadata.commit, COMMIT)
      || !positiveInt(metadata.archiveId) || !positiveInt(metadata.checksumId)
      || !isDigest(metadata.archiveDigest) || !isDigest(metadata.checksumDigest)
      || !matches(metadata.executableSha256, SHA256)) {
    throw new Error("Invalid release metadata");
  }
  const executable = path.join(folder, "btb");
  const bytes = readOwnedFile(executable, MAX_EXECUTABLE, 0o500, 0o7077);
  if (bytes.length < 32 || bytes.readUInt32LE(0) !== 0xfeedfacf
      || bytes.readUInt32LE(4) !== MACH_CPU_TYPE[arch] || bytes.readUInt32LE(12) !== 2
      || createHash("sha256").update(bytes).digest("hex") !== metadata.executableSha256) {
    throw new Error("Invalid staged executable");
  }
  return { managedDir, executable, version, buildId: metadata.commit };
}

function normalizedAbsolutePath(file: string): boolean {
  return path.isAbsolute(file) && path.resolve(file) === file && !file.includes("\0");
}

const runProbe: Probe = (executable, args, options) => {
  const ended = spawnSync(executable, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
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
  if (state === "active" && positiveInt(pid) && positiveInt(schema) && versionString(version)
      && (buildId === null || matches(buildId, /^[0-9A-Za-z.+_-]{1,128}$/))) {
    return { state, pid, schema, version, buildId };
  }
  return { state: "unknown" };
}

function interpretRuntime(release: Release, runtime: JsonObject): BotobRuntime {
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
    return { ...release, status: "empty", supportedSchema, storeSchema: null, server };
  }
  if (storeSchema === null || storeSchema !== supportedSchema || compatibility.client_store !== "compatible") {
    return { ...diagnostics, status: "blocked", reason: "The BoToB store is unavailable or its schema differs from the selected client." };
  }
  if ((server.state === "absent" && compatibility.server_store === "not_applicable")
    || (server.state === "active" && compatibility.server_store === "compatible"
      && server.schema === storeSchema && server.version === release.version && server.buildId === release.buildId)) {
    return { ...release, status: "ready", supportedSchema, storeSchema, server };
  }
  return { ...diagnostics, status: "blocked", reason: "The BoToB server could not be verified as the selected build." };
}

export function inspectBotobRuntime(input: RuntimeInputs, ports: RuntimePorts = {}): BotobRuntime {
  if (!input.enabled) return { status: "disabled" };
  const arch = ports.arch ?? process.arch;
  if ((ports.platform ?? process.platform) !== "darwin" || (arch !== "arm64" && arch !== "x64")) {
    return { status: "blocked", reason: "Managed BoToB requires macOS arm64 or x64." };
  }
  const { stateDir, home, botobHome } = input;
  if (![stateDir, home, botobHome].every(normalizedAbsolutePath)) {
    return { status: "blocked", reason: "BoToB requires absolute managed state and home paths." };
  }
  const managedDir = path.join(stateDir, "botob-releases");
  let release: Release;
  try {
    release = verifyRelease(managedDir, arch);
  } catch {
    return { status: "blocked", managedDir, reason: "The selected managed BoToB release could not be verified." };
  }
  const probe = (operation: Operation): JsonObject => {
    const stdout = (ports.probe ?? runProbe)(release.executable, [operation, "--json"], {
      cwd: home,
      env: { HOME: home, BTB_HOME: botobHome, PATH: "/usr/bin:/bin" },
      timeout: RUNTIME_PROBE_TIMEOUT_MS,
      maxBuffer: MAX_JSON,
    });
    if (stdout.length > MAX_JSON) throw new Error("Unbounded probe reply");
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
    return interpretRuntime(release, probe("runtime"));
  } catch {
    return { ...release, status: "blocked", reason: "The selected BoToB client's runtime diagnostics failed." };
  }
}

export function botobServiceIdentity(managedDir: string, scope: string): { service: string; credentialFile: string } | null {
  try {
    assertPrivateDirectory(managedDir);
    if (!canonicalPath(scope) || !lstatSync(scope).isDirectory()) return null;
    const digest = createHash("sha256").update(scope).digest("hex");
    const service = "tmb-" + digest.slice(0, 60);
    return { service, credentialFile: path.join(managedDir, "services", digest + ".key") };
  } catch {
    return null;
  }
}

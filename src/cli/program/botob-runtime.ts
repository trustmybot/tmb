// The BoToB that tmb runs: the one shared program of this device. Another program can replace it at any
// moment, so it is judged by the file and the answers it has now, never by a remembered version or digest.
import { spawnSync } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, rmdirSync } from "node:fs";
import path from "node:path";
import { BOTOB_MAX_JSON_BYTES, botobFolderState, type BotobMacArchitecture, botobSha256, hasBotobArchitecture, isBotobVersion, sharedBotobProgram } from "../updates/index.ts";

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
  NO_MIGRATION_CAPABILITY,
];
const ARCHITECTURE_HEADER_BYTES = 32;

type JsonObject = Record<string, unknown>;
type Operation = "capabilities" | "runtime";
type RuntimeInputs = { enabled: boolean; home: string; botobHome: string };
type ProbeOptions = { cwd: string; env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number };
type Probe = (executable: string, args: readonly [Operation, "--json"], options: ProbeOptions) => Buffer;
/** `deadline` is the time, in milliseconds since the epoch, by which every answer must be there; the program's usual limit without it. */
export type RuntimePorts = { platform?: NodeJS.Platform; arch?: string; user?: number; probe?: Probe; deadline?: number };

type ActiveServer = { state: "active"; pid: number; version: string; buildId: string | null; schema: number };
type Server = { state: "absent" } | ActiveServer;
type ObservedServer = Server | { state: "legacy"; pid: number; schema: number | null } | { state: "unknown" };
/** `identity` tells this program file from one that replaced it; `buildId` is null for a build from source. */
type Client = { executable: string; identity: string; version: string; buildId: string | null };
type Diagnostics = { supportedSchema: number; storeSchema: number | null; server: ObservedServer };

/** Each state in which the shared program cannot be used, in plain words. */
export const BOTOB_PROBLEMS = {
  platform_unsupported: "BoToB requires macOS arm64 or x64.",
  folders_unsafe: "BoToB requires an absolute home path and a private data folder in a folder that only you can write.",
  program_missing: "There is no BoToB program at `~/.local/bin/btb`.",
  program_unsafe: "`~/.local/bin/btb` must be a regular file of yours that you can run, in a folder of yours, and nobody else may write either.",
  program_architecture: "`~/.local/bin/btb` is not a program for this Mac's processor.",
  program_outdated: "The BoToB at `~/.local/bin/btb` is too old: it lacks a capability or a store schema that TMB needs.",
  program_unanswered: "The BoToB at `~/.local/bin/btb` gave no runtime diagnostics that TMB can read.",
  program_changed: "The BoToB at `~/.local/bin/btb` was replaced while TMB checked it.",
  store_unusable: "The BoToB store is unavailable or its schema differs from the one the program supports.",
  server_unusable: "The BoToB server could not be verified as one that uses the same store.",
} satisfies Record<string, string>;

export type BotobProblemCode = keyof typeof BOTOB_PROBLEMS;

export type BotobRuntime =
  | { status: "disabled" }
  | ({ status: "blocked"; code: BotobProblemCode; reason: string } & Partial<Client & Diagnostics>)
  | (Client & { status: "ready"; resumeDelivery: boolean; capabilities: readonly string[]; supportedSchema: number; storeSchema: number; server: Server })
  | (Client & { status: "empty"; resumeDelivery: boolean; capabilities: readonly string[]; supportedSchema: number; storeSchema: null; server: { state: "absent" } });

const blocked = (code: BotobProblemCode, known: Partial<Client & Diagnostics> = {}): Extract<BotobRuntime, { status: "blocked" }> =>
  ({ ...known, status: "blocked", code, reason: BOTOB_PROBLEMS[code] });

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

export function readOwnedJson(file: string, forbiddenMode: number): JsonObject {
  return jsonObject(JSON.parse(readOwnedFile(file, BOTOB_MAX_JSON_BYTES, 0o400, forbiddenMode).toString("utf8")));
}

function normalizedAbsolutePath(file: string): boolean {
  return path.isAbsolute(file) && path.resolve(file) === file && !file.includes("\0");
}

type ProgramFile = { identity: string; header: Buffer };

/** The program as it stands now, or what is wrong with it. The folders above it may be links, the program itself may not. */
function examineProgram(program: string, user = process.geteuid?.()): ProgramFile | "program_missing" | "program_unsafe" {
  const folder = botobFolderState(program, user);
  if (folder !== "usable") return folder === "absent" ? "program_missing" : "program_unsafe";
  let fd: number | undefined;
  try {
    fd = openSync(program, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd, { bigint: true });
    const mode = Number(info.mode);
    if (!info.isFile() || Number(info.uid) !== user || (mode & 0o100) === 0 || (mode & 0o022) !== 0) return "program_unsafe";
    const header = Buffer.alloc(ARCHITECTURE_HEADER_BYTES);
    const length = readSync(fd, header, 0, header.length, 0);
    return { identity: [info.dev, info.ino, info.size, info.mtimeNs].join(":"), header: header.subarray(0, length) };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "program_missing" : "program_unsafe";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The identity of the shared program below `home` as it stands now, without running it; null when it is missing or unsafe. */
export function botobProgramIdentity(home: string): string | null {
  const found = examineProgram(sharedBotobProgram(home));
  return typeof found === "string" ? null : found.identity;
}

export type BotobFileProblem = { code: "program_missing" | "program_unsafe"; reason: string };

/** What is wrong with the shared program below `home` by a look at the file alone; null when nothing is, which does not show that it answers. */
export function botobFileProblem(home: string): BotobFileProblem | null {
  const found = examineProgram(sharedBotobProgram(home));
  return typeof found === "string" ? { code: found, reason: BOTOB_PROBLEMS[found] } : null;
}

const runProbe: Probe = (executable, args, options) => {
  const ended = spawnSync(executable, args, { ...options, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "pipe"] });
  if (ended.error || ended.status !== 0) throw new Error("Runtime probe failed");
  return ended.stdout;
};

const isBuildId = (value: unknown): value is string => matches(value, /^[0-9A-Za-z.+_-]{1,128}$/);

function observedServer(value: unknown): ObservedServer {
  const server = jsonObject(value);
  const { state, pid, schema, version, build_id: buildId } = server;
  if (state === "absent") return { state };
  if (state === "legacy" && positiveInt(pid) && (schema === null || positiveInt(schema))) {
    return { state, pid, schema };
  }
  if (state === "active" && positiveInt(pid) && positiveInt(schema) && isBotobVersion(version)
      && (buildId === null || isBuildId(buildId))) {
    return { state, pid, schema, version, buildId };
  }
  return { state: "unknown" };
}

function interpretRuntime(file: Pick<Client, "executable" | "identity">, runtime: JsonObject, capabilities: readonly string[]): BotobRuntime {
  const offers = { resumeDelivery: capabilities.includes(RESUME_DELIVERY_CAPABILITY), capabilities };
  const { version, build_id: buildId, supported_schema: supportedSchema } = jsonObject(runtime.client);
  if (!isBotobVersion(version) || (buildId !== null && !isBuildId(buildId)) || !positiveInt(supportedSchema)) {
    return blocked("program_unanswered", file);
  }
  const client = { ...file, version, buildId };
  if (supportedSchema < BINDING_SCHEMA) return blocked("program_outdated", client);
  const compatibility = jsonObject(runtime.compatibility);
  const store = jsonObject(runtime.store);
  const storeSchema = store.state === "present" && positiveInt(store.schema) ? store.schema : null;
  const server = observedServer(runtime.server);
  const diagnostics = { ...client, supportedSchema, storeSchema, server };

  if (store.state === "absent" && server.state === "absent"
      && compatibility.client_store === "not_applicable" && compatibility.server_store === "not_applicable") {
    return { ...client, status: "empty", ...offers, supportedSchema, storeSchema: null, server };
  }
  if (storeSchema === null || storeSchema !== supportedSchema || compatibility.client_store !== "compatible") {
    return blocked("store_unusable", diagnostics);
  }
  if ((server.state === "absent" && compatibility.server_store === "not_applicable")
    || (server.state === "active" && compatibility.server_store === "compatible" && server.schema === storeSchema)) {
    return { ...client, status: "ready", ...offers, supportedSchema, storeSchema, server };
  }
  return blocked("server_unusable", diagnostics);
}

function macArchitecture(ports: RuntimePorts): BotobMacArchitecture | undefined {
  const arch = ports.arch ?? process.arch;
  return (ports.platform ?? process.platform) === "darwin" && (arch === "arm64" || arch === "x64") ? arch : undefined;
}

function askProgram(file: Pick<Client, "executable" | "identity">, { home, botobHome }: RuntimeInputs, { probe: run = runProbe, deadline = Infinity }: RuntimePorts): BotobRuntime {
  const probe = (operation: Operation): JsonObject => {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error("No time left to ask the program");
    const stdout = run(file.executable, [operation, "--json"], {
      cwd: home,
      env: { HOME: home, BTB_HOME: botobHome, PATH: "/usr/bin:/bin" },
      timeout: Math.min(RUNTIME_PROBE_TIMEOUT_MS, left),
      maxBuffer: BOTOB_MAX_JSON_BYTES,
    });
    if (stdout.length > BOTOB_MAX_JSON_BYTES) throw new Error("Unbounded probe reply");
    const response = jsonObject(JSON.parse(stdout.toString("utf8")));
    if (response.version !== 1 || response.result !== operation) throw new Error("Invalid runtime reply");
    return response;
  };
  try {
    const { capabilities } = probe("capabilities");
    if (!Array.isArray(capabilities)) return blocked("program_unanswered", file);
    if (!CAPABILITIES.every(name => capabilities.includes(name))) return blocked("program_outdated", file);
    return interpretRuntime(file, probe("runtime"), capabilities);
  } catch {
    return blocked("program_unanswered", file);
  }
}

/** Whether the shared program can be used with this data folder now. It runs the program, and only to ask. */
export function inspectBotobRuntime(input: RuntimeInputs, ports: RuntimePorts = {}): BotobRuntime {
  if (!input.enabled) return { status: "disabled" };
  const arch = macArchitecture(ports);
  if (arch === undefined) return blocked("platform_unsupported");
  if (!normalizedAbsolutePath(input.home) || !hasSafeBotobHome(input.botobHome)) return blocked("folders_unsafe");

  const executable = sharedBotobProgram(input.home);
  const found = examineProgram(executable, ports.user);
  if (typeof found === "string") return blocked(found);
  if (!hasBotobArchitecture(found.header, arch)) return blocked("program_architecture");

  const file = { executable, identity: found.identity };
  const report = askProgram(file, input, ports);
  const after = examineProgram(executable, ports.user);
  return typeof after === "string" || after.identity !== file.identity ? blocked("program_changed") : report;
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

export function hasSafeBotobHome(botobHome: string): boolean {
  try {
    return isSafeBotobHome(botobHome);
  } catch {
    return false;
  }
}

export const botobWriterLockPath = (botobHome: string): string => botobHome + ".tmb-writer.lock";

/** Since when the writer lock is held; undefined when it is free or cannot be looked at. */
export function botobWriterLockedSince(botobHome: string): Date | undefined {
  try {
    return lstatSync(botobWriterLockPath(botobHome), { throwIfNoEntry: false })?.mtime;
  } catch {
    return undefined;
  }
}

export function takeBotobWriterLock(botobHome: string): (() => void) | undefined {
  if (!isSafeBotobHome(botobHome)) return undefined;
  const lock = botobWriterLockPath(botobHome);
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

const serviceDigest = (scope: string, botobHome: string): string => botobSha256(JSON.stringify([scope, botobHome]));

/** The name under which BoToB knows the service account of the project at `scope`. */
export const botobServiceName = (scope: string, botobHome: string): string => "tmb-" + serviceDigest(scope, botobHome).slice(0, 60);

export function botobServiceIdentity(managedDir: string, scope: string, botobHome: string): { service: string; credentialFile: string } | null {
  try {
    assertPrivateDirectory(managedDir);
    if (!canonicalPath(scope) || !lstatSync(scope).isDirectory() || !isSafeBotobHome(botobHome)) return null;
    return { service: botobServiceName(scope, botobHome), credentialFile: path.join(managedDir, "services", serviceDigest(scope, botobHome) + ".key") };
  } catch {
    return null;
  }
}

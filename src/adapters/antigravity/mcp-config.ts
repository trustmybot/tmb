// The project's .agents/mcp_config.json, where agy finds project-scoped tool servers. tmb adds,
// replaces and removes only its own entry, mcpServers.tmb; every other key is the Human's and stays.
import { existsSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import path from "node:path";
import { isObject, type JsonObject, readJsonObject, writeJsonObject } from "../common/index.ts";
import { clearCreated, readCreated, recordCreated } from "./created-marker.ts";
import { FILES, HOST_ID, SERVER_KEY, SERVERS_KEY, TOOL_TIMEOUT_SECONDS } from "./host.ts";

/** The words tmb's entry puts after the tmb command: its tool server for this host. */
const SERVER_WORDS = ["mcp", "--host", HOST_ID] as const;

/** tmb's entry, as agy reads it. */
export type ServerEntry = { command: string; args: string[]; cwd: string; timeoutSeconds: number };

/**
 * tmb's entry: the tmb command, then its tool server for this host, started in the project folder.
 * `tmb mcp` finds its project from the working folder, and the Antigravity app starts a server in / unless `cwd` says otherwise.
 */
export function serverEntry(projectDir: string, tmbCommand: readonly string[], timeoutSeconds: number = TOOL_TIMEOUT_SECONDS): ServerEntry {
  const [command, ...rest] = tmbCommand;
  if (command === undefined || command === "") throw new Error("the tmb command is empty; tmb cannot register a tool server without a program to run");
  return { command, args: [...rest, ...SERVER_WORDS], cwd: path.resolve(projectDir), timeoutSeconds };
}

function serversOf(config: JsonObject, file: string): JsonObject {
  const servers = config[SERVERS_KEY];
  if (servers === undefined) return {};
  if (!isObject(servers)) throw new Error(`${SERVERS_KEY} in ${file} is not an object; fix it, then run tmb again`);
  return servers;
}

function read(file: string): JsonObject {
  try {
    return readJsonObject(file);
  } catch (error) {
    throw new Error(`${file} is not a JSON object (${error instanceof Error ? error.message : String(error)}); fix it, then run tmb again`);
  }
}

export type RegisterResult = { file: string; changed: boolean; created: boolean };
export type UnregisterResult = { file: string; removed: boolean; fileDeleted: boolean; folderDeleted: boolean };

/** tmb's tool server entry in the project's .agents/mcp_config.json. */
export class AntigravityMcpConfig {
  path(projectDir: string): string {
    return path.join(projectDir, FILES.config);
  }

  private entry(projectDir: string): unknown {
    const file = this.path(projectDir);
    return serversOf(read(file), file)[SERVER_KEY];
  }

  /** Whether the project's config holds tmb's entry. Reads only; false when the file cannot be read. */
  registers(projectDir: string): boolean {
    try {
      return this.entry(projectDir) !== undefined;
    } catch {
      return false;
    }
  }

  register(projectDir: string, tmbCommand: readonly string[]): RegisterResult {
    const file = this.path(projectDir);
    const existed = existsSync(file);
    const config = read(file);
    const servers = serversOf(config, file);
    const existing = servers[SERVER_KEY];
    const timeoutSeconds = isObject(existing) && typeof existing.timeoutSeconds === "number" ? existing.timeoutSeconds : TOOL_TIMEOUT_SECONDS;
    const entry = serverEntry(projectDir, tmbCommand, timeoutSeconds);

    const changed = JSON.stringify(existing) !== JSON.stringify(entry);
    if (changed) {
      config[SERVERS_KEY] = { ...servers, [SERVER_KEY]: entry };
      writeJsonObject(file, config);
      if (!existed) recordCreated(projectDir, { config: true });
    }
    return { file, changed, created: !existed && changed };
  }

  /** Takes tmb's entry out, deletes the config when tmb made it and nothing else is left, and the .agents folder tmb made when left empty. */
  unregister(projectDir: string): UnregisterResult {
    const file = this.path(projectDir);
    const folder = path.join(projectDir, FILES.agentsRoot);
    const created = readCreated(projectDir);
    const result: UnregisterResult = { file, removed: false, fileDeleted: false, folderDeleted: false };

    if (existsSync(file)) {
      const config = read(file);
      const servers = serversOf(config, file);
      if (Object.hasOwn(servers, SERVER_KEY)) {
        delete servers[SERVER_KEY];
        config[SERVERS_KEY] = servers;
        result.removed = true;
        const nowEmpty = Object.keys(servers).length === 0 && Object.keys(config).length === 1;
        if (created.config && nowEmpty) {
          rmSync(file);
          result.fileDeleted = true;
        } else {
          writeJsonObject(file, config);
        }
      }
    }
    if (created.folder && existsSync(folder) && readdirSync(folder).length === 0) {
      rmdirSync(folder);
      result.folderDeleted = true;
    }
    clearCreated(projectDir);
    return result;
  }

  /**
   * The tmb command tmb's entry runs: its command and args without the tool server words
   * `serverEntry` adds. Null when there is no entry, or the file or the entry cannot be read. Never throws.
   */
  wiredCommand(projectDir: string): string[] | null {
    let entry: unknown;
    try {
      entry = this.entry(projectDir);
    } catch {
      return null;
    }
    if (!isObject(entry) || typeof entry.command !== "string" || entry.command === "") return null;
    const args = entry.args ?? [];
    if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string")) return null;
    const words = args as string[];
    const tail = words.slice(-SERVER_WORDS.length);
    const own = tail.length === SERVER_WORDS.length && tail.every((word, index) => word === SERVER_WORDS[index]);
    return [entry.command, ...(own ? words.slice(0, -SERVER_WORDS.length) : words)];
  }
}

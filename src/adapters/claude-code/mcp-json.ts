// The project's .mcp.json, where Claude Code finds project-scoped tool servers. tmb adds its
// own entry and never touches another server's.
import { existsSync } from "node:fs";
import path from "node:path";
import { deleteFile, ignoreInGit, isObject, type JsonObject, readJsonObject, writeJsonObject } from "../common/index.ts";
import { FILES, HOST_ID, SERVER_KEY } from "./host.ts";

/** The words tmb's entry puts after the tmb command: its tool server for this host. */
const SERVER_WORDS = ["mcp", "--host", HOST_ID] as const;

/** tmb's entry: the tmb command, then its tool server for this host. */
export function serverEntry(tmbCommand: readonly string[]): JsonObject {
  return { command: tmbCommand[0], args: [...tmbCommand.slice(1), ...SERVER_WORDS] };
}

function serversOf(config: JsonObject, file: string): JsonObject {
  const servers = config.mcpServers;
  if (servers === undefined) return {};
  if (!isObject(servers)) throw new Error(`mcpServers in ${file} is not an object`);
  return servers;
}

export type RegisterResult = { file: string; changed: boolean; created: boolean; gitignoreChanged: boolean };
export type UnregisterResult = { file: string; removed: boolean; fileDeleted: boolean };

/** tmb's tool server entry in the project's .mcp.json. */
export class McpJsonFile {
  path(projectDir: string): string {
    return path.join(projectDir, FILES.mcpJson);
  }

  private markerPath(projectDir: string): string {
    return path.join(projectDir, FILES.mcpJsonCreatedMarker);
  }

  /** Whether tmb created the project's .mcp.json, so the file is tmb's own. Reads only. */
  tmbMade(projectDir: string): boolean {
    return existsSync(this.markerPath(projectDir)) && existsSync(this.path(projectDir));
  }

  register(projectDir: string, tmbCommand: readonly string[]): RegisterResult {
    const file = this.path(projectDir);
    const created = !existsSync(file);
    const config = readJsonObject(file);
    const servers = serversOf(config, file);
    const entry = serverEntry(tmbCommand);

    const changed = JSON.stringify(servers[SERVER_KEY]) !== JSON.stringify(entry);
    if (changed) {
      config.mcpServers = { ...servers, [SERVER_KEY]: entry };
      writeJsonObject(file, config);
      if (created) writeJsonObject(this.markerPath(projectDir), { created: FILES.mcpJson });
    }
    // A .mcp.json tmb made holds only a machine-specific path, so it stays out of git.
    const gitignoreChanged = existsSync(this.markerPath(projectDir)) && ignoreInGit(projectDir, FILES.mcpJson);
    return { file, changed, created: created && changed, gitignoreChanged };
  }

  unregister(projectDir: string): UnregisterResult {
    const file = this.path(projectDir);
    const marker = this.markerPath(projectDir);
    const tmbCreatedIt = existsSync(marker);
    const result: UnregisterResult = { file, removed: false, fileDeleted: false };

    if (existsSync(file)) {
      const config = readJsonObject(file);
      const servers = serversOf(config, file);
      if (Object.hasOwn(servers, SERVER_KEY)) {
        delete servers[SERVER_KEY];
        config.mcpServers = servers;
        result.removed = true;
        const nowEmpty = Object.keys(servers).length === 0 && Object.keys(config).length === 1;
        if (tmbCreatedIt && nowEmpty) {
          deleteFile(file, projectDir);
          result.fileDeleted = true;
        } else {
          writeJsonObject(file, config);
        }
      }
    }
    if (tmbCreatedIt) deleteFile(marker, projectDir);
    return result;
  }

  /** tmb's entry as the project's .mcp.json holds it, or null when it holds none. */
  entry(projectDir: string): JsonObject | null {
    const file = this.path(projectDir);
    const entry = serversOf(readJsonObject(file), file)[SERVER_KEY];
    return isObject(entry) ? entry : null;
  }

  /**
   * The tmb command tmb's entry runs: its command and args without the tool server words
   * `serverEntry` adds. Null when there is no entry, or the file or the entry cannot be read. Never throws.
   */
  wiredCommand(projectDir: string): string[] | null {
    let entry: JsonObject | null;
    try {
      entry = this.entry(projectDir);
    } catch {
      return null;
    }
    if (entry === null || typeof entry.command !== "string" || entry.command === "") return null;
    const args = entry.args ?? [];
    if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string")) return null;
    const words = args as string[];
    const tail = words.slice(-SERVER_WORDS.length);
    const own = tail.length === SERVER_WORDS.length && tail.every((word, index) => word === SERVER_WORDS[index]);
    return [entry.command, ...(own ? words.slice(0, -SERVER_WORDS.length) : words)];
  }

  /** What `tmb doctor` finds wrong with tmb's entry, or null when it is the one init writes. Never writes. */
  gap(projectDir: string, tmbCommand: readonly string[]): string | null {
    const file = this.path(projectDir);
    try {
      const entry = serversOf(readJsonObject(file), file)[SERVER_KEY];
      if (entry === undefined) return `${FILES.mcpJson} does not register the tmb tool server`;
      return JSON.stringify(entry) === JSON.stringify(serverEntry(tmbCommand)) ? null : `${FILES.mcpJson} registers the tmb tool server with another command than this tmb's`;
    } catch (error) {
      return `${FILES.mcpJson} cannot be read: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
}

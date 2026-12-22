// The project's .mcp.json, where Claude Code finds project-scoped tool servers. tmb adds its
// own entry only in a folder in no git work tree, takes it out anywhere, and never touches another server's.
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { withoutHandOverVariables } from "../../engine/index.ts";
import { deleteFile, isObject, type JsonObject, readJsonObject, writeJsonObject } from "../common/index.ts";
import { FILES, HOST_ID, SERVER_KEY } from "./host.ts";

/** The words tmb's entry puts after the tmb command: its tool server for this host. */
export const SERVER_WORDS = ["mcp", "--host", HOST_ID] as const;

const GIT_TIMEOUT_MS = 10_000;

/** The command that starts the tool server: the tmb command, then its tool server for this host. */
export function serverCommand(tmbCommand: readonly string[]): string[] {
  return [...tmbCommand, ...SERVER_WORDS];
}

/** tmb's entry, as .mcp.json holds it. */
export function serverEntry(tmbCommand: readonly string[]): JsonObject {
  const [command, ...args] = serverCommand(tmbCommand);
  return { command, args };
}

/** The JSON object a file's bytes hold; null when they hold none. */
function objectIn(bytes: Buffer | null): JsonObject | null {
  if (bytes === null) return null;
  try {
    const parsed: unknown = JSON.parse(bytes.toString("utf8"));
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** The config without an empty server list, which says the same as none. */
function withoutEmptyServers(config: JsonObject): JsonObject {
  const { mcpServers, ...rest } = config;
  return isObject(mcpServers) && Object.keys(mcpServers).length === 0 ? rest : config;
}

function serversOf(config: JsonObject, file: string): JsonObject {
  const servers = config.mcpServers;
  if (servers === undefined) return {};
  if (!isObject(servers)) throw new Error(`mcpServers in ${file} is not an object`);
  return servers;
}

export type RegisterResult = { file: string; changed: boolean; created: boolean };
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
    return { file, changed, created: created && changed };
  }

  /**
   * Takes tmb's entry out. When what is left says what git holds for the file, git's own bytes go
   * back, so git status shows no change; a file tmb made with nothing else left in it is deleted.
   */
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
        const held = this.gitVersion(projectDir);
        const heldConfig = objectIn(held);
        if (held !== null && heldConfig !== null && isDeepStrictEqual(withoutEmptyServers(heldConfig), withoutEmptyServers(config))) {
          writeFileSync(file, held);
        } else if (tmbCreatedIt && nowEmpty) {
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
   * The .mcp.json git holds for the project, as a checkout would write it: the one staged, which
   * git status compares the file with. Null when git holds none.
   */
  private gitVersion(projectDir: string): Buffer | null {
    const result = spawnSync("git", ["cat-file", "--filters", `:./${FILES.mcpJson}`], { cwd: projectDir, timeout: GIT_TIMEOUT_MS, env: withoutHandOverVariables(process.env) });
    return result.error || result.status !== 0 ? null : result.stdout;
  }

  /** Whether the .mcp.json git holds has a tmb entry of its own, so taking it out would show as a change. Reads only. */
  heldByGit(projectDir: string): boolean {
    const servers = objectIn(this.gitVersion(projectDir))?.mcpServers;
    return isObject(servers) && Object.hasOwn(servers, SERVER_KEY);
  }
}

// Where Claude Code finds tmb's tool server for a project. In a git work tree it is the user's private
// entry for the repo, so nothing of tmb's is in a file the repo may commit. A workspace folder in no
// git work tree keeps it in its own .mcp.json: that file is in nobody's repo, and Claude Code finds it
// from the repos inside, which it does not do for a private entry.
import { existsSync } from "node:fs";
import type { JsonObject } from "../common/index.ts";
import { FILES } from "./host.ts";
import { commandOfEntry, LocalScope, runsCommand } from "./local-scope.ts";
import { McpJsonFile, SERVER_WORDS, serverCommand, type UnregisterResult } from "./mcp-json.ts";
import type { ServerListing } from "./settings.ts";

/** What became of an entry an earlier build left in the repo's .mcp.json. */
export type OldEntry = "none" | "removed" | "file deleted" | "kept, as git holds it";
/** `file` holds the entry now; `created` is whether tmb made that file. */
export type ToolServerRegistered = { file: string; changed: boolean; created: boolean; oldEntry: OldEntry };
/** `file` is the project's .mcp.json; `privateFile` the user's config when tmb's private entry was taken out of it. */
export type ToolServerUnregistered = UnregisterResult & { privateFile: string | null };

/** tmb's tool server entry for a project, wherever it is. */
export class ToolServer {
  constructor(
    readonly mcpJson: McpJsonFile = new McpJsonFile(),
    readonly localScope: LocalScope = new LocalScope(),
  ) {}

  /** The project's .mcp.json, which holds tmb's entry only outside a git work tree or in a project an earlier build set up. */
  path(projectDir: string): string {
    return this.mcpJson.path(projectDir);
  }

  /** Whether the entry belongs in the user's private config: the project is in a git work tree. */
  private isPrivate(projectDir: string): boolean {
    return this.localScope.folder(projectDir) !== null;
  }

  /** Whether tmb created the project's .mcp.json, so the file is tmb's own. Reads only. */
  tmbMade(projectDir: string): boolean {
    return this.mcpJson.tmbMade(projectDir);
  }

  /**
   * Registers the tool server. In a git work tree the private entry comes first, and only then does
   * an earlier build's entry leave .mcp.json, so a `claude` that fails leaves the project working.
   */
  register(projectDir: string, tmbCommand: readonly string[]): ToolServerRegistered {
    if (!this.isPrivate(projectDir)) return { ...this.mcpJson.register(projectDir, tmbCommand), oldEntry: "none" };
    // Read before anything changes, so a .mcp.json tmb cannot read is refused first.
    const old = this.mcpJson.entry(projectDir);
    const file = this.localScope.path();
    const created = !existsSync(file);
    const changed = this.localScope.register(projectDir, serverCommand(tmbCommand));
    return { file, changed, created: created && changed, oldEntry: this.takeOutOld(projectDir, old) };
  }

  private takeOutOld(projectDir: string, old: JsonObject | null): OldEntry {
    if (old === null) {
      // An earlier build's mark on the file outlived its entry: what is left in the file is the Human's.
      if (this.mcpJson.tmbMade(projectDir)) this.mcpJson.unregister(projectDir);
      return "none";
    }
    if (this.mcpJson.heldByGit(projectDir)) return "kept, as git holds it";
    return this.mcpJson.unregister(projectDir).fileDeleted ? "file deleted" : "removed";
  }

  /** Takes tmb's entry out of the user's private config and out of .mcp.json, and nothing else. */
  unregister(projectDir: string): ToolServerUnregistered {
    const privateFile = this.localScope.entry(projectDir) === null ? null : this.localScope.path();
    if (privateFile !== null) this.localScope.remove(projectDir);
    return { ...this.mcpJson.unregister(projectDir), privateFile };
  }

  /** How the settings file must list the server: a private entry needs no line, and git's own .mcp.json entry keeps the one it has. */
  listing(projectDir: string): ServerListing {
    if (!this.isPrivate(projectDir)) return "listed";
    return this.mcpJson.heldByGit(projectDir) ? "as it is" : "unlisted";
  }

  /** The entry Claude Code uses: the private one, which wins, else .mcp.json's; null when there is none. Throws when a file cannot be read. */
  entry(projectDir: string): JsonObject | null {
    return this.localScope.entry(projectDir) ?? this.mcpJson.entry(projectDir);
  }

  /**
   * The tmb command the entry runs, without the tool server words tmb adds. Null when there is no
   * entry, or the file or the entry cannot be read. Never throws.
   */
  wiredCommand(projectDir: string): string[] | null {
    let entry: JsonObject | null;
    try {
      entry = this.entry(projectDir);
    } catch {
      return null;
    }
    const words = entry === null ? null : commandOfEntry(entry);
    if (words === null) return null;
    const tail = words.slice(1).slice(-SERVER_WORDS.length);
    const own = tail.length === SERVER_WORDS.length && tail.every((word, index) => word === SERVER_WORDS[index]);
    return own ? words.slice(0, -SERVER_WORDS.length) : words;
  }

  /** What `tmb doctor` finds different from what `register` would leave, one line each. Never writes. */
  gaps(projectDir: string, tmbCommand: readonly string[]): string[] {
    const isPrivate = this.isPrivate(projectDir);
    const file = isPrivate ? this.localScope.path() : FILES.mcpJson;
    const gaps: string[] = [];
    try {
      const entry = isPrivate ? this.localScope.entry(projectDir) : this.mcpJson.entry(projectDir);
      if (entry === null) gaps.push(`${file} does not register the tmb tool server${isPrivate ? " for this repo" : ""}`);
      else if (!runsCommand(entry, serverCommand(tmbCommand))) gaps.push(`${file} registers the tmb tool server with another command than this tmb's`);
    } catch (error) {
      gaps.push(`${file} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!isPrivate) return gaps;
    try {
      if (this.mcpJson.entry(projectDir) !== null && !this.mcpJson.heldByGit(projectDir)) gaps.push(`${FILES.mcpJson} still registers the tmb tool server, which belongs in ${file}`);
    } catch (error) {
      gaps.push(`${FILES.mcpJson} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
    }
    return gaps;
  }
}

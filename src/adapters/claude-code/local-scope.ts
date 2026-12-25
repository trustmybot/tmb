// Claude Code's local-scope tool servers: the user's private servers for one repo, kept in the user's
// own .claude.json and never in the repo. tmb reads the file, and changes it only through the `claude`
// program: a running Claude Code rewrites the file itself, so a write of tmb's could lose the user's data.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { messageOf, runGit, withoutHandOverVariables } from "../../engine/index.ts";
import { hostFolder, isObject, type JsonObject, programCall, readJsonObject } from "../common/index.ts";
import { HOST_COMMAND, SERVER_KEY, USER_CONFIG_FILE } from "./host.ts";

/** How long one `claude mcp` command may take before tmb stops waiting for it. */
const CLAUDE_TIMEOUT_MS = 30_000;

/** What `claude mcp add` can write of an entry; it adds `type` and `env` itself. */
const ADDED_FIELDS: readonly string[] = ["type", "command", "args", "env"];

/** An entry's command and args, or null when it holds none a program can be started with. */
export function commandOfEntry(entry: JsonObject): string[] | null {
  const args = entry.args ?? [];
  if (typeof entry.command !== "string" || entry.command === "") return null;
  return Array.isArray(args) && args.every((arg) => typeof arg === "string") ? [entry.command, ...(args as string[])] : null;
}

/** Whether the entry runs exactly `command`; the fields Claude Code adds of its own are not compared. */
export function runsCommand(entry: JsonObject | null, command: readonly string[]): boolean {
  return entry !== null && JSON.stringify(commandOfEntry(entry)) === JSON.stringify(command);
}

/** Runs `claude <args>` in the project, with no shell unless `claude` is a batch file on Windows; throws naming the command and what it said when it fails. */
function runClaude(projectDir: string, args: readonly string[]): void {
  const command = `\`${[HOST_COMMAND, ...args].map((word) => (word === "" || /\s/.test(word) ? JSON.stringify(word) : word)).join(" ")}\``;
  const binary = Bun.which(HOST_COMMAND, { PATH: process.env.PATH ?? "" });
  if (!binary) throw new Error(`${command} could not run: no \`${HOST_COMMAND}\` is on the PATH`);
  const call = programCall(binary, args);
  const result = spawnSync(call.file, call.args, {
    cwd: projectDir,
    encoding: "utf8",
    timeout: CLAUDE_TIMEOUT_MS,
    env: withoutHandOverVariables(process.env),
    ...(call.verbatim ? { windowsVerbatimArguments: true } : {}),
  });
  if (result.error) throw new Error(`${command} could not run: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${command} exited ${result.status}: ${`${result.stderr}\n${result.stdout}`.trim() || "it said nothing"}`);
}

/** A folder's name as compared: Claude Code may spell it with other separators or another Unicode form than git. */
const folderKey = (folder: string) => (path.sep === "\\" ? folder.replaceAll("\\", "/") : folder).normalize("NFC");

/** tmb's private entry for a repo, in the user's .claude.json. */
export class LocalScope {
  /** The user's .claude.json: in the folder CLAUDE_CONFIG_DIR names, else in the user's home folder. */
  path(): string {
    return path.join(hostFolder(process.env, "CLAUDE_CONFIG_DIR", ""), USER_CONFIG_FILE);
  }

  /**
   * The folder Claude Code keeps the project's private servers under: the top of the repo's main
   * checkout, for its subfolders and linked worktrees too. A linked worktree of a repo whose git
   * folder is not named .git goes by that git folder. Null in no git work tree.
   */
  folder(projectDir: string): string | null {
    const found = runGit(projectDir, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--show-toplevel"]);
    if (!found.ok) return null;
    const [gitDir, common = "", top = ""] = found.stdout.split(/\r?\n/);
    if (gitDir === common) return top;
    return path.basename(common) === ".git" ? path.dirname(common) : common;
  }

  /** tmb's private entry for the project's repo, or null when there is none. Throws when the file cannot be read. */
  entry(projectDir: string): JsonObject | null {
    const folder = this.folder(projectDir);
    const projects = folder === null ? undefined : readJsonObject(this.path()).projects;
    if (folder === null || !isObject(projects)) return null;
    const key = Object.keys(projects).find((name) => folderKey(name) === folderKey(folder));
    const project = key === undefined ? undefined : projects[key];
    const servers = isObject(project) ? project.mcpServers : undefined;
    const entry = isObject(servers) ? servers[SERVER_KEY] : undefined;
    return isObject(entry) ? entry : null;
  }

  /**
   * Makes the private entry run `command`; returns whether it changed. `claude mcp add` refuses a
   * name that exists, so another entry is removed first, and put back when the add fails.
   */
  register(projectDir: string, command: readonly string[]): boolean {
    const before = this.entry(projectDir);
    if (runsCommand(before, command)) return false;
    if (before !== null) this.remove(projectDir);
    try {
      this.add(projectDir, command);
    } catch (error) {
      throw before === null ? error : new Error(`${messageOf(error)}; ${this.putBack(projectDir, before)}`);
    }
    // A Claude Code that keeps the entry elsewhere would leave tmb blind to it, so the caller must not drop the old one.
    if (!runsCommand(this.entry(projectDir), command)) throw new Error(`\`${HOST_COMMAND} mcp add\` ended well, but ${this.path()} holds no such ${SERVER_KEY} entry for ${this.folder(projectDir)}`);
    return true;
  }

  remove(projectDir: string): void {
    runClaude(projectDir, ["mcp", "remove", "-s", "local", SERVER_KEY]);
  }

  private add(projectDir: string, command: readonly string[], env: JsonObject = {}): void {
    const variables = Object.entries(env).flatMap(([name, value]) => ["-e", `${name}=${value}`]);
    runClaude(projectDir, ["mcp", "add", "-s", "local", SERVER_KEY, ...variables, "--", ...command]);
  }

  /** Adds an entry tmb took out again, and says how that went; never the values of its variables, which may be secret. */
  private putBack(projectDir: string, entry: JsonObject): string {
    const command = commandOfEntry(entry);
    if (command === null) return "the entry it replaced ran no program, so it was not put back";
    try {
      this.add(projectDir, command, isObject(entry.env) ? entry.env : {});
    } catch {
      return `the entry it replaced, which ran \`${command.join(" ")}\`, could not be put back`;
    }
    const lost = Object.keys(entry).filter((field) => !ADDED_FIELDS.includes(field));
    return `the entry it replaced was put back${lost.length === 0 ? "" : ` without its ${lost.join(", ")}`}`;
  }
}

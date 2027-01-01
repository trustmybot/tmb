// tmb's one Codex entry for all projects, in the user's Codex folder: the tool server in config.toml, the
// hooks in hooks.json, and tmb's own list of the projects that use them. Codex has no private place for
// one project, and in a folder with no tmb project tmb says nothing, so one entry serves every project and
// none of it is in a repo.
import { existsSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import { programOfCommand, projectDbPath } from "../../engine/index.ts";
import { hostFolder, listed, readHumanJson, writeWhole } from "../common/index.ts";
import type { MachineWiring } from "../host-adapter.ts";
import { ConfigTable } from "./config-toml.ts";
import { HooksJson } from "./hooks-json.ts";
import { USER_FOLDER } from "./host.ts";

/** The mode of a file tmb makes here: Codex keeps its own config to the user alone. */
const PRIVATE_MODE = 0o600;

/** The projects on the entry, by resolved path, and which of Codex's two files tmb made. */
type ProjectList = { projects: string[]; created: { config: boolean; hooks: boolean } };

/** A folder's path with every link in it followed, so two spellings of one folder compare equal. */
export function resolved(dir: string): string {
  try {
    return realpathSync.native(dir);
  } catch {
    return path.resolve(dir);
  }
}

export const hooksNamed = (events: readonly string[]) => `the ${listed(events)} hook${events.length > 1 ? "s" : ""}`;

/** What to say of a hooks file that lacks hooks of tmb's; null when it has them all. Throws when the file cannot be read. */
export function missingHooksLine(hooks: HooksJson): string | null {
  const missing = hooks.missing();
  return missing.length === 0 ? null : `${hooks.file} does not wire ${hooksNamed(missing)} of tmb's`;
}

/** tmb's entry in the user's Codex folder, which each call finds anew from the environment. */
export class UserWideWiring {
  /** The folder CODEX_HOME names, else .codex in the user's home folder. */
  folder(): string {
    return path.resolve(hostFolder(process.env, USER_FOLDER.variable, USER_FOLDER.name));
  }

  get config(): ConfigTable {
    return new ConfigTable(path.join(this.folder(), USER_FOLDER.config));
  }

  get hooks(): HooksJson {
    return new HooksJson(path.join(this.folder(), USER_FOLDER.hooks), true);
  }

  private get listFile(): string {
    return path.join(this.folder(), USER_FOLDER.projects);
  }

  private readList(): ProjectList {
    const { projects = [], created } = readHumanJson(this.listFile);
    if (!Array.isArray(projects) || !projects.every((project) => typeof project === "string")) throw new Error(`projects in ${this.listFile} is not a list of paths; fix it, then run tmb again`);
    const made = (created ?? {}) as Partial<Record<"config" | "hooks", unknown>>;
    return { projects, created: { config: made.config === true, hooks: made.hooks === true } };
  }

  private writeList(list: ProjectList): void {
    writeWhole(this.listFile, `${JSON.stringify(list, null, 2)}\n`, PRIVATE_MODE);
  }

  /** Throws, naming the file, when one of the three files cannot be read or edited. Never writes. */
  check(): void {
    this.config.check();
    this.hooks.check();
    this.readList();
  }

  /** Whether the folder is the project's own .codex too, as when the home folder is a project. */
  isInside(projectDir: string): boolean {
    return resolved(path.join(projectDir, USER_FOLDER.name)) === resolved(this.folder());
  }

  /** Whether the project is on the list. Throws when the list cannot be read. */
  lists(projectDir: string): boolean {
    return this.readList().projects.includes(resolved(projectDir));
  }

  /** Whether the entry wires the project: it is there, and the list names the project. Never throws. */
  wires(projectDir: string): boolean {
    try {
      return this.lists(projectDir) && this.config.registers();
    } catch {
      return false;
    }
  }

  /** The program the tool server runs; null when it cannot be told. Never throws. */
  private serverProgram(): string | null {
    const command = this.config.command();
    return command === null ? null : programOfCommand(command);
  }

  /** Whether the server or a hook runs another tmb program than `tmbCommand`'s; the same program at another path is not another. Throws when the hooks cannot be read. */
  runsAnother(tmbCommand: readonly string[]): boolean {
    const program = programOfCommand(tmbCommand);
    const server = this.serverProgram();
    return (server !== null && server !== program) || this.hooks.programs().some((other) => other !== program);
  }

  /** What to say when the server and the hooks do not all run one program; null when they do. Throws when the hooks cannot be read. */
  private splitPrograms(): string | null {
    const server = this.serverProgram();
    const hooks = this.hooks.programs();
    if (new Set([...(server === null ? [] : [server]), ...hooks]).size <= 1) return null;
    return `${this.config.file} runs ${server ?? "no program tmb can read"} and tmb's hooks in ${this.hooks.file} run ${listed(hooks)}; init with the program you want sets both, for every project that uses them`;
  }

  /** Whether the entry wires the project, each of tmb's hooks is there, and the server and the hooks run one program. Never throws. */
  wiresFully(projectDir: string): boolean {
    try {
      return this.wires(projectDir) && this.hooks.missing().length === 0 && this.splitPrograms() === null;
    } catch {
      return false;
    }
  }

  /** The tmb command the entry runs for the project; null when it does not wire the project, or cannot be read. Never throws. */
  wiredCommand(projectDir: string): string[] | null {
    return this.wires(projectDir) ? this.config.command() : null;
  }

  /** Makes the entry and the hooks run `tmbCommand`, with the project on the list; returns what changed, one line each. */
  register(projectDir: string, tmbCommand: readonly string[]): string[] {
    this.check();
    const { config, hooks } = this;
    const list = this.readList();
    const project = resolved(projectDir);
    const next: ProjectList = {
      projects: list.projects.includes(project) ? list.projects : [...list.projects, project],
      created: { config: list.created.config || !existsSync(config.file), hooks: list.created.hooks || !existsSync(hooks.file) },
    };
    // The list goes first, so no entry is ever left with no project to its name.
    if (JSON.stringify(next) !== JSON.stringify(list)) this.writeList(next);

    const lines: string[] = [];
    const server = config.put(tmbCommand, PRIVATE_MODE);
    if (!server.changed) lines.push(`${config.file} already registers the tmb tool server for all your projects; nothing to add.`);
    else if (server.replaced !== null) lines.push(`Replaced the tmb program in ${config.file}: every project that uses this entry now runs \`${tmbCommand.join(" ")}\`, not \`${server.replaced.join(" ")}\`.`);
    else lines.push(`${server.created ? "Created" : "Registered the tmb tool server in"} ${config.file}${server.created ? " with the tmb tool server" : ""}, for all your projects.`);

    const wired = hooks.put(tmbCommand, PRIVATE_MODE);
    if (wired.hooksAdded.length === 0) lines.push(`${hooks.file} already wires tmb's hooks for all your projects; nothing to add.`);
    else lines.push(wired.created ? `Created ${hooks.file} with ${hooksNamed(wired.hooksAdded)}, for all your projects.` : `Added ${hooksNamed(wired.hooksAdded)} to ${hooks.file}, for all your projects.`);
    return lines;
  }

  /**
   * Takes the project off the list, and the entry and the hooks out once no listed project that still
   * has a record is left; returns what changed, one line each, none for a project not on the list.
   */
  release(projectDir: string): string[] {
    const list = this.readList();
    const project = resolved(projectDir);
    if (!list.projects.includes(project)) return [];
    const rest = list.projects.filter((other) => other !== project);
    const users = rest.filter((other) => existsSync(projectDbPath(other)));
    if (users.length === 0) return this.takeOut();
    this.writeList({ ...list, projects: rest });
    return [`Kept the tmb tool server and hooks in ${this.folder()}: ${users.length} other project${users.length === 1 ? " uses" : "s use"} them (${users.join(", ")}).`];
  }

  /** Takes the entry, the hooks and the list out, whichever projects use them; returns what changed, one line each. */
  takeOut(): string[] {
    this.check();
    const { config, hooks } = this;
    const { created } = this.readList();
    const lines: string[] = [];
    const { hooksRemoved, fileDeleted } = hooks.takeOut(created.hooks);
    if (hooksRemoved.length > 0) lines.push(fileDeleted ? `Removed ${hooksNamed(hooksRemoved)} and the now-empty ${hooks.file}.` : `Removed ${hooksNamed(hooksRemoved)} from ${hooks.file}.`);
    const server = config.takeOut(created.config);
    if (server.removed) lines.push(server.fileDeleted ? `Removed the tmb tool server and the now-empty ${config.file}.` : `Removed the tmb tool server from ${config.file}.`);
    if (existsSync(this.listFile)) {
      rmSync(this.listFile);
      lines.push(`Deleted tmb's list of projects, ${this.listFile}.`);
    }
    return lines;
  }

  /** What the entry runs and which files hold tmb's part; null when there is none. Throws when tmb wired this folder and a file cannot be read. */
  machineWiring(): MachineWiring | null {
    const { config, hooks } = this;
    if (existsSync(this.listFile)) this.check();
    const command = config.command();
    if (command === null) return null;
    const files = [{ file: config.file, part: "the tmb tool server in it; the rest stays" }];
    if (hooks.wiresTmb()) files.push({ file: hooks.file, part: "tmb's hooks in it; the rest stays" });
    if (existsSync(this.listFile)) files.push({ file: this.listFile, part: "tmb's list of the projects that use them" });
    return { command, files };
  }

  /** What `tmb doctor` finds wrong with the entry for a project on the list, one line each. Never writes. */
  gaps(projectDir: string): string[] {
    try {
      if (!this.lists(projectDir)) return [];
      const { config, hooks } = this;
      config.check();
      const missing = missingHooksLine(hooks);
      const split = this.splitPrograms();
      return [
        ...(config.registers() ? [] : [`${config.file} does not register the tmb tool server`]),
        ...(missing === null ? [] : [missing]),
        ...(split === null ? [] : [split]),
      ];
    } catch (error) {
      return [error instanceof Error ? error.message : String(error)];
    }
  }
}

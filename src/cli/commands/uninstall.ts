// `tmb uninstall`: removes the running program from this machine, with its state folder and the
// builds kept there (trustmybot/tmb#498). It is the Human's alone: the command line's Human gate
// prints the plan, then runs it only on a terminal after a typed yes. Projects keep their wiring
// and their record: tmb keeps no list of them, so each is undone there with `tmb remove`.
import { spawn } from "node:child_process";
import { existsSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { runningName } from "../../engine/index.ts";
import { listed, ParsedCommand, type Runtime } from "../program/index.ts";
import { isProcessRunning, keptBuilds } from "../updates/index.ts";

/** What an uninstall deletes: the program file and the state folder, which holds the kept builds. */
export type UninstallPlan = {
  readonly program: string;
  /** The state folder, or null when there is none on disk. */
  readonly stateDir: string | null;
  /** Each kept build's folder inside the state folder, deleted with it. */
  readonly builds: readonly string[];
};

/** The plan for this tmb, or why it cannot uninstall itself. */
export function uninstallPlan(runtime: Runtime): { ok: true; plan: UninstallPlan } | { ok: false; reason: string } {
  const program = runtime.installed;
  if (program === null) return { ok: false, reason: "this tmb runs from source, so there is no installed program to remove; nothing was deleted" };
  const stateDir = path.resolve(runtime.updaterOptions().stateDir);
  // A state folder named by TMB_STATE_DIR could be one a person keeps other things in.
  const home = runtime.env.HOME || runtime.env.USERPROFILE || homedir();
  if (stateDir === path.parse(stateDir).root || stateDir === path.resolve(home)) {
    return { ok: false, reason: `the state folder is ${stateDir}, which tmb does not delete; set TMB_STATE_DIR to tmb's own folder or remove it by hand; nothing was deleted` };
  }
  if (isInside(program, stateDir)) {
    return { ok: false, reason: `${program} is a build kept in the state folder ${stateDir}; run the installed program's uninstall instead; nothing was deleted` };
  }
  const present = existsSync(stateDir);
  return { ok: true, plan: { program, stateDir: present ? stateDir : null, builds: present ? keptBuilds(stateDir, isProcessRunning).map((build) => build.dir) : [] } };
}

function isInside(file: string, dir: string): boolean {
  const relative = path.relative(dir, path.resolve(file));
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/** What the Human reads before the yes: each path that goes, and what stays in the projects. */
export function uninstallPlanLines(plan: UninstallPlan): string[] {
  const name = runningName();
  const lines = ["tmb uninstall deletes:", `  ${plan.program} (the program)`];
  if (plan.stateDir !== null) lines.push(`  ${plan.stateDir} (its state folder, with the code-graph copy and the kept builds)`);
  for (const build of plan.builds) lines.push(`    ${build} (a kept build)`);
  lines.push(
    "Nothing else is deleted. tmb keeps no list of the projects wired to this program: each keeps its wiring and its record.",
    `To undo a project's wiring, run \`${name} remove <project-name>\` in it, or \`${name} purge <project-name>\` to delete its record too, before you uninstall: both need this program.`,
  );
  return lines;
}

/**
 * How Windows removes a running .exe, which it cannot delete: rename it aside in its folder, which
 * Windows allows, then a hidden PowerShell waits for this process to exit and deletes the file.
 */
export function windowsDeferredDelete(program: string, pid: number): { aside: string; command: string; args: string[] } {
  const aside = `${program}.uninstalled-${pid}`;
  const quoted = `'${aside.replace(/'/g, "''")}'`;
  return {
    aside,
    command: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", `Wait-Process -Id ${pid} -ErrorAction SilentlyContinue; Remove-Item -LiteralPath ${quoted} -Force`],
  };
}

/** Starts `command` apart from this process, so it outlives it. */
export type Detach = (command: string, args: readonly string[]) => void;

const detach: Detach = (command, args) => {
  spawn(command, [...args], { detached: true, stdio: "ignore", windowsHide: true }).unref();
};

/** Deletes the program file; on Windows, renames it aside and leaves its deletion to a detached process. Returns what it did. */
export function removeProgram(program: string, platform: NodeJS.Platform, pid: number, start: Detach = detach): string {
  if (platform !== "win32") {
    rmSync(program, { force: true });
    return `Deleted ${program}.`;
  }
  const plan = windowsDeferredDelete(program, pid);
  renameSync(program, plan.aside);
  start(plan.command, plan.args);
  return `Moved ${program} to ${plan.aside}; it is deleted once this tmb exits.`;
}

export class UninstallCommand extends ParsedCommand<void> {
  readonly name = "uninstall";
  readonly summary = "Remove this tmb program from the machine";
  readonly listing = listed("Program");
  /** It removes the installed program itself, never a kept build. */
  override readonly handsOver = false;

  constructor(private readonly runtime: Runtime) {
    super();
  }

  usage(): string {
    return `  tmb uninstall             Remove this program from the machine, with its state folder and
                            the builds kept there; projects keep their wiring and record.
                            It lists each path, then runs only on a terminal after a typed yes`;
  }

  protected parse(args: readonly string[]): void {
    parseArgs({ args: [...args], options: {}, allowPositionals: false, strict: true });
  }

  protected execute(): number {
    const found = uninstallPlan(this.runtime);
    if (!found.ok) {
      this.runtime.err(`tmb uninstall: ${found.reason}`);
      return 1;
    }
    const { plan } = found;
    if (plan.stateDir !== null) {
      rmSync(plan.stateDir, { recursive: true, force: true });
      this.runtime.out(`Deleted ${plan.stateDir}.`);
    }
    this.runtime.out(removeProgram(plan.program, this.runtime.ports.platform, this.runtime.ports.pid));
    return 0;
  }
}

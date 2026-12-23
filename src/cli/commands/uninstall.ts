// `tmb uninstall`: removes the running program from this machine, with its state folder and the
// builds kept there (trustmybot/tmb#498). It is the Human's alone: the command line's Human gate
// prints the plan, then runs it only on a terminal after a typed yes. A host's entry shared by all
// projects goes too when it runs this program. What is in a project stays: each is undone there with `tmb remove`.
import { spawn } from "node:child_process";
import { existsSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { HOST_ADAPTERS, type HostAdapter, type MachineWiring } from "../../adapters/index.ts";
import { type CodeGraphRelease, codeGraphRelease, releaseCodeGraph } from "../code-graph-command/index.ts";
import { runningName } from "../../engine/index.ts";
import { listed, ParsedCommand, type Runtime } from "../program/index.ts";
import { buildsDir, isProcessRunning, keptBuilds, unknownStateEntries, type UpdaterOptions } from "../updates/index.ts";

/** What an uninstall deletes: the program file, the state folder, which holds the kept builds, and the hosts' shared wiring that runs the program. */
export type UninstallPlan = {
  readonly program: string;
  /** The state folder, or null when there is none on disk. */
  readonly stateDir: string | null;
  /** Each kept build's folder inside the state folder, deleted with it. */
  readonly builds: readonly string[];
  /** The link to the code-graph command this program placed, and the program it is handed to, if any; null when the link is not this program's. */
  readonly codeGraph: CodeGraphRelease | null;
  /** Each host whose wiring in the user's own files runs this program, with those files. */
  readonly wiring: readonly { readonly adapter: HostAdapter; readonly files: MachineWiring["files"] }[];
};

const NOTHING_DELETED = "nothing was deleted";

/** The plan for this tmb, or why it cannot uninstall itself. Every refusal comes before the yes. */
export function uninstallPlan(runtime: Runtime): { ok: true; plan: UninstallPlan } | { ok: false; reason: string } {
  const program = runtime.installed;
  if (program === null) return { ok: false, reason: `this tmb runs from source, so there is no installed program to remove; ${NOTHING_DELETED}` };
  const name = runningName();
  const stateDir = path.resolve(runtime.updaterOptions().stateDir);
  // Bun gives the program's path through symlinks resolved, so every side is compared as a real path:
  // a home reached through a symlink must not slip past as some other folder.
  const realState = realPath(stateDir);
  const home = runtime.env.HOME || runtime.env.USERPROFILE || homedir();
  if (realState === path.parse(realState).root) {
    return { ok: false, reason: `the state folder ${stateDir} is the root folder, which tmb never deletes; point TMB_STATE_DIR at tmb's own state folder, or unset it; ${NOTHING_DELETED}` };
  }
  if (realState === realPath(home)) {
    return { ok: false, reason: `the state folder ${stateDir} is the home folder, which tmb never deletes; point TMB_STATE_DIR at tmb's own state folder, or unset it; ${NOTHING_DELETED}` };
  }
  if (existsSync(realState) && !statSync(realState).isDirectory()) {
    return { ok: false, reason: `the state folder ${stateDir} is a file, not a folder, which tmb never deletes; point TMB_STATE_DIR at tmb's own state folder, or unset it; ${NOTHING_DELETED}` };
  }
  const realProgram = realPath(program);
  if (isInside(realProgram, realPath(buildsDir(stateDir)))) {
    return {
      ok: false,
      reason: `${program} is a build kept in the state folder ${stateDir}, not an installed program; run \`${name} uninstall\` with the installed program, which deletes the kept builds with the state folder, or delete ${stateDir} by hand when no installed program is left; ${NOTHING_DELETED}`,
    };
  }
  if (isInside(realProgram, realState)) {
    const programFolder = path.dirname(program);
    const holds = realState === realPath(programFolder) ? "is the program's own folder" : `holds the program's own folder ${programFolder}`;
    return {
      ok: false,
      reason: `the state folder ${stateDir} ${holds}, so deleting it would delete more than tmb's state; point TMB_STATE_DIR at a folder of tmb's own, or remove the program and its state by hand; ${NOTHING_DELETED}`,
    };
  }
  const unknown = unknownStateEntries(stateDir);
  if (unknown.length > 0) {
    return {
      ok: false,
      reason: `the state folder ${stateDir} holds ${unknown.join(", ")}, which tmb does not write there, so it may not be tmb's state folder; point TMB_STATE_DIR at tmb's own state folder, or move those out of it first; ${NOTHING_DELETED}`,
    };
  }
  const present = existsSync(stateDir);
  const builds = present ? keptBuilds(stateDir, isProcessRunning) : [];
  const inUse = builds.filter((build) => build.usedBy.length > 0);
  if (inUse.length > 0) {
    const uses = inUse.map((build) => `${build.version} by ${build.usedBy.map((entry) => `session ${entry.pid} in ${entry.project}`).join(", ")}`);
    return { ok: false, reason: `running sessions use builds kept in ${stateDir} (${uses.join("; ")}); end those sessions first, then run \`${name} uninstall\` again; ${NOTHING_DELETED}` };
  }
  const wiring: UninstallPlan["wiring"][number][] = [];
  let codeGraph: CodeGraphRelease | null;
  try {
    codeGraph = codeGraphRelease(installOf(runtime, program), runtime.codeGraphPorts());
    for (const adapter of HOST_ADAPTERS) {
      const found = adapter.machineWiring?.() ?? null;
      if (found !== null && realPath(found.command[0]!) === realProgram) wiring.push({ adapter, files: found.files });
    }
  } catch (error) {
    return { ok: false, reason: `${messageOf(error)}; ${NOTHING_DELETED}` };
  }
  return { ok: true, plan: { program, stateDir: present ? stateDir : null, builds: builds.map((build) => build.dir), codeGraph, wiring } };
}

/** The install whose code-graph command goes: the program that is deleted, whatever file its updates replace. */
function installOf(runtime: Runtime, program: string): UpdaterOptions {
  return { ...runtime.updaterOptions(), target: program };
}

/** `file` with every symlink resolved; for a path not on disk, its nearest existing folder's real path with the rest joined on. */
function realPath(file: string): string {
  const absolute = path.resolve(file);
  try {
    return realpathSync(absolute);
  } catch {
    const parent = path.dirname(absolute);
    return parent === absolute ? absolute : path.join(realPath(parent), path.basename(absolute));
  }
}

function isInside(file: string, dir: string): boolean {
  const relative = path.relative(dir, file);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/** What the Human reads before the yes: each path that goes, and what stays in the projects. */
export function uninstallPlanLines(plan: UninstallPlan): string[] {
  const name = runningName();
  const lines = ["tmb uninstall deletes:", `  ${plan.program} (the program)`];
  if (plan.codeGraph !== null && plan.codeGraph.handedTo === null) lines.push(`  ${plan.codeGraph.link} (the code-graph command it installed)`);
  if (plan.stateDir !== null) lines.push(`  ${plan.stateDir} (its state folder, with the kept builds)`);
  for (const build of plan.builds) lines.push(`    ${build} (a kept build)`);
  for (const { adapter, files } of plan.wiring) {
    lines.push(`It takes out what every project shares in ${adapter.name}:`, ...files.map(({ file, part }) => `  ${file} (${part})`));
  }
  if (plan.codeGraph?.handedTo) lines.push(`It hands ${plan.codeGraph.link} to ${plan.codeGraph.handedTo.program}, whose code-graph ${plan.codeGraph.handedTo.version} it then runs.`);
  lines.push(
    "Nothing else is deleted. Each project wired to this program keeps tmb's files in it and its record.",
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

/** Starts `command` apart from this process, so it outlives it; resolves to the error when it could not start, else null. */
export type Detach = (command: string, args: readonly string[]) => Promise<Error | null>;

const detach: Detach = (command, args) =>
  new Promise((resolve) => {
    try {
      const child = spawn(command, [...args], { detached: true, stdio: "ignore", windowsHide: true });
      child.once("error", (error) => resolve(error));
      child.once("spawn", () => {
        child.unref();
        resolve(null);
      });
    } catch (error) {
      resolve(error instanceof Error ? error : new Error(String(error)));
    }
  });

/**
 * Deletes the program file; on Windows, renames it aside and leaves its deletion to a detached process,
 * renaming it back when that process cannot start. Returns what it did; throws, saying what is left, on failure.
 */
export async function removeProgram(program: string, platform: NodeJS.Platform, pid: number, start: Detach = detach): Promise<string> {
  if (platform !== "win32") {
    rmSync(program, { force: true });
    return `Deleted ${program}.`;
  }
  const plan = windowsDeferredDelete(program, pid);
  renameSync(program, plan.aside);
  const failed = await start(plan.command, plan.args);
  if (failed === null) return `Moved ${program} to ${plan.aside}; it is deleted once this tmb exits.`;
  try {
    renameSync(plan.aside, program);
  } catch (error) {
    throw new Error(`PowerShell could not start to delete it (${failed.message}), and renaming ${plan.aside} back failed (${messageOf(error)}); delete ${plan.aside} by hand`);
  }
  throw new Error(`PowerShell could not start to delete it (${failed.message}); it was put back, so delete it by hand once this tmb exits`);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class UninstallCommand extends ParsedCommand<void> {
  readonly name = "uninstall";
  readonly summary = "Remove this tmb program from the machine";
  readonly listing = listed("Program");
  /** It removes the installed program itself, never a kept build. */

  constructor(
    private readonly runtime: Runtime,
    private readonly start: Detach = detach,
  ) {
    super();
  }

  usage(): string {
    return `  tmb uninstall             Remove this program from the machine, with its state folder,
                            the builds kept there, the code-graph command it installed and
                            the host entry all projects share;
                            projects keep tmb's files in them and their record.
                            It lists each path, then runs only on a terminal after a typed yes`;
  }

  protected parse(args: readonly string[]): void {
    parseArgs({ args: [...args], options: {}, allowPositionals: false, strict: true });
  }

  /** The shared wiring first, so no host is left calling a program that is gone, then the program, then its code-graph command, whose copy is in the state folder, then that folder; a step that fails is reported, and the others still run. */
  protected async execute(): Promise<number> {
    const found = uninstallPlan(this.runtime);
    if (!found.ok) {
      this.runtime.err(`tmb uninstall: ${found.reason}`);
      return 1;
    }
    const { plan } = found;
    const left: string[] = [];
    for (const { adapter, files } of plan.wiring) {
      try {
        for (const line of adapter.removeMachineWiring?.() ?? []) this.runtime.out(line);
      } catch (error) {
        left.push(`  tmb's ${adapter.name} wiring in ${files.map(({ file }) => file).join(", ")}: ${messageOf(error)}`);
      }
    }
    try {
      this.runtime.out(await removeProgram(plan.program, this.runtime.ports.platform, this.runtime.ports.pid, this.start));
    } catch (error) {
      left.push(`  ${plan.program} (the program): ${messageOf(error)}`);
    }
    if (plan.codeGraph !== null) {
      try {
        const released = releaseCodeGraph(installOf(this.runtime, plan.program), this.runtime.codeGraphPorts());
        if (released !== null) this.runtime.out(released);
      } catch (error) {
        left.push(`  ${plan.codeGraph.link} (the code-graph command): ${messageOf(error)}`);
      }
    }
    if (plan.stateDir !== null) {
      try {
        rmSync(plan.stateDir, { recursive: true, force: true });
        this.runtime.out(`Deleted ${plan.stateDir}.`);
      } catch (error) {
        left.push(`  ${plan.stateDir} (the state folder, perhaps in part): ${messageOf(error)}`);
      }
    }
    if (left.length === 0) return 0;
    this.runtime.err(["tmb uninstall: could not delete everything; still on disk:", ...left, "Fix the cause named, then delete what is left by hand."].join("\n"));
    return 1;
  }
}

// Hands a call over to the build a running session pinned its project to (trustmybot/tmb#159): a
// hook, the tool server, git's push hook or a command typed by hand all run that build while a
// task is open there and the session has not moved. Only the installed tmb hands over, once: the
// kept build never hands over again.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { projectRootOf, withoutHandOverVariables } from "../../engine/index.ts";
import type { Command, Runtime } from "../program/index.ts";
import { HANDED_OVER_VARIABLE, INSTALLED_FILE_VARIABLE, type PinHold, pinLines, type Updater } from "../updates/index.ts";

/** A call the kept build `build` ran, and its exit code. */
export type HandedOver = { status: number; build: string; hold: PinHold };

/** What `--version` adds below the kept build's own line in a pinned project: the installed build, and why this project is not on it yet. */
export function pinnedVersionLine(program: string, installed: string, kept: string, hold?: PinHold): string {
  const line = `${program} ${installed} is installed; this project stays on ${kept} while a task is open there, and its sessions move at their next tool call once the task closes.`;
  return hold === undefined ? line : [line, ...pinLines(hold)].join("\n");
}

export class HandOver {
  constructor(private readonly runtime: Runtime) {}

  /**
   * Runs the call `name rest` in the kept build when one holds its project; that build and its exit
   * code, or null to run this build. `command` is the table's command of that name, if there is one.
   */
  run(name: string, command: Command | undefined, rest: readonly string[]): HandedOver | null {
    const { runtime } = this;
    if (runtime.env[HANDED_OVER_VARIABLE] === "1") return null;
    let updater: Updater;
    let hold: PinHold | null;
    try {
      updater = runtime.updater();
      if (!updater.active) return null;
      hold = updater.holdOf(command?.projectOf?.(rest) ?? projectRootOf(runtime.cwd()));
    } catch {
      return null;
    }
    if (hold === null) return null;
    const pinned = hold.build;
    const kept = updater.keptFile(pinned);
    if (!existsSync(kept)) {
      runtime.err(`tmb: a session in this project started on ${updater.program.name} ${pinned}, which is no longer kept; this call runs ${runtime.version}.`);
      return null;
    }
    const result = spawnSync(kept, [name, ...rest], {
      stdio: "inherit",
      // Less the variables this tmb set for itself alone, such as code-graph's addon: the kept build loads its own.
      env: { ...withoutHandOverVariables(runtime.env), [HANDED_OVER_VARIABLE]: "1", [INSTALLED_FILE_VARIABLE]: updater.options.target! },
    });
    if (result.error) {
      runtime.err(`tmb: could not run ${updater.program.name} ${pinned} for this project (${result.error.message}); this call runs ${runtime.version}.`);
      return null;
    }
    return { status: result.status ?? 1, build: pinned, hold };
  }
}

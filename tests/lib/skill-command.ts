// Runs `tmb skill` as the command line does, for a test of what it prints and records.
import { HOST_ADAPTERS, type HostAdapter } from "../../src/adapters/index.ts";
import { extensionsCheck } from "../../src/cli/commands/doctor/extensions-check.ts";
import type { DoctorEnv } from "../../src/cli/commands/doctor/types.ts";
import { missingSkillsLine } from "../../src/cli/commands/hook.ts";
import { SkillCommand, skillPlan } from "../../src/cli/commands/skill.ts";
import { CommandLine } from "../../src/cli/dispatch/command-line.ts";
import type { CommandTable } from "../../src/cli/dispatch/registry.ts";
import type { Runtime } from "../../src/cli/program/index.ts";
import { readSettings, type Store } from "../../src/engine/index.ts";

/** Runs `tmb skill <args>` in `project` after the user's yes, with the hosts tmb ships for "every host"; returns its exit code, its stdout and its stderr. */
export async function runSkill(project: string, args: string[], adapters: readonly HostAdapter[] | "every host") {
  const out: string[] = [];
  const err: string[] = [];
  const context = { output: { out: (text: string) => out.push(text), err: (text: string) => err.push(text) }, cwd: () => project };
  const hosts = adapters === "every host" ? undefined : adapters;
  const shown = args[0] === "install" || args[0] === "remove" ? skillPlan(project, ["skill", ...args], hosts) : null;
  const code = await new SkillCommand(context, hosts).run(args, shown?.approved);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/**
 * Runs `tmb skill <args>` through the command line and its question, with the hosts tmb ships: `meanwhile`
 * runs while the question waits, then the user answers yes. Returns the exit code, the lines before the
 * question, the question, and what the command wrote after it.
 */
export async function askSkill(project: string, args: string[], meanwhile: () => void = () => {}) {
  const lines: string[] = [];
  let plan: string[] = [];
  let question = "";
  const output = { out: (text: string) => lines.push(text), err: (text: string) => lines.push(text) };
  const runtime = {
    ...output,
    output,
    attended: true,
    cwd: () => project,
    program: () => ({ name: "tmb" }),
    projectProgram: () => null,
    openTerminal: () => ({
      ask: async (asked: string) => {
        question = asked;
        plan = lines.splice(0);
        meanwhile();
        return "yes";
      },
      close: () => {},
    }),
  } as unknown as Runtime;
  const table = { get: () => new SkillCommand({ output, cwd: () => project }) } as unknown as CommandTable;
  const code = await new CommandLine(runtime, table).run(["skill", ...args]);
  return { code, plan, question, after: lines.join("\n") };
}

/** What a Claude Code session start, then `tmb doctor`, say of the installed skills' files, with the hosts tmb ships. */
export function skillFilesSaid(project: string, store: Store): { start: string; doctor: string } {
  const start = missingSkillsLine(project, HOST_ADAPTERS.find(({ id }) => id === "claude-code")!) ?? "";
  const env = { adapters: HOST_ADAPTERS, program: { name: "tmb" } } as unknown as DoctorEnv;
  return { start, doctor: (extensionsCheck(env, project, store, readSettings(store)).details ?? []).join("\n") };
}

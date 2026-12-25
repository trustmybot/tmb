// Runs `tmb skill` as the command line does, for a test of what it prints and records.
import type { HostAdapter } from "../../src/adapters/index.ts";
import { SkillCommand } from "../../src/cli/commands/skill.ts";

/** Runs `tmb skill <args>` in `project`, with the hosts tmb ships for "every host"; returns its exit code, its stdout and its stderr. */
export async function runSkill(project: string, args: string[], adapters: readonly HostAdapter[] | "every host") {
  const out: string[] = [];
  const err: string[] = [];
  const context = { output: { out: (text: string) => out.push(text), err: (text: string) => err.push(text) }, cwd: () => project };
  const code = await new SkillCommand(context, adapters === "every host" ? undefined : adapters).run(args);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

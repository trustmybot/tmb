// The short lines a cut session start gives in place of a section it has no room for, so that nothing the planner has
// to act on at the first session goes without a word: each names what is open and where to read or settle it.
import { namingProgram } from "../platform/index.ts";
import { type NotCompared, oneLineText } from "../session/index.ts";

/** The onboarding points still open, by name: the settings of the project that are not set, and those on the remote. */
export type OpenPoints = { unset: readonly string[]; remote: readonly string[] };

/** One line for the settings not set; empty with none. */
export function onboardingShortLine({ unset, remote }: OpenPoints): string {
  const open = [...unset, ...remote];
  return open.length === 0 ? "" : `Unset: ${open.join(", ")}. Load tmb-onboarding.`;
}

/** The line for the section on the incomplete code graph. */
export const graphShortLine = (): string => namingProgram("Code graph incomplete (`tmb doctor`): tell the user.");

/** The line for the base commits left to compare, which the project map's section says by area; empty with none. */
export function notComparedShortLine(left: readonly NotCompared[]): string {
  if (left.length === 0) return "";
  const counts = left.map(({ repo, most }) => (repo === null ? `${most}` : `${oneLineText(repo)} ${most}`));
  return namingProgram(`Base commits not compared yet: ${counts.join(", ")} (\`tmb index\`)`);
}

/** The line for what doctor finds, under its heading, which names the command. */
export const DOCTOR_SHORT_LINE = "Things need a look.";

/** The line under doctor's heading while its checks have not run in the project, as at the first session, which starts them. */
export const DOCTOR_NOT_RUN_LINE = "Not checked yet: run it.";

// The short lines a cut session start gives in place of a section it has no room for, so that nothing the planner has
// to act on at the first session goes without a word: each names what is open and where to read or settle it.
import { namingProgram } from "../platform/index.ts";

/** The onboarding points still open, by name: the settings of the project that are not set, and those on the remote. */
export type OpenPoints = { unset: readonly string[]; remote: readonly string[] };

/** One line for the settings not set; empty with none. */
export function onboardingShortLine({ unset, remote }: OpenPoints): string {
  const open = [...unset, ...remote];
  return open.length === 0 ? "" : `Unset: ${open.join(", ")}. Load tmb-onboarding.`;
}

/** The line for the section on the incomplete code graph. */
export const graphShortLine = (): string => namingProgram("Code graph incomplete (`tmb doctor`): tell the user.");

/** The line for what doctor finds, under its heading, which names the command. */
export const DOCTOR_SHORT_LINE = "Things need a look.";

/** The line under doctor's heading while its checks have not run in the project, as at the first session, which starts them. */
export const DOCTOR_NOT_RUN_LINE = "Not checked yet: run it.";

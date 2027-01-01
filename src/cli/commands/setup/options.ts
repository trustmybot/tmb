// What a setup run is given: the flags the command line passed, and the project and host it works on.
import type { HostAdapter } from "../../../adapters/index.ts";
import { type FeedbackEnv, type HostRole, type InstallOptions, validateHostRole, FALLBACK_BASE_BRANCH } from "../../../engine/index.ts";
import type { DoctorEnv } from "../../program/index.ts";

/** The flags init takes from the command line; each one is used without asking. */
export type SetupFlags = {
  host?: string;
  role?: string;
  /** The Human's yes to adding tmb's one line to each pre-push hook that is another tool's (trustmybot/tmb#184). */
  addPushGate?: boolean;
};

export type SetupOptions = {
  projectDir: string;
  tmbCommand: readonly string[];
  adapters: readonly HostAdapter[];
  flags: SetupFlags;
  /** Where init's few lines for the screen go; its details go to its log. */
  out: (line: string) => void;
  /** The ids of the hosts this release supports; init warns for any other. SUPPORTED_HOST_IDS unless given. */
  supportedHostIds?: readonly string[];
  /** The tmb program running setup, which the project is tied to; plain tmb at its package version unless given. */
  program?: { name: string; version: string };
  /** Whether `out` may be coloured: the heading and the commands of init's start steps are then painted. Plain unless given. */
  colour?: boolean;
  /** The feedback program's environment: init says in one line that the program is on. Nothing is said unless given. */
  feedback?: FeedbackEnv;
  /** What doctor's quick checks work with, which init runs at its end; none run unless given. */
  doctor?: DoctorEnv;
  /** Whether a person is at the terminal, who then reads the feedback program's first-run notice too; the planner gives it otherwise. */
  attended?: boolean;
  /** Where init looks for the tools the repo's languages miss; this machine's places unless given. */
  tools?: Pick<InstallOptions, "places">;
  /**
   * Starts the one background process that builds the project's code graphs that are missing or behind;
   * returns its process id, null when it did not start. Init then builds them while it waits, as it does when this is not given.
   */
  startGraphBuild?: () => number | null;
};

export class SetupError extends Error {
  override name = "SetupError";
}

/** The program a project is tied to when the caller names none. */
export const DEFAULT_PROGRAM_NAME = "tmb";

/** The base branch a workspace repo takes when its own git names none. */
export { FALLBACK_BASE_BRANCH };

/** The flag answers, checked. */
export type Answered = { role?: HostRole };

/** Checks the flag answers before anything is changed. Throws SettingError. */
export function validatedFlags(flags: SetupFlags): Answered {
  return { role: flags.role === undefined ? undefined : validateHostRole(flags.role) };
}

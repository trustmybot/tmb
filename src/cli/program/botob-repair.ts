// What the owner does about a shared BoToB that tmb cannot use, and what a planner's session start says of it.
import path from "node:path";
import { type BotobAtStart, shellWord } from "../../engine/index.ts";
import { botobStateRoot, lastSharedBotobOutcome, type LastSharedBotobOutcome, rememberToldProblem, type SharedBotobProblemCode, wasProblemTold } from "../updates/index.ts";
import type { DoctorEnv } from "./doctor-env.ts";
import { resolveBotobHome } from "./botob-home.ts";
import { botobFileProblem, type BotobProblemCode, botobServiceName, botobWriterLockPath } from "./botob-runtime.ts";

const PROGRAM = "`~/.local/bin/btb`";

export const botobInstallCommand = (name: string): string => `run \`${name} botob install\` in a terminal`;

/** What the owner does about each state in which tmb cannot use the shared program, `name` being this tmb's command. */
export function botobRepair(code: BotobProblemCode, name: string): string {
  const install = botobInstallCommand(name);
  const lookCloser = `${install}. If that does not help, look at what \`~/.local/bin/btb runtime --json\` says`;
  const repairs: Record<BotobProblemCode, string> = {
    platform_unsupported: "nothing can be done on this Mac",
    folders_unsafe: `make BoToB's data folder, \`~/.btb\` unless BTB_HOME names another, a real folder of yours that only you can open (mode 0700), in a folder that only you can write. Then run \`${name} doctor\` again`,
    program_missing: install,
    program_unsafe: `correct the owner and the permissions of ${PROGRAM} and of its folder, or move the file away. Then ${install}`,
    program_architecture: `move ${PROGRAM} away. Then ${install}`,
    program_outdated: install,
    program_unanswered: `${install}. If it still gives no answer, move ${PROGRAM} away and run that again`,
    program_changed: `run \`${name} doctor\` again`,
    store_unusable: lookCloser,
    server_unusable: lookCloser,
  };
  return repairs[code];
}

/** What the owner does about a writer lock that no process holds any more. */
export const writerLockRemedy = (botobHome: string): string =>
  `stop every tmb process that uses BoToB, then remove that empty folder with \`rmdir ${shellWord(botobWriterLockPath(botobHome))}\``;

/** The command that asks the owner to approve enrollment: \`update\` asks only where a comment wake waits for it. */
export const askingCommand = (name: string, wakesSomebody: boolean): string => `${name} ${wakesSomebody ? "update" : "botob install"}`;

/**
 * How the owner takes back an approval that BoToB holds and this tmb has no record of, as BoToB refuses a second one.
 * `ask` is the command that then asks anew.
 */
export function earlierApproval(kind: "enrollment" | "service", { env, stateDir }: { env: NodeJS.ProcessEnv; stateDir: string }, scope: string, ask: string): string {
  const folder = resolveBotobHome(env, stateDir);
  if ("reason" in folder) return `${folder.reason} ${folder.fix}`;
  const { botobHome } = folder;
  const variable = botobHome === path.join(env.HOME ?? "", ".btb") ? "" : `BTB_HOME=${shellWord(botobHome)} `;
  const [revoke, effect] = kind === "enrollment"
    ? [`enrollment-revoke ${shellWord(scope)}`, "That also ends the approval for any other tmb setup that uses it; names already registered stay."]
    : [`service-revoke ${botobServiceName(scope, botobHome)}`, "That also ends the approval for any other tmb setup that uses it, and cancels its wakes that are not sent yet; names already registered stay."];
  return `BoToB may hold an earlier approval, which it does not replace: run \`${variable}~/.local/bin/btb ${revoke}\` in a terminal to take it back, then \`${ask}\` in the project's folder asks anew. ${effect}`;
}

/** The failures of an install or update that say the same as a state of the program, so that one cause is told once. */
const SAME_CAUSE: Partial<Record<BotobProblemCode, readonly SharedBotobProblemCode[]>> = {
  program_unsafe: ["place_unusable"],
  program_architecture: ["answer_unreadable"],
  program_unanswered: ["answer_unreadable"],
};

export type FailedBotobUpdate = Extract<LastSharedBotobOutcome, { status: "problem" }>;

export const isSameBotobCause = (code: BotobProblemCode, failed: FailedBotobUpdate): boolean => SAME_CAUSE[code]?.includes(failed.code) === true;

/** Whether this tmb comes with the shared BoToB: only an installed tmb-dev does. */
export const comesWithBotob = ({ installed, program }: Pick<DoctorEnv, "installed" | "program">): boolean => installed !== null && program.channel === "dev";

/**
 * What a planner's session start says of BoToB on this device; null for nothing. It looks at files alone and runs no
 * btb. A failure of the last install or update that only the owner can settle is told once; one that passes by itself
 * is left to doctor. Never throws.
 */
export function botobAtStart(env: Pick<DoctorEnv, "installed" | "program" | "platform" | "stateDir">, home: string | undefined): BotobAtStart | null {
  try {
    if (!comesWithBotob(env)) return null;
    if (env.platform !== "darwin") return { state: "unavailable" };
    const stateRoot = botobStateRoot(env.stateDir);
    const last = lastSharedBotobOutcome(stateRoot);
    const failed = last?.status === "problem" && !last.passes && !wasProblemTold(stateRoot, last) ? last : null;
    const found = home === undefined || !path.isAbsolute(home) ? null : botobFileProblem(home);
    if (found === null && failed === null) return null;

    const { name } = env.program;
    const failure = failed === null || (found !== null && isSameBotobCause(found.code, failed)) ? [] : [`The last install or update of BoToB failed: ${failed.reason}`];
    const repair = found === null ? botobInstallCommand(name) : botobRepair(found.code, name);
    const problem = ["Tell the user:", ...(found === null ? [] : [found.reason]), ...failure, `${failure.length === 0 ? "To repair it" : "After that"}, ${repair}.`].join(" ");
    return { state: found === null ? "usable" : "unusable", problem, ...(failed === null ? {} : { markTold: () => rememberToldProblem(stateRoot, failed) }) };
  } catch {
    return null;
  }
}

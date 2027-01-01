// Whether BoToB can be used on this device, and whether the owner approved it for the project. A session start runs neither
// check: the first runs the shared program, to ask, and the start says by itself what it must of it.
import { realpathSync } from "node:fs";
import { type Settings, wakeFromNamesSomebody } from "../../../engine/index.ts";
import { askingCommand, botobFileProblem, botobInstallCommand, botobOnPath, botobRepair, botobWriterLockedSince, botobWriterLockPath, comesWithBotob, earlierApproval, enrollmentApproval, type FailedBotobUpdate, inspectBotobRuntime, isSameBotobCause, resolveBotobHome, type RuntimePorts, writerLockRemedy } from "../../program/index.ts";
import { botobStateRoot, type LastSharedBotobOutcome, lastSharedBotobOutcome, readUpdateMode } from "../../updates/index.ts";
import { finding } from "./program-checks.ts";
import { finding as projectFinding } from "./record-check.ts";
import { BOTOB_CHECK, BOTOB_ENROLLMENT_CHECK, type DoctorEnv, type Finding } from "./types.ts";

type Blocked = Pick<Extract<ReturnType<typeof inspectBotobRuntime>, { status: "blocked" }>, "code" | "reason">;

/** Why the shared program cannot be used now; null when it can, or when it cannot be asked. It runs the program. */
function blockedState(env: DoctorEnv, ports: RuntimePorts): Blocked | null {
  const variables = env.codeGraph?.env;
  // Without the variables of the run it would ask the program of whoever runs this process.
  if (variables === undefined) return null;
  const home = variables.HOME ?? "";
  const folder = resolveBotobHome(variables, env.stateDir);
  // The check of the BoToB folder says why that one may not be used, so the program is looked at and not run.
  if ("reason" in folder) return botobFileProblem(home);
  const report = inspectBotobRuntime({ enabled: true, home, botobHome: folder.botobHome }, { platform: env.platform, ...ports });
  return report.status === "blocked" ? report : null;
}

const failureText = (failed: FailedBotobUpdate): string => `the last install or update of BoToB, at ${failed.at}, failed: ${failed.reason}`;

function blockedFinding({ program }: DoctorEnv, { code, reason }: Blocked, last: LastSharedBotobOutcome | null): Finding {
  const repair = botobRepair(code, program.name);
  const failed = last?.status === "problem" && !isSameBotobCause(code, last) ? last : null;
  return finding(BOTOB_CHECK, {
    status: "warn",
    summary: failed === null ? `tmb cannot use BoToB: ${reason}` : `tmb cannot use BoToB: ${reason} Also, ${failureText(failed)}`,
    fix: { say: failed === null ? repair : `do what the reason of that failure says. Then ${repair}` },
  });
}

/** What the last install or update came to; nothing before the first one. */
function lastOutcomeFindings({ program, stateDir }: DoctorEnv, last: LastSharedBotobOutcome | null): Finding[] {
  switch (last?.status) {
    case "installed":
      return [finding(BOTOB_CHECK, { status: "ok", summary: `BoToB ${last.version} was installed at ${last.at}` })];
    case "updated":
      return [finding(BOTOB_CHECK, { status: "ok", summary: `BoToB was updated from ${last.from} to ${last.version} at ${last.at}` })];
    case "current":
      return [finding(BOTOB_CHECK, { status: "ok", summary: `BoToB ${last.version} was up to date at ${last.at}` })];
    case "problem": {
      const command = `\`${program.name} update\``;
      const { mode } = readUpdateMode(stateDir);
      const retry = mode === "auto" ? `TMB tries again at its next look, and ${command} tries now` : `the update mode is ${mode}, so ${command} tries again`;
      return [finding(BOTOB_CHECK, {
        status: "warn",
        summary: failureText(last),
        fix: { say: last.passes ? `this can pass by itself: ${retry}` : `this does not pass by itself: do what the reason says, then ${botobInstallCommand(program.name)}` },
      })];
    }
    default:
      return [];
  }
}

/** No send, upgrade or prompt holds the writer lock for as long. */
const LEFT_LOCK_MS = 10 * 60_000;

/** Names a writer lock that a process which crashed or lost power left, for which every send and registration on this Mac waits. */
function leftLockFindings(env: DoctorEnv): Finding[] {
  const variables = env.codeGraph?.env;
  if (variables === undefined) return [];
  const folder = resolveBotobHome(variables, env.stateDir);
  if ("reason" in folder) return [];
  const { botobHome } = folder;
  const since = botobWriterLockedSince(botobHome);
  if (since === undefined || env.now().getTime() - since.getTime() <= LEFT_LOCK_MS) return [];
  return [finding(BOTOB_CHECK, {
    status: "warn",
    summary: `BoToB's writer lock ${JSON.stringify(botobWriterLockPath(botobHome))} has been held since ${since.toISOString()}, and tmb sends and registers nothing through BoToB while it is there`,
    fix: { say: writerLockRemedy(botobHome) },
  })];
}

/** Names another `btb` that a shell finds before the shared program, or that it finds none. */
function onPathFindings({ codeGraph, path, platform }: DoctorEnv): Finding[] {
  const found = botobOnPath(codeGraph?.env?.HOME ?? "", path, platform);
  switch (found?.state) {
    case "another":
      return [finding(BOTOB_CHECK, { status: "warn", summary: found.summary, fix: { say: found.remedy } })];
    case "none":
      return [finding(BOTOB_CHECK, { status: "ok", summary: "no `btb` is on the PATH, so a shell runs it only by its path, `~/.local/bin/btb`, as tmb does" })];
    default:
      return [];
  }
}

const lastOutcome = (env: DoctorEnv) => lastSharedBotobOutcome(botobStateRoot(env.stateDir));

/** Whether the shared BoToB can be used now, told as one cause with what its last install or update came to. */
export function botobCheck(env: DoctorEnv, ports: RuntimePorts = {}): Finding[] {
  if (!comesWithBotob(env)) return [];
  if (env.platform !== "darwin") return [finding(BOTOB_CHECK, { status: "ok", summary: "messaging between planners through BoToB is not available on this system yet" })];
  const last = lastOutcome(env);
  const blocked = blockedState(env, ports);
  return [...(blocked === null ? lastOutcomeFindings(env, last) : [blockedFinding(env, blocked, last)]), ...leftLockFindings(env), ...onPathFindings(env)];
}

/** What a failed last install or update of BoToB says, for the quick checks and the count of a session start, which runs no btb. */
export function failedBotobUpdateFinding(env: DoctorEnv): Finding[] {
  const last = lastOutcome(env);
  return comesWithBotob(env) && env.platform === "darwin" && last?.status === "problem" ? lastOutcomeFindings(env, last) : [];
}

/** Names a project for which this tmb recorded no approval of enrollment; only comment wakes wait for it. */
export function botobEnrollmentCheck(env: DoctorEnv, projectDir: string, settings: Settings): Finding[] {
  const variables = env.codeGraph?.env;
  if (variables === undefined || !comesWithBotob(env) || env.platform !== "darwin") return [];
  const setup = { stateDir: env.stateDir, env: variables };
  const scope = realpathSync(projectDir);
  const approval = enrollmentApproval(setup, scope);
  const wakesSomebody = wakeFromNamesSomebody(settings);
  const command = askingCommand(env.program.name, wakesSomebody);
  const ask = `run \`${command}\` in a terminal in the project's folder`;
  const approve = () => `${ask}, which asks you to approve it. If that is not confirmed, ${earlierApproval("enrollment", setup, scope, command)}`;
  const unapproved = (why: string, say: string): Finding[] => [projectFinding(BOTOB_ENROLLMENT_CHECK, {
    status: wakesSomebody ? "warn" : "ok",
    summary: `${why}, so it registers no chat of this project in BoToB. This is only what this tmb recorded, not what BoToB holds`,
    fix: { say },
  })];
  switch (approval.state) {
    case "recorded":
      return [];
    case "missing":
      return unapproved("tmb has no record that you approved BoToB enrollment for this project", approve());
    case "unsafe_file":
      return unapproved("tmb's record of your approval of BoToB enrollment is not an empty, private file of yours", `move \`${approval.at}\` out of its folder. Then ${approve()}`);
    case "unsafe_folder":
      return unapproved("the folder of tmb's records of your BoToB approvals is not a private folder of yours", `make \`${approval.at}\` a real folder of yours that only you can open (mode 0700), then run \`${env.program.name} doctor\` again`);
    case "unchecked":
      return unapproved("tmb could not check its record of your approval of BoToB enrollment", `${ask}, which checks BoToB's folders and says where it stops`);
  }
}

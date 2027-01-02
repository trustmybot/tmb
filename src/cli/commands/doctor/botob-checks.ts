// Whether BoToB can be used on this device, and whether the owner approved it for the project. A session start runs neither
// check: the first runs the shared program, to ask, and the start says by itself what it must of it.
import { realpathSync } from "node:fs";
import { activityProbeOf } from "../../../adapters/index.ts";
import { heldAddress, isOpenMainPlanner, plannerSessionsNow, type SessionFacts, type Settings, signsOf, type Store, wakeFromNamesSomebody } from "../../../engine/index.ts";
import { connectionsOf } from "../connections.ts";
import { askingCommand, botobFileProblem, botobInstallCommand, botobOnPath, botobProgramIdentity, botobRepair, botobWriterLockedSince, botobWriterLockPath, ChatRefusal, comesWithBotob, earlierApproval, enrollmentApproval, type FailedBotobUpdate, GROUP_POSTS_CAPABILITY, hasBotobGroups, inspectBotobRuntime, isSameBotobCause, type KeptRefusal, refusalText, registrationOf, resolveBotobHome, type RuntimePorts, waitsUntil, writerLockRemedy } from "../../program/index.ts";
import { botobStateRoot, type LastSharedBotobOutcome, lastSharedBotobOutcome, readUpdateMode } from "../../updates/index.ts";
import { finding } from "./program-checks.ts";
import { finding as projectFinding } from "./record-check.ts";
import { BOTOB_CHECK, BOTOB_ENROLLMENT_CHECK, BOTOB_POSTS_CHECK, type DoctorEnv, type Finding } from "./types.ts";

type Report = ReturnType<typeof inspectBotobRuntime> | null;
type Blocked = Pick<Extract<Report, { status: "blocked" }>, "code" | "reason">;

/** What the shared program answers about itself; null when it cannot be asked. It runs the program. */
function inspectShared(env: DoctorEnv, ports: RuntimePorts): Report {
  const variables = env.codeGraph?.env;
  // Without the variables of the run it would ask the program of whoever runs this process.
  if (variables === undefined) return null;
  const folder = resolveBotobHome(variables, env.stateDir);
  if ("reason" in folder) return null;
  return inspectBotobRuntime({ enabled: true, home: variables.HOME ?? "", botobHome: folder.botobHome }, { platform: env.platform, ...ports });
}

/** Why the shared program cannot be used now, by what it answered; null when it can, or when it cannot be asked. */
function blockedState(env: DoctorEnv, report: Report): Blocked | null {
  const variables = env.codeGraph?.env;
  if (variables === undefined) return null;
  // The check of the BoToB folder says why that one may not be used, so the program is looked at and not run.
  if ("reason" in resolveBotobHome(variables, env.stateDir)) return botobFileProblem(variables.HOME ?? "");
  return report?.status === "blocked" ? report : null;
}

/** The version of a usable shared program that lacks a capability in `needed`; null when it has them all or is not known to be usable. */
const versionWithout = (report: Report, needed: readonly string[]): string | null =>
  (report?.status === "ready" || report?.status === "empty") && !needed.every((name) => report.capabilities.includes(name)) ? report.version : null;

/** Whether BoToB's data folder says that there are groups; false when it cannot be told. */
export function hasGroups({ codeGraph, stateDir }: DoctorEnv): boolean {
  const variables = codeGraph?.env;
  if (variables === undefined) return false;
  const folder = resolveBotobHome(variables, stateDir);
  return !("reason" in folder) && hasBotobGroups(folder.botobHome);
}

/** The hosts on which a chat gets the text of its waiting BoToB messages from the hook for group posts, as "Loud or Quiet"; null for none. */
export const messageHosts = (adapters: DoctorEnv["adapters"]): string | null =>
  adapters.filter(({ botobGroupPosts }) => botobGroupPosts?.givesMessages === true).map(({ name }) => name).join(" or ") || null;

/** Names a usable shared program that gives no chat its group posts, once there are groups. */
function withoutPostsFindings(env: DoctorEnv, report: Report): Finding[] {
  const old = versionWithout(report, [GROUP_POSTS_CAPABILITY]);
  if (old === null || !hasGroups(env)) return [];
  const hosts = messageHosts(env.adapters);
  return [finding(BOTOB_POSTS_CHECK, {
    status: "warn",
    summary: `BoToB ${old} lacks \`${GROUP_POSTS_CAPABILITY}\`, so no chat gets the unread posts of its BoToB groups${hosts === null ? "" : `, and no ${hosts} chat the text of its waiting BoToB messages,`} until tmb has updated BoToB`,
    fix: { say: `\`${env.program.name} update\`, which updates BoToB too` },
  })];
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
  const report = inspectShared(env, ports);
  const blocked = blockedState(env, report);
  return [...(blocked === null ? lastOutcomeFindings(env, last) : [blockedFinding(env, blocked, last)]), ...withoutPostsFindings(env, report), ...leftLockFindings(env), ...onPathFindings(env)];
}

/** What a failed last install or update of BoToB says, for the quick checks and the count of a session start, which runs no btb. */
export function failedBotobUpdateFinding(env: DoctorEnv): Finding[] {
  const last = lastOutcome(env);
  return comesWithBotob(env) && env.platform === "darwin" && last?.status === "problem" ? lastOutcomeFindings(env, last) : [];
}

/** Names a project for which this tmb recorded no approval of enrollment, which Codex chats need; only comment wakes wait for it. */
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
    summary: `${why}, so it registers no Codex chat of this project in BoToB. This is only what this tmb recorded, not what BoToB holds`,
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

/** The open main chats of the project, on any host. */
export function openMainChats({ adapters, connections }: DoctorEnv, projectDir: string, store: Store): SessionFacts[] {
  const signs = signsOf(projectDir, { activity: activityProbeOf(adapters), ...(connections === undefined ? {} : { connections: connectionsOf({ connections }, adapters) }) });
  return plannerSessionsNow(store, null, signs).open.filter((session) => isOpenMainPlanner(store, session));
}

/** The last try to register `session` that did not succeed, and until when tmb makes no other at a prompt; null without one. */
function lastRefusal({ codeGraph, stateDir, now }: DoctorEnv, session: SessionFacts, startedAt: string): { kept: KeptRefusal; until: number | null } | null {
  const kept = new ChatRefusal(botobStateRoot(stateDir), session.host, session.hostSessionId).read();
  if (kept === null) return null;
  const program = botobProgramIdentity(codeGraph?.env?.HOME ?? "");
  return { kept, until: waitsUntil(kept, { program, startedAt, now: now().getTime() }) };
}

/** Names the open main chats of a host whose chats tmb registers in BoToB by itself, while the record holds no registration of them since they last started. */
export function unregisteredChatsCheck(env: DoctorEnv, projectDir: string, store: Store, ports: RuntimePorts = {}): Finding[] {
  const { adapters, program } = env;
  const capabilityOf = new Map(adapters.flatMap(({ id, botobEnrollment }) => (botobEnrollment === undefined ? [] : [[id, botobEnrollment.capability] as const])));
  if (!comesWithBotob(env) || env.platform !== "darwin" || capabilityOf.size === 0) return [];
  const scope = realpathSync(projectDir);
  const registration = (session: SessionFacts) => registrationOf(store, session, scope, botobStateRoot(env.stateDir));
  const missing = openMainChats(env, projectDir, store).filter((session) => capabilityOf.has(session.host) && !registration(session).isConfirmed);
  if (missing.length === 0) return [];
  const needed = [...new Set(missing.map(({ host }) => capabilityOf.get(host)!))];
  const old = versionWithout(inspectShared(env, ports), needed);
  const byHand = "joins BoToB by hand, with `~/.local/bin/btb join <name>` run in the chat";
  const retried = old === null ? "registers at its next prompt" : `registers at the first prompt after tmb's next update of BoToB, which \`${program.name} update\` does now`;
  const isOwn = ({ launchFolder }: SessionFacts) => launchFolder === ".";
  // The record knows no folder of a chat that a prompt recorded first. Such a chat registers too when it was opened in the project's own.
  const isUnknown = ({ launchFolder }: SessionFacts) => launchFolder === null;
  const refusals = missing.filter((session) => isOwn(session) || isUnknown(session)).flatMap((session) => {
    const last = lastRefusal(env, session, registration(session).startedAt);
    return last === null ? [] : [{ ...last, session, address: heldAddress(store, session.id) }];
  });
  const isWaiting = ({ until }: (typeof refusals)[number]) => until !== null && old === null;
  const waiting = refusals.filter(isWaiting);
  const hasOthers = (isKind: (session: SessionFacts) => boolean) => missing.filter(isKind).length > waiting.filter(({ session }) => isKind(session)).length;
  const registering = [
    ...waiting.map(({ address, until }) =>
      `tmb tries ${address} again at its first prompt after ${new Date(until!).toISOString()}, or sooner once the chat is resumed or BoToB is updated, or it ${byHand}`),
    ...(hasOthers(isOwn) ? [`a chat opened in the project's own folder ${retried}, or ${byHand}`] : []),
    ...(hasOthers(isUnknown) ? [`a chat whose launch folder tmb does not know: if that is the project's own folder, it ${retried}, else it ${byHand}`] : []),
  ];
  const reasons = refusals.filter(({ kept }) => old === null || kept.reason !== "capability_missing")
    .map(({ address, kept }) => ` The last try for ${address}, at ${new Date(kept.at).toISOString()}, failed: ${refusalText(kept)}`).join("");
  const elsewhere = missing.some((session) => !isOwn(session) && !isUnknown(session)) ? [`one opened in another folder ${registering.length === 0 ? byHand : "only joins by hand"}`] : [];
  const cause = old === null ? "" : `, as BoToB ${old} lacks ${needed.map((name) => `\`${name}\``).join(" or ")}, which tmb's next update of BoToB brings`;
  return [projectFinding(BOTOB_ENROLLMENT_CHECK, {
    status: "ok",
    summary: `tmb has not registered ${missing.length === 1 ? "this open main chat" : "these open main chats"} in BoToB since ${missing.length === 1 ? "it" : "they"} last started: ${missing.map(({ id }) => heldAddress(store, id)).join(", ")}${cause}${reasons === "" ? "" : `.${reasons}`}`,
    details: [...registering, ...elsewhere],
  })];
}

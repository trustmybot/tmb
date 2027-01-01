// What a host's main session is told and how its run ends when it is not the planner's: one that claimed a
// worker's, a reviewer's or a created role's run with its first prompt, or one that started in a task's or a
// review's worktree and claimed none yet (trustmybot/tmb#802).
import { realpathSync } from "node:fs";
import path from "node:path";
import { agentStartLine, reviewLine, taskStartLine } from "../tools/handlers/index.ts";
import { claimedRunOf, createdSubagentRole, isReviewerHost, endHostReviewerRun, type LocalSession, NO_VERDICT, projectSkillsOf, roleSkillsText, SUBAGENT_ROLES } from "../team/index.ts";
import { type ActivityProbe, endWakeFile, goOnInHostConversation, joinHostConversation, keepHostName, mayStartBesideAnother, openWakeFile, plannerTurnOn, type ProjectConnections, signsOf, textSize, type TextUnit, wokenTurnOn } from "../session/index.ts";
import { type API_BILLING, billingOf, hostRole, openProjectStore } from "../workspace/index.ts";
import { type Billing, costUnderModel, LOCAL_PROVIDER, MAIN_AGENT, type ModelUsage, REVIEWER, type Run, type StartOptions, type Store, type ToolUse, WORKER } from "../record/index.ts";
import { answeredRunOf, decideClaimed, decideOn, type EndedAgentReader, endRunsOfEndedProcess, type HostSubagent, measureEndedRuns, startLineInRecord, startLineRole, takesDetectedBilling, type TmbEvent } from "./decide.ts";
import { type RequestReading, requestsUnderModel } from "./model-request.ts";
import { openTaskHolding, reviewHolding } from "./task-folder.ts";
import { type PlannerGuidanceOptions, takePlannerGuidance } from "./planner-guidance.ts";

/** The start of a role by tmb: the line that names its work, an id of this one start (which one session may claim), the model and effort asked for this start alone, `local` when a local server serves its model, `billing` when the user's own API key pays for it, `options` how its host's command was built, `resumes` the question whose answer it goes on with, in the conversation that asked it, and `parent` the record's id of the session it was started from. */
export type RoleStart = { readonly line: string; readonly id: string; readonly requestedModel?: string; readonly effort?: string; readonly local?: true; readonly billing?: typeof API_BILLING; readonly options?: StartOptions; readonly resumes?: string; readonly parent?: string };
/**
 * The main session an event came from: its host, the host's own id for it, the folder it works in, and the start its environment names,
 * each when known. `folderIsFallback` is true when the host named no folder and `folder` is only the hook process's own.
 */
export type MainSession = { projectDir: string; host?: string; hostSessionId?: string; folder?: string; folderIsFallback?: boolean; start?: RoleStart; localSession?: LocalSession };
/** A main agent's prompt: its text, the model and the configured agent the host names with it, and the tokens its session used before it with their requests, the provider of its model and its billing, as its transcript then says. `updateNotice` gives the line about a newer build, called only when the planner is told it, as it is said once. `activity` and `connections` tell which sessions are open, asked only when there is news to share among them. `sessionTitle` is the name the host shows for the session, when its input carries one. `budget` and `budgetUnit` bound the turn's text to the host's limit, cutting only between items. `endedAgents` reads the subagents whose ended runs have no usage yet. */
export type MainPrompt = { prompt?: string; requestedModel?: string; runner?: string; cost?: ModelUsage[] | null; provider?: string | null; billing?: Billing | null; activity?: ActivityProbe; connections?: ProjectConnections; sessionTitle?: string; plannerGuidance?: PlannerGuidanceOptions; updateNotice?: () => string | null; budget?: number; budgetUnit?: TextUnit; endedAgents?: EndedAgentReader } & RequestReading;
/** What a main session's own transcript says of it so far; `provider` is the host's own word for who serves its model, never derived from anything else (trustmybot/tmb#838), and `billing` is how the file says the session is billed. */
export type SessionReading = { cost: ModelUsage[] | null; effort?: string | null; toolCalls?: number; tools?: Record<string, ToolUse>; provider?: string | null; billing?: Billing | null } & RequestReading;

/**
 * Reads a main session's transcript, from `since` on when it is given: a session that goes on with an answer holds an earlier run's
 * turns before that. With `ofRun`, the session claimed a run, so the requests of the agents started inside it are read too; those of any other session's agents are not its own.
 */
export type SessionReader = (since?: string, ofRun?: boolean) => SessionReading;

/** Runs `use` on the project's record; `otherwise` when it has none that opens, or `use` fails, as a session's hook must not. */
function onRecord<T>(projectDir: string, otherwise: T, use: (store: Store) => T): T {
  try {
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) return otherwise;
    try {
      return use(opened.store);
    } finally {
      opened.store.close();
    }
  } catch {
    return otherwise;
  }
}

/**
 * The folder a starting session was launched in, as its row stores it: relative to the project root, with forward
 * slashes, `.` for the root. Null when the host named none, or one that is not absolute, does not resolve or lies
 * outside the project, so no path of the Human's machine enters the record. Never throws.
 */
export function launchFolderOf({ projectDir, folder, folderIsFallback }: Pick<MainSession, "projectDir" | "folder" | "folderIsFallback">): string | null {
  if (folder === undefined || folderIsFallback === true || !path.isAbsolute(folder)) return null;
  try {
    // Real paths, as macOS gives /tmp and /private/tmp for one folder.
    const relative = path.relative(realpathSync(projectDir), realpathSync(folder));
    if (relative === "") return ".";
    const segments = relative.split(path.sep);
    return segments[0] === ".." || path.isAbsolute(relative) ? null : segments.join("/");
  } catch {
    return null;
  }
}

/** The task, or the feature branch under review, in whose worktree a session started, each by its id. */
type StartedIn = { startedInTask: string } | { startedInReview: string };

/**
 * The worktree the session started in. A session the record holds answers as its start recorded,
 * since a planner's folder may later move into a worktree; one it does not hold is starting in `folder` now.
 */
function startedIn(store: Store, { projectDir, host, hostSessionId, folder }: MainSession): StartedIn | null {
  const held = host === undefined || hostSessionId === undefined ? null : store.sessions.factsOf(host, hostSessionId);
  if (held === null && folder === undefined) return null;
  const task = held === null ? openTaskHolding(store, folder!)?.id : store.sessionStartedInTask(held.id);
  if (task != null) return { startedInTask: task };
  const feature = held === null ? reviewHolding(store, projectDir, folder!)?.id : store.sessionStartedInReview(held.id);
  return feature == null ? null : { startedInReview: feature };
}

const runOf = (store: Store, { host, hostSessionId }: MainSession): Run | null => (host === undefined || hostSessionId === undefined ? null : claimedRunOf(store, host, hostSessionId));

/**
 * The start tmb made this session for; null when its environment names none, one for work this record does not
 * hold, or one another session claimed, as a host started inside a worker's own session inherits its variables.
 */
function ownStart(store: Store, session: MainSession): RoleStart | null {
  const { start } = session;
  if (start === undefined) return null;
  const claimed = store.runOfStart(start.id);
  const held = runOf(store, session);
  const free = start.resumes === undefined ? held === null : held !== null && held.id === answeredRunOf(store, start.resumes, start.id);
  const own = claimed === null ? free && startLineInRecord(store, start.line) : claimed.id === held?.id;
  return own ? start : null;
}

/** The start of a session that was to go on with an answer while it has claimed no run for it; undefined for any other session. */
function unclaimedContinuation(store: Store, { start }: MainSession): RoleStart | undefined {
  return start?.resumes !== undefined && store.runOfStart(start.id) === null ? start : undefined;
}

/** Whether tmb started this session's host for a role, so its start is not a planner's. Reads only; never throws. */
export function startsRole(session: MainSession): boolean {
  return onRecord(session.projectDir, false, (store) => ownStart(store, session) !== null);
}

/** The role of a claimed run, with the skills a created one starts with; undefined for a created role deleted since. */
function roleOfRun(store: Store, projectDir: string, host: string, run: Run): { prompt: string; skills?: readonly string[] } | undefined {
  const created = store.listRoles().find((each) => each.name === run.role);
  if (created !== undefined) return { ...createdSubagentRole(created, { projectDir, host }), skills: projectSkillsOf(store, created.name) };
  return SUBAGENT_ROLES.find((each) => each.name === run.role);
}

/** The start line of a claimed run: its task's or its feature branch's for the worker and the reviewer, its own name's for any other role. */
function startLineOfRun(store: Store, run: Run): string {
  if (run.role !== WORKER && run.role !== REVIEWER) return agentStartLine(run.role);
  return run.taskId !== null ? taskStartLine(run.taskId) : reviewLine(store.getFeature(run.featureId!)!.name);
}

/** What a session of `host` that claimed a run is told: its start line, then its role's skills and prompt. */
function claimedText(store: Store, projectDir: string, host: string, run: Run): string {
  const role = roleOfRun(store, projectDir, host, run);
  const line = startLineOfRun(store, run);
  const load = role === undefined ? "" : roleSkillsText(projectDir, host, role);
  return `${line}\n\ntmb recorded this session as the ${run.role} of the line above, and not as the planner.${load}\n\n${role?.prompt ?? ""}`;
}

/** What a session tmb started is told when no run was opened for its start line. */
function unclaimedText({ line }: RoleStart, why?: string): string {
  return `tmb started this session with the line \`${line}\` and recorded no run for it, so this session is neither that agent nor the planner. Change nothing, and answer that the start failed${why === undefined ? "" : `: ${why}`}.`;
}

function worktreeText(store: Store, started: StartedIn): string {
  if ("startedInReview" in started) {
    const { name } = store.getFeature(started.startedInReview)!;
    return `This folder is the review worktree of tmb's feature branch ${name}, so this session is not the planner's. To start as the branch's reviewer, open the session's first prompt with the line \`${reviewLine(name)}\`.`;
  }
  const taskId = started.startedInTask;
  return `This folder is the worktree of tmb's task ${taskId}, so this session is not the planner's. To start as the task's worker, open the session's first prompt with the line \`${taskStartLine(taskId)}\`.`;
}

/** The text of a session that is not the planner's, or null for any other session; `why` is why its start line opened no run. */
function ownText(store: Store, session: MainSession, why?: string): string | null {
  const continuation = unclaimedContinuation(store, session);
  if (continuation !== undefined) return unclaimedText(continuation, why);
  const run = runOf(store, session);
  if (run !== null) return claimedText(store, session.projectDir, session.host!, run);
  const start = ownStart(store, session);
  if (start !== null) return unclaimedText(start, why);
  const started = startedIn(store, session);
  return started === null ? null : worktreeText(store, started);
}

/** The session a start was made from; null when it names none, or one this record does not hold. */
function parentOf(store: Store, start: RoleStart | null): string | null {
  return start?.parent === undefined ? null : (store.sessions.getFacts(start.parent)?.id ?? null);
}

/** What tmb's own start says of its session and of the run that session claims; the question it goes on from only until that claim. */
function startFacts(store: Store, start: RoleStart): Pick<TmbEvent, "startId" | "startedFrom" | "billing" | "startOptions" | "resumes"> {
  const { id, billing, options, resumes } = start;
  const parent = parentOf(store, start);
  return {
    startId: id,
    ...(parent === null ? {} : { startedFrom: parent }),
    ...(billing === undefined ? {} : { billing }),
    ...(options === undefined ? {} : { startOptions: options }),
    ...(resumes === undefined || store.runOfStart(id) !== null ? {} : { resumes }),
  };
}

/** What a session that goes on with an answer is told: its conversation holds its role already, and its prompt the answer. */
function continuedText(store: Store, session: MainSession): string {
  const run = runOf(store, session)!;
  return `${startLineOfRun(store, run)}\n\ntmb goes on with this session as the ${run.role} of the line above: the prompt is the answer to the question it asked.`;
}

/** Judges the line tmb started the session with, else its prompt; `claimed` when it made the session a worker's, a reviewer's or a created role's. */
function judged(store: Store, session: MainSession, { prompt, requestedModel, runner, cost }: MainPrompt): { claimed: boolean; reason?: string } {
  const { projectDir, host, hostSessionId, folder } = session;
  const start = ownStart(store, session);
  const action = start?.line ?? prompt;
  if (host === undefined || hostSessionId === undefined || action === undefined) return { claimed: false };
  // A start that names a model or an effort for itself alone carries them in the environment, winning over the prompt, setting and role header.
  const named = start?.requestedModel !== undefined || start?.effort !== undefined;
  const asked = named ? { requestedModel: start.requestedModel ?? requestedModel, effort: start.effort ?? null } : { requestedModel };
  const answer = decideOn(store, { type: "main-agent-prompt", projectDir, host, hostSessionId, role: MAIN_AGENT, action, folder, ...asked, runner, cost, ...(start === null ? {} : startFacts(store, start)) });
  return { claimed: answer.decision === "allow" && answer.claimed === true, reason: answer.reason };
}

/** The role a session's row opens with: the one tmb started its host for, else the host's. */
function openingRole(store: Store, session: MainSession & { host: string }): string {
  const start = ownStart(store, session);
  return (start === null ? null : startLineRole(store, start.line)) ?? hostRole(store, session.host);
}

/**
 * Opens the row of the session that starts, before its first prompt is judged, which would open it with no
 * launch folder; a failure leaves it to the session's first event.
 */
function openOwnSession(store: Store, session: MainSession): void {
  const { host, hostSessionId } = session;
  try {
    if (host === undefined || hostSessionId === undefined) return;
    const start = ownStart(store, session);
    // Only a planner's start goes on in its host's conversation after this, which opens the session the host names as current.
    const starting = ownText(store, session) !== null || mayStartBesideAnother(host, hostSessionId);
    store.openSession({ host, hostSessionId, role: openingRole(store, { ...session, host }), parentId: parentOf(store, start), launchFolder: launchFolderOf(session), billing: start?.billing ?? billingOf(store, host), starting, ...startedIn(store, session) });
    if (session.localSession !== undefined || start?.local === true) saveProvider(store, session, LOCAL_PROVIDER);
  } catch {
    // The claim below opens the row itself.
  }
}

/**
 * The start of a session that is not the planner's: its one text, in place of the role and the state, with
 * its row opened; null for any other session, which starts as its host's role says. A host with no prompt
 * event gives the first prompt here, which may claim the run.
 */
export function ownSessionStart(session: MainSession, prompt: MainPrompt): string | null {
  return onRecord(session.projectDir, null, (store) => {
    openOwnSession(store, session);
    const { claimed, reason } = judged(store, session, prompt);
    return claimed && session.start?.resumes !== undefined ? continuedText(store, session) : ownText(store, session, reason);
  });
}

/** The role's own text at a session start, for a host that takes it apart from the state, whose text tells the rest: null when the session starts as its host's role says. */
export function ownSessionRole(session: MainSession): string | null {
  return onRecord(session.projectDir, null, (store) => (ownText(store, session) === null ? null : ""));
}

/** The file whose change wakes the session, with its folder made; null for any session but a planner's own that is open. Never throws. */
export function sessionWakeFile(session: MainSession): string | null {
  return onRecord(session.projectDir, null, (store) => {
    const held = session.host === undefined || session.hostSessionId === undefined ? null : store.sessions.factsOf(session.host, session.hostSessionId);
    if (held === null || held.endedAt !== null || !store.sessions.isPlannerSession(held.id) || ownText(store, session) !== null) return null;
    return openWakeFile(store, session.projectDir, held);
  });
}

/** What a woken planner's session was not told of, marked told with the read: its messages, and what changed outside its chat only when a comment that may wake it is among that, as no other news wakes a session. Empty with none, and for an ended session, whose resume tells them. Never throws. */
export function sessionWake({ projectDir, host, hostSessionId }: MainSession, budget?: number, unit?: TextUnit): string {
  return onRecord(projectDir, "", (store) => {
    const held = host === undefined || hostSessionId === undefined ? null : store.sessions.factsOf(host, hostSessionId);
    return held === null || held.endedAt !== null || !store.sessions.isPlannerSession(held.id) ? "" : wokenTurnOn(store, held.id, budget, unit);
  });
}

/** The tokens of a main session so far and the requests they are the sum of. */
type SessionUsage = { cost?: ModelUsage[] | null } & RequestReading;

/**
 * What of a session's reading the record keeps on its row, under a local session's model: nothing while the session has no tmb work, and
 * nothing when it claimed a run, which has it. A reading covers the whole transcript, so the first one after the work starts brings all
 * that came before it.
 */
function keptUsage(store: Store, session: MainSession, { cost, requests }: SessionUsage): { cost: ModelUsage[]; requests?: RequestReading["requests"] } | null {
  const own = rowIdOf(store, session);
  if (cost == null || own === null || runOf(store, session) !== null || !store.sessionWork.hasTmbWork(own)) return null;
  const { localSession } = session;
  if (localSession === undefined) return { cost, requests };
  return { cost: costUnderModel(cost, localSession.model), requests: requests === undefined ? undefined : requestsUnderModel(requests, localSession.model) };
}

/** Saves what of the session's tokens the record keeps (keptUsage). Never throws: a later turn or session end can reconcile the next reading. */
function saveTurnUsage(store: Store, session: MainSession, usage: SessionUsage): void {
  const { host, hostSessionId } = session;
  if (host === undefined || hostSessionId === undefined) return;
  try {
    const kept = keptUsage(store, session, usage);
    if (kept !== null) store.sessions.recordUsage(host, hostSessionId, kept.cost, false, kept);
  } catch {
    // Usage accounting must never interrupt a host's hook.
  }
}

/** Fills the usage of the ended runs the session's planner started and no stop measured (measureEndedRuns). Never throws. */
function saveEndedRunsUsage(store: Store, session: MainSession, endedAgents: EndedAgentReader | undefined): void {
  const own = rowIdOf(store, session);
  if (endedAgents === undefined || own === null) return;
  try {
    measureEndedRuns(store, session.host!, own, endedAgents);
  } catch {
    // As usage accounting, it must never interrupt a host's hook.
  }
}

/** Saves the provider the session's transcript names, whether or not it claimed a run. Never throws. */
function saveProvider(store: Store, { host, hostSessionId }: MainSession, provider: string | null | undefined): void {
  if (host === undefined || hostSessionId === undefined) return;
  try {
    store.setSessionProvider(host, hostSessionId, provider);
  } catch {
    // As usage accounting, it must never interrupt a host's hook.
  }
}

/** Saves how the session's transcript says it is billed, unless tmb's own start of its host says it, or a local model serves it. Never throws. */
function saveBilling(store: Store, session: MainSession, billing: Billing | null | undefined): void {
  const { host, hostSessionId, localSession } = session;
  if (host === undefined || hostSessionId === undefined || localSession !== undefined || billing == null) return;
  try {
    const start = ownStart(store, session);
    if (start?.billing === undefined && start?.local !== true && takesDetectedBilling(store, rowIdOf(store, session))) store.setSessionBilling(host, hostSessionId, billing);
  } catch {
    // As usage accounting, it must never interrupt a host's hook.
  }
}

/** Uses `local` as the provider when running in a local planner session, whatever the host's transcript said. */
function localProviderOf(provider: string | null | undefined, localSession?: LocalSession): string | null | undefined {
  return localSession === undefined ? provider : LOCAL_PROVIDER;
}

/**
 * Saves a main session's tokens so far. With `idle`, the host says the main agent's turn ended with nothing
 * left running, the only end a host with no session end event gives: the session's row ends now, again
 * when it had ended, so its end is its last turn's. `sessionInUse` clears that end. Never throws.
 */
export function recordTurnUsage(session: MainSession, usage: SessionUsage, idle = false): void {
  const { projectDir, host, hostSessionId } = session;
  onRecord(projectDir, undefined, (store) => {
    if (session.localSession !== undefined || ownStart(store, session)?.local === true) saveProvider(store, session, LOCAL_PROVIDER);
    if (!idle) return saveTurnUsage(store, session, usage);
    if (host === undefined || hostSessionId === undefined) return;
    const kept = keptUsage(store, session, usage);
    store.endSessionTurn(host, hostSessionId, kept?.cost, kept ?? undefined);
  });
}

/** A sign that a session a turn's end had ended is in use again: its row is active again. Writes nothing for an active session, and opens none. Never throws. */
export function sessionInUse(session: MainSession): void {
  const { projectDir, host, hostSessionId } = session;
  if (host === undefined || hostSessionId === undefined) return;
  onRecord(projectDir, undefined, (store) => {
    const held = store.sessions.factsOf(host, hostSessionId);
    if (held !== null && held.endedAt !== null) store.openSession({ host, hostSessionId, role: held.role });
  });
}

/** The record's id of the session; null when it holds none. */
const rowIdOf = (store: Store, { host, hostSessionId }: MainSession): string | null => (host === undefined || hostSessionId === undefined ? null : (store.sessions.factsOf(host, hostSessionId)?.id ?? null));

/**
 * Before the main agent's turn: the role's prompt when this prompt claimed a run, else what the planner is
 * told, which no session that claimed a run or started in a task's or a review's worktree gets. The record is opened once.
 */
export function mainAgentTurn(session: MainSession, prompt: MainPrompt): string {
  return onRecord(session.projectDir, "", (store) => {
    const { claimed } = judged(store, session, prompt);
    saveProvider(store, session, localProviderOf(prompt.provider, session.localSession));
    saveBilling(store, session, prompt.billing);
    if (claimed) return session.start?.resumes !== undefined ? continuedText(store, session) : (ownText(store, session) ?? "");
    saveTurnUsage(store, session, prompt);
    if (ownText(store, session) !== null) return "";
    // A session a person started as one of tmb's agents, with no line that names its work, is no planner's either.
    const asSubagent = [...SUBAGENT_ROLES, ...store.listRoles()].some((role) => role.name === prompt.runner);
    const own = asSubagent ? null : rowIdOf(store, session);
    if (own !== null) {
      goOnInHostConversation(store, own);
      keepHostName(store, store.sessions.getFacts(own), prompt.sessionTitle ?? "");
      saveEndedRunsUsage(store, session, prompt.endedAgents);
    }
    const unit = prompt.budgetUnit ?? "characters";
    const notice = (asSubagent ? null : prompt.updateNotice?.()) ?? "";
    const after = (text: string, budget: number | undefined): number | undefined => (budget === undefined || text === "" ? budget : Math.max(0, budget - textSize(text, unit) - 2));
    const remaining = after(notice, prompt.budget);
    const turn = remaining !== undefined && remaining <= 0 ? "" : plannerTurnOn(store, { host: session.host, session: own, signs: signsOf(session.projectDir, prompt) }, remaining, unit);
    const guidance = own === null || session.host === undefined || prompt.plannerGuidance === undefined
      ? ""
      : takePlannerGuidance(store, own, session.host, prompt.plannerGuidance, after(turn, remaining), unit);
    return [guidance, notice, turn].filter((text) => text !== "").join("\n\n");
  });
}

/** The part of the session's transcript that is of the run it claimed: from `since` on when it is given, else all of it; null when it claimed none. */
function claimedPart(session: MainSession): { since?: string } | null {
  return onRecord(session.projectDir, null, (store) => {
    const run = runOf(store, session);
    if (run === null) return null;
    const since = store.runs.continuedAt(run);
    return since === null ? {} : { since };
  });
}

/** Ends the run the session claimed, with what its transcript holds. The transcript of a session that claimed none is not read; `endedAgents` then gives the runs it started the usage no stop told. */
export function mainAgentStop(session: MainSession, read: SessionReader, endedAgents?: EndedAgentReader): void {
  const { projectDir, host, hostSessionId } = session;
  if (host === undefined || hostSessionId === undefined) return;
  const claimed = claimedPart(session);
  if (claimed === null) {
    if (endedAgents !== undefined) onRecord(projectDir, undefined, (store) => saveEndedRunsUsage(store, session, endedAgents));
    return;
  }
  const { cost, requests, missingRequests, effort, toolCalls, tools, provider, billing } = read(claimed.since, true);
  decideClaimed({
    type: "after-agent-stop",
    projectDir,
    host,
    hostSessionId,
    role: MAIN_AGENT,
    action: MAIN_AGENT,
    cost,
    ...(requests === undefined ? {} : { requests }),
    ...(missingRequests === undefined ? {} : { missingRequests }),
    ...(cost === null ? {} : { usageSource: "transcript" as const }),
    ...(effort == null ? {} : { effort }),
    ...(toolCalls === undefined ? {} : { toolCalls }),
    ...(tools === undefined ? {} : { tools }),
    ...(provider == null ? {} : { provider }),
    ...(billing == null ? {} : { detectedBilling: billing }),
  });
  onRecord(projectDir, undefined, (store) => {
    saveProvider(store, session, provider);
    saveBilling(store, session, billing);
  });
}

/**
 * A session's end: its `sessions` row ends, with its own tokens when it has tmb work, unless it claimed a run, which then ends
 * with them. The end is recorded before `read` reads them, as a host may stop its hook during a long
 * read. A reviewer host's session that ends before its verdict ends its run with none, under that
 * session; one that claimed a run has no such run, and one that started in a task's or a review's worktree only the
 * one its own feature_brief opened. `cleared` says that a clear ended it. `subagents` is given when the session's process
 * ended with it, and the open runs of that process's subagents then end too, before `read`. `endedAgents` is as for `mainAgentStop`. Never throws, unless `read` does.
 */
export function mainSessionEnd(session: MainSession & { host: string }, read: SessionReader, cleared = false, subagents?: (hostSessionIds: readonly string[]) => HostSubagent[], endedAgents?: EndedAgentReader): void {
  const { projectDir, host, hostSessionId } = session;
  onRecord(projectDir, undefined, (store) => {
    // The session stays without an end when this fails, which a later start or resume of it clears.
    if (hostSessionId !== undefined) store.endSession(host, hostSessionId, null, cleared);
  });
  if (hostSessionId !== undefined) endWakeFile(projectDir, hostSessionId);
  onRecord(projectDir, undefined, (store) => {
    // An edit starts the next session before this one ends, and only now may the host list it.
    const own = rowIdOf(store, session);
    if (own !== null) joinHostConversation(store, own);
  });
  onRecord(projectDir, undefined, (store) => {
    if (runOf(store, session) !== null || !isReviewerHost(store, host)) return;
    const held = hostSessionId === undefined ? null : store.sessions.factsOf(host, hostSessionId);
    const own = held === null || startedIn(store, session) === null ? undefined : store.unboundOpenRun(REVIEWER, host, held.id);
    // When this fails, the run stays open, and an open run is a finding.
    if (own !== null) endHostReviewerRun(store, host, NO_VERDICT, own?.id, held?.id);
  });
  if (subagents !== undefined && hostSessionId !== undefined) onRecord(projectDir, undefined, (store) => endRunsOfEndedProcess(store, { projectDir, host, hostSessionId }, subagents));
  const claimed = claimedPart(session);
  const reading = read(claimed?.since, claimed !== null);
  mainAgentStop(session, () => reading, endedAgents);
  onRecord(projectDir, undefined, (store) => {
    saveProvider(store, session, localProviderOf(reading.provider, session.localSession));
    saveBilling(store, session, reading.billing);
    const kept = keptUsage(store, session, reading);
    if (hostSessionId !== undefined && kept !== null) store.sessions.recordUsage(host, hostSessionId, kept.cost, "after", kept);
  });
}

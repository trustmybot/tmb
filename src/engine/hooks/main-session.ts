// What a host's main session is told and how its run ends when it is not the planner's: one that claimed a
// worker's or a reviewer's run with its first prompt, or one that started in a task's worktree and claimed
// none yet (trustmybot/tmb#802).
import { reviewLine, taskStartLine } from "../tools/handlers/index.ts";
import { claimedRunOf, isReviewerHost, endHostReviewerRun, NO_VERDICT, SUBAGENT_ROLES } from "../team/index.ts";
import { plannerTurnContext } from "../session/index.ts";
import { hostRole, openProjectStore } from "../workspace/index.ts";
import { MAIN_AGENT, type ModelUsage, type Run, type Store, type ToolUse } from "../record/index.ts";
import { decide, decideClaimed } from "./decide.ts";
import { openTaskHolding } from "./task-folder.ts";

/** The main session an event came from: its host, the host's own id for it, and the folder it works in, each when known. */
export type MainSession = { projectDir: string; host?: string; hostSessionId?: string; folder?: string };
/** A main agent's prompt: its text, the model and the configured agent the host names with it, and the tokens its session used before it. */
export type MainPrompt = { prompt?: string; requestedModel?: string; runner?: string; cost?: ModelUsage[] | null };
/** What a main session's own transcript says of it so far. */
export type SessionReading = { cost: ModelUsage[] | null; effort?: string | null; toolCalls?: number; tools?: Record<string, ToolUse> };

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
 * The task in whose worktree the session started. A session the record holds answers as its start recorded,
 * since a planner's folder may later move into a worktree; one it does not hold is starting in `folder` now.
 */
function startedInTask(store: Store, { host, hostSessionId, folder }: MainSession): string | null {
  const held = host === undefined || hostSessionId === undefined ? null : store.sessionOf(host, hostSessionId);
  if (held !== null) return store.sessionStartedInTask(held.id);
  return folder === undefined ? null : (openTaskHolding(store, folder)?.id ?? null);
}

const runOf = (store: Store, { host, hostSessionId }: MainSession): Run | null => (host === undefined || hostSessionId === undefined ? null : claimedRunOf(store, host, hostSessionId));

/** What a session that claimed a run is told: its start line, then its role's prompt. */
function claimedText(store: Store, run: Run): string {
  const role = SUBAGENT_ROLES.find((each) => each.name === run.role);
  const line = run.taskId !== null ? taskStartLine(run.taskId) : reviewLine(store.getFeature(run.featureId!)!.name);
  // A subagent's host loads its role's skills; nothing loads them for a main session.
  const skills = role?.skills ?? [];
  const load = skills.length === 0 ? "" : ` Load ${skills.length === 1 ? "the skill" : "the skills"} ${skills.join(", ")} before you start.`;
  return `${line}\n\ntmb recorded this session as the ${run.role} of the line above, and not as the planner.${load}\n\n${role?.prompt ?? ""}`;
}

function worktreeText(taskId: string): string {
  return `This folder is the worktree of tmb's task ${taskId}, so this session is not the planner's. To start as the task's worker, open the session's first prompt with the line \`${taskStartLine(taskId)}\`.`;
}

/** The text of a session that is not the planner's, or null for any other session. */
function ownText(store: Store, session: MainSession): string | null {
  const run = runOf(store, session);
  if (run !== null) return claimedText(store, run);
  const task = startedInTask(store, session);
  return task === null ? null : worktreeText(task);
}

/** Judges the prompt; true when it made its session a worker's or a reviewer's. */
function claims({ projectDir, host, hostSessionId, folder }: MainSession, { prompt, requestedModel, runner, cost }: MainPrompt): boolean {
  if (host === undefined || hostSessionId === undefined || prompt === undefined) return false;
  const answer = decide({ type: "main-agent-prompt", projectDir, host, hostSessionId, role: MAIN_AGENT, action: prompt, folder, requestedModel, runner, cost });
  return answer.decision === "allow" && answer.claimed === true;
}

/**
 * The start of a session that is not the planner's: its one text, in place of the role and the state, with
 * its row opened; null for any other session, which starts as its host's role says. A host with no prompt
 * event gives the first prompt here, which may claim the run.
 */
export function ownSessionStart(session: MainSession, prompt: MainPrompt): string | null {
  const { projectDir, host, hostSessionId } = session;
  onRecord(projectDir, undefined, (store) => {
    const task = startedInTask(store, session);
    if (host === undefined || hostSessionId === undefined || (task === null && runOf(store, session) === null)) return;
    store.openSession({ host, hostSessionId, role: hostRole(store, host), ...(task === null ? {} : { startedInTask: task }) });
  });
  claims(session, prompt);
  return onRecord(projectDir, null, (store) => ownText(store, session));
}

/** The role's own text at a session start, for a host that takes it apart from the state, whose text tells the rest: null when the session starts as its host's role says. */
export function ownSessionRole(session: MainSession): string | null {
  return onRecord(session.projectDir, null, (store) => (ownText(store, session) === null ? null : ""));
}

/** Usage accounting must never interrupt a host's hook. A session that claimed a run has its tokens on the run, never on its row too. */
export function recordTurnUsage(session: MainSession, cost: ModelUsage[] | null | undefined): void {
  const { projectDir, host, hostSessionId } = session;
  if (host === undefined || hostSessionId === undefined || cost == null) return;
  // A later turn or session end can reconcile the next reading.
  onRecord(projectDir, undefined, (store) => {
    if (runOf(store, session) === null) store.sessions.recordUsage(host, hostSessionId, cost);
  });
}

/**
 * Before the main agent's turn: the role's prompt when this prompt claimed a run, else what the planner is
 * told, which no session that claimed a run or started in a task's worktree gets.
 */
export function mainAgentTurn(session: MainSession, prompt: MainPrompt): string {
  if (claims(session, prompt)) return onRecord(session.projectDir, "", (store) => ownText(store, session) ?? "");
  recordTurnUsage(session, prompt.cost);
  if (onRecord(session.projectDir, false, (store) => ownText(store, session) !== null)) return "";
  return plannerTurnContext(session.projectDir, session.host);
}

/** Ends the run the session claimed, with what its transcript holds; nothing for a session that claimed none, whose transcript is then not read. */
export function mainAgentStop(session: MainSession, read: () => SessionReading): void {
  const { projectDir, host, hostSessionId } = session;
  if (host === undefined || hostSessionId === undefined || !onRecord(projectDir, false, (store) => runOf(store, session) !== null)) return;
  const { cost, effort, toolCalls, tools } = read();
  decideClaimed({
    type: "after-agent-stop",
    projectDir,
    host,
    hostSessionId,
    role: MAIN_AGENT,
    action: MAIN_AGENT,
    cost,
    ...(cost === null ? {} : { usageSource: "transcript" as const }),
    ...(effort == null ? {} : { effort }),
    ...(toolCalls === undefined ? {} : { toolCalls }),
    ...(tools === undefined ? {} : { tools }),
  });
}

/**
 * A session's end: its `sessions` row ends, with its own tokens unless it claimed a run, which then ends
 * with them. A reviewer host's session that ends before its verdict ends its run with none, under that
 * session; one that claimed a run or started in a task's worktree has no such run. Never throws.
 */
export function mainSessionEnd(session: MainSession & { host: string }, reading: SessionReading): void {
  const { projectDir, host, hostSessionId } = session;
  mainAgentStop(session, () => reading);
  onRecord(projectDir, undefined, (store) => {
    const held = hostSessionId === undefined ? null : store.sessionOf(host, hostSessionId);
    const claimed = runOf(store, session) !== null;
    try {
      if (!claimed && isReviewerHost(store, host) && startedInTask(store, session) === null) endHostReviewerRun(store, host, NO_VERDICT, undefined, held?.id);
    } catch {
      // A session's end must never fail the host; the run stays open, and an open run is a finding.
    }
    // The session stays without an end when this fails, which a later start or resume of it clears.
    if (hostSessionId !== undefined) store.endSession(host, hostSessionId, claimed ? null : reading.cost);
  });
}

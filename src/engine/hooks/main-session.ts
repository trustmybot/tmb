// What a host's main session is told and how its run ends when it is not the planner's: one that claimed a
// worker's, a reviewer's or a created role's run with its first prompt, or one that started in a task's or a
// review's worktree and claimed none yet (trustmybot/tmb#802).
import { agentStartLine, reviewLine, taskStartLine } from "../tools/handlers/index.ts";
import { claimedRunOf, createdSubagentRole, isReviewerHost, endHostReviewerRun, NO_VERDICT, projectSkillsOf, SUBAGENT_ROLES } from "../team/index.ts";
import { plannerTurnContext } from "../session/index.ts";
import { hostRole, openProjectStore } from "../workspace/index.ts";
import { MAIN_AGENT, type ModelUsage, REVIEWER, type Run, type Store, type ToolUse } from "../record/index.ts";
import { decide, decideClaimed } from "./decide.ts";
import { openTaskHolding, reviewHolding } from "./task-folder.ts";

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

/** The task, or the feature branch under review, in whose worktree a session started, each by its id. */
type StartedIn = { startedInTask: string } | { startedInReview: string };

/**
 * The worktree the session started in. A session the record holds answers as its start recorded,
 * since a planner's folder may later move into a worktree; one it does not hold is starting in `folder` now.
 */
function startedIn(store: Store, { projectDir, host, hostSessionId, folder }: MainSession): StartedIn | null {
  const held = host === undefined || hostSessionId === undefined ? null : store.sessionOf(host, hostSessionId);
  if (held === null && folder === undefined) return null;
  const task = held === null ? openTaskHolding(store, folder!)?.id : store.sessionStartedInTask(held.id);
  if (task != null) return { startedInTask: task };
  const feature = held === null ? reviewHolding(store, projectDir, folder!)?.id : store.sessionStartedInReview(held.id);
  return feature == null ? null : { startedInReview: feature };
}

const runOf = (store: Store, { host, hostSessionId }: MainSession): Run | null => (host === undefined || hostSessionId === undefined ? null : claimedRunOf(store, host, hostSessionId));

/** The role of a claimed run, with the skills a created one starts with; undefined for a created role deleted since. */
function roleOfRun(store: Store, run: Run): { prompt: string; skills?: readonly string[] } | undefined {
  const created = store.listRoles().find((each) => each.name === run.role);
  if (created !== undefined) return { ...createdSubagentRole(created), skills: projectSkillsOf(store, created.name) };
  return SUBAGENT_ROLES.find((each) => each.name === run.role);
}

/** The start line of a claimed run: its task's or its feature branch's for a shipped role, its own name's for a created one. */
function startLineOfRun(store: Store, run: Run): string {
  if (!SUBAGENT_ROLES.some((each) => each.name === run.role)) return agentStartLine(run.role);
  return run.taskId !== null ? taskStartLine(run.taskId) : reviewLine(store.getFeature(run.featureId!)!.name);
}

/** What a session that claimed a run is told: its start line, then its role's prompt. */
function claimedText(store: Store, run: Run): string {
  const role = roleOfRun(store, run);
  const line = startLineOfRun(store, run);
  // A subagent's host loads its role's skills; nothing loads them for a main session.
  const skills = role?.skills ?? [];
  const load = skills.length === 0 ? "" : ` Load ${skills.length === 1 ? "the skill" : "the skills"} ${skills.join(", ")} before you start.`;
  return `${line}\n\ntmb recorded this session as the ${run.role} of the line above, and not as the planner.${load}\n\n${role?.prompt ?? ""}`;
}

function worktreeText(store: Store, started: StartedIn): string {
  if ("startedInReview" in started) {
    const { name } = store.getFeature(started.startedInReview)!;
    return `This folder is the review worktree of tmb's feature branch ${name}, so this session is not the planner's. To start as the branch's reviewer, open the session's first prompt with the line \`${reviewLine(name)}\`.`;
  }
  const taskId = started.startedInTask;
  return `This folder is the worktree of tmb's task ${taskId}, so this session is not the planner's. To start as the task's worker, open the session's first prompt with the line \`${taskStartLine(taskId)}\`.`;
}

/** The text of a session that is not the planner's, or null for any other session. */
function ownText(store: Store, session: MainSession): string | null {
  const run = runOf(store, session);
  if (run !== null) return claimedText(store, run);
  const started = startedIn(store, session);
  return started === null ? null : worktreeText(store, started);
}

/** Judges the prompt; true when it made its session a worker's, a reviewer's or a created role's. */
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
    const started = startedIn(store, session);
    if (host === undefined || hostSessionId === undefined || (started === null && runOf(store, session) === null)) return;
    store.openSession({ host, hostSessionId, role: hostRole(store, host), ...started });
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
 * told, which no session that claimed a run or started in a task's or a review's worktree gets.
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
 * session; one that claimed a run has no such run, and one that started in a task's or a review's worktree only the
 * one its own feature_brief opened. Never throws.
 */
export function mainSessionEnd(session: MainSession & { host: string }, reading: SessionReading): void {
  const { projectDir, host, hostSessionId } = session;
  mainAgentStop(session, () => reading);
  onRecord(projectDir, undefined, (store) => {
    const held = hostSessionId === undefined ? null : store.sessionOf(host, hostSessionId);
    const claimed = runOf(store, session) !== null;
    try {
      if (!claimed && isReviewerHost(store, host)) {
        const own = held === null || startedIn(store, session) === null ? undefined : store.unboundOpenRun(REVIEWER, host, held.id);
        if (own !== null) endHostReviewerRun(store, host, NO_VERDICT, own?.id, held?.id);
      }
    } catch {
      // A session's end must never fail the host; the run stays open, and an open run is a finding.
    }
    // The session stays without an end when this fails, which a later start or resume of it clears.
    if (hostSessionId !== undefined) store.endSession(host, hostSessionId, claimed ? null : reading.cost);
  });
}

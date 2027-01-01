// The open runs that may have stalled: past the usual duration of their role, each judged by when its
// subagent last did something. It reads only and ends no run: the planner decides. The run list, tmb
// doctor and the planner's session start all read this one judgment.
import type { Run, SessionFacts, Store, UsualDuration } from "../record/index.ts";

/** How long a subagent does nothing before its run is judged quiet; a session active within it is still in use. */
export const QUIET_AFTER_MS = 30 * 60_000;
/** The most stalled runs a session start lists one by one; run_list and tmb doctor list them all. */
export const STALLED_RUNS_MAX = 5;

/**
 * What a run past its threshold looks like. `slow`: its subagent was active lately, so it is alive and
 * past its usual time. `quiet`: nothing for QUIET_AFTER_MS, or its host session ended and no other of its conversation is open. `unknown`: its
 * host cannot tell. A judgment, never a fact: a long build is quiet too.
 */
export const STALL_JUDGMENTS = ["slow", "quiet", "unknown"] as const;
export type StallJudgment = (typeof STALL_JUDGMENTS)[number];

/** Whose activity is asked for: a subagent of a host session, or the whole session when `hostAgentId` is null. */
export type ActivityTarget = { projectDir: string; hostSessionId: string; hostAgentId: string | null };
/** When the target on `host` last did something, or null when the host cannot tell; the entry point gives it from the adapters. */
export type ActivityProbe = (host: string, target: ActivityTarget) => Date | null;
/** The probe and the project it looks in; without it no host can tell. */
export type ActivitySource = { projectDir: string; probe: ActivityProbe };

export type StalledRun = {
  run: Run;
  judgment: StallJudgment;
  /** How long it has run, since its start or its last reopening. */
  ranMs: number;
  usual: UsualDuration;
  /** When its subagent last did something, an ISO time; null when its host cannot tell. */
  lastActiveAt: string | null;
  /** Its host session ended in the record and no other of its conversation is open, so its subagent is gone with it. */
  sessionEnded: boolean;
};

/** When the subagent `hostAgentId` of the session, or with null the whole session, last did something as its host shows it; null when it cannot tell. */
export function lastActive(source: ActivitySource | undefined, session: SessionFacts | null, hostAgentId: string | null): Date | null {
  if (source === undefined || session === null) return null;
  try {
    const at = source.probe(session.host, { projectDir: source.projectDir, hostSessionId: session.hostSessionId, hostAgentId });
    return at === null || Number.isNaN(at.getTime()) ? null : at;
  } catch {
    // A probe that fails cannot tell: a judgment never stops the read it is part of.
    return null;
  }
}

/** When the subagent last did something under any session of the conversation, as its host may go on writing its transcript under a later one. */
function lastActiveInConversation(store: Store, source: ActivitySource | undefined, session: SessionFacts, hostAgentId: string): Date | null {
  const sessions = store.conversations.ofSession(session.id)?.sessionIds.map((id) => store.sessions.getFacts(id)) ?? [session];
  const times = sessions.flatMap((each) => lastActive(source, each, hostAgentId)?.getTime() ?? []);
  return times.length === 0 ? null : new Date(Math.max(...times));
}

const isRecent = (at: Date, now: Date): boolean => now.getTime() - at.getTime() < QUIET_AFTER_MS;

/** Whether the host shows the session active in the last QUIET_AFTER_MS; false when it cannot tell. */
export function sessionActive(session: SessionFacts, now: Date, source?: ActivitySource): boolean {
  const at = lastActive(source, session, null);
  return at !== null && isRecent(at, now);
}

/** The runs of `runs` that are open and past their role's threshold, each judged, in the order given. */
export function stalledAmong(store: Store, runs: readonly Run[], now: Date, source?: ActivitySource): StalledRun[] {
  const usualOf = new Map<string, UsualDuration>();
  const stalled: StalledRun[] = [];
  for (const run of runs) {
    if (run.endedAt !== null) continue;
    const usual = usualOf.get(run.role) ?? store.usualDuration(run.role, now);
    usualOf.set(run.role, usual);
    const ranMs = now.getTime() - Date.parse(store.runOpenSince(run));
    if (!(ranMs > usual.thresholdMs)) continue;
    const session = run.sessionId === null ? null : store.sessions.getFacts(run.sessionId);
    const agent = store.runningAgentId(run);
    // A run its session claimed names the session itself, so the whole session's activity is its agent's.
    const at = agent === null || session === null ? null : agent === session.hostSessionId ? lastActive(source, session, null) : lastActiveInConversation(store, source, session, agent);
    const sessionEnded = session !== null && store.conversations.hasEnded(session.id);
    const judgment = sessionEnded ? "quiet" : at === null ? "unknown" : isRecent(at, now) ? "slow" : "quiet";
    stalled.push({ run, judgment, ranMs, usual, lastActiveAt: at?.toISOString() ?? null, sessionEnded });
  }
  return stalled;
}

/** Every open run past its role's threshold, oldest first. */
export function stalledRuns(store: Store, now: Date, source?: ActivitySource): StalledRun[] {
  return stalledAmong(store, store.unendedRuns(), now, source);
}

/** A duration in whole minutes, as `25 min` or `3 h 20 min`. */
function minutesText(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  return minutes % 60 === 0 ? `${minutes / 60} h` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function judgmentText({ judgment, lastActiveAt, sessionEnded }: StalledRun): string {
  const last = lastActiveAt === null ? "" : `, last active ${lastActiveAt}`;
  if (sessionEnded) return `${judgment}: its host session ended${last}`;
  return judgment === "unknown" ? `${judgment}: its host cannot tell when it was last active` : `${judgment}${last}`;
}

/** The run by its id, its role and its task. */
function runText({ id, role, taskId }: StalledRun["run"]): string {
  return `run ${id} (${role}${taskId === null ? "" : `, task ${taskId}`})`;
}

/** One stalled run as tmb doctor tells it: the run, its figures and the judgment. */
export function stalledRunLine(stalled: StalledRun): string {
  const { run, ranMs, usual } = stalled;
  const from = usual.p50Ms === null ? `the default, as its role has ${usual.runs} finished runs` : `p75 of its role's ${usual.runs} finished runs, p50 ${minutesText(usual.p50Ms)}`;
  return `${runText(run)} has run ${minutesText(ranMs)}, past ${minutesText(usual.thresholdMs)} (${from}); ${judgmentText(stalled)}`;
}

/**
 * The session start's part on the runs that may have stalled, quiet and unknown ones only: a slow run
 * is alive, so there is nothing to decide. The runs are judged once; the function returned gives the
 * part with at most `max` of them listed and the rest counted, empty when there is none. It is short,
 * without the figures doctor gives, because a host's budget can leave it about 200 bytes. Never throws.
 */
export function stalledRunsPart(store: Store, now: Date, source?: ActivitySource): (max: number) => string {
  try {
    const runLines = stalledRuns(store, now, source)
      .filter((stalled) => stalled.judgment !== "slow")
      .map((stalled) => {
        const { role, taskId, featureId } = stalled.run;
        const title = taskId !== null ? store.getTask(taskId)?.title : featureId !== null ? store.getFeature(featureId)?.name : undefined;
        return `- ${role} run${title === undefined ? "" : ` for “${title}”`}, ${judgmentText(stalled)}`;
      });
    return (max) => {
      if (runLines.length === 0) return "";
      const lines = runLines.slice(0, max);
      if (runLines.length > max) lines.push(`- …and ${runLines.length - max} more; run_list with state stale shows them all.`);
      return `\n\nMay have stalled:\n\n${lines.join("\n")}`;
    };
  } catch {
    return () => "";
  }
}

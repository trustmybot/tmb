// The exceptions the planner must see (IP-11), derived from the record on each read: no store, no
// background process. Routine progress, such as a task closing or checks passing, adds nothing. Each
// exception is one entry per affected work, cause and evidence revision, the commit or event the
// condition rests on, so a second read gives the same entries, the same cause on a new revision
// stands in place of the old, and an entry is gone once its condition stops holding: that is its
// resolution. A run that never ended is no cause here: whether it stalled is a judgment that rests on no
// commit or event, so the session start tells it apart (stalled-runs.ts).
import { APPROVED, type Feature, OPEN, type Store, issueWorkDone, outcomeState } from "../record/index.ts";

/** The commit a feature branch is at now, or null when it cannot be read, as open work reads it. */
export type FeatureTipOf = (feature: Feature) => string | null;

/** Whether `tip` holds the current head of the feature branch's base, or null when the base cannot be read. */
export type FeatureBaseHeldBy = (feature: Feature, tip: string) => boolean | null;

/**
 * A feature branch's tip as open work judges it. `historical` marks the newest done task's commit standing in for a
 * tip that could not be read: a review of it is no current coverage. `baseHeld` is read for a current tip only;
 * undefined when no reader was given.
 */
export type FeatureTip = { commit: string | null; historical: boolean; baseHeld?: boolean | null };

/** Each feature branch's tip, read once per feature. */
export type FeatureTips = (feature: Feature) => FeatureTip;

/** A feature branch's tip, read once per feature: the branch itself through `tipOf`, else its newest done task's commit, marked historical. */
export function memoisedTipOf(store: Store, tipOf?: FeatureTipOf, baseHeldBy?: FeatureBaseHeldBy): FeatureTips {
  const tips = new Map<string, FeatureTip>();
  return (feature) => {
    let tip = tips.get(feature.id);
    if (tip === undefined) {
      const read = tipOf?.(feature) ?? null;
      if (read === null) {
        const recorded = store.listFeatureTasks(feature.id).filter((task) => task.state === "done" && task.commitSha !== null).at(-1)?.commitSha ?? null;
        tip = { commit: recorded, historical: recorded !== null };
      } else {
        tip = { commit: read, historical: false, ...(baseHeldBy === undefined ? {} : { baseHeld: baseHeldBy(feature, read) }) };
      }
      tips.set(feature.id, tip);
    }
    return tip;
  };
}

export const EXCEPTION_CAUSES = ["task_failed", "review_failed", "review_stale", "outcomes_unmet", "outcomes_missing"] as const;
export type ExceptionCause = (typeof EXCEPTION_CAUSES)[number];

export type PendingException = {
  /** The task, feature branch or issue the exception is on. */
  workId: string;
  /** How the work is named on its line: its title, or a feature branch's name. */
  workName: string;
  cause: ExceptionCause;
  /** The commit sha or event id the condition rests on. */
  revision: string;
  /** The tool that resolves it. */
  resolvedBy: string;
};

const OPEN_FEATURE_STATES = [OPEN, APPROVED, "pr_open"] as const;

const RESOLVED_BY: Record<ExceptionCause, string> = {
  task_failed: "task_start with reopen, or task_abandon",
  review_failed: "task_start for the fix, then feature_review",
  review_stale: "feature_review at the new tip",
  outcomes_unmet: "issue_update to tick or strike out each outcome, or task_start for the work left",
  outcomes_missing: "issue_update to list the required outcomes and tick each with its evidence, or close the issue by hand",
};

const DESCRIBED: Record<ExceptionCause, string> = {
  task_failed: "the task failed",
  review_failed: "the newest review at the tip failed",
  review_stale: "a passing review no longer covers the moved tip",
  outcomes_unmet: "the work is merged but required outcomes are unmet",
  outcomes_missing: "the work is merged but no required outcomes are listed",
};

/** Every exception the record holds now, one per work, cause and revision, ordered by work id then cause; reads only. */
export function pendingExceptions(store: Store, tips: FeatureTips = memoisedTipOf(store)): PendingException[] {
  const found = [...failedTasks(store), ...featureReviews(store, tips), ...openOutcomes(store)];
  const unique = new Map(found.map((entry) => [`${entry.workId}\u0000${entry.cause}\u0000${entry.revision}`, entry]));
  return [...unique.values()].sort((a, b) => (a.workId === b.workId ? EXCEPTION_CAUSES.indexOf(a.cause) - EXCEPTION_CAUSES.indexOf(b.cause) : a.workId < b.workId ? -1 : 1));
}

/** The planner's "Needs attention" section, one line per exception and at most `max`; empty when there is none. */
export function needsAttention(store: Store, max: number, tips: FeatureTips = memoisedTipOf(store)): string {
  const pending = pendingExceptions(store, tips);
  if (pending.length === 0) return "";
  const lines = pending.slice(0, max).map((entry) => `- ${entry.workId} ${entry.workName}: ${entry.cause} (${DESCRIBED[entry.cause]}) at ${entry.revision.slice(0, 12)}; ${entry.resolvedBy}`);
  if (pending.length > max) lines.push(`- …and ${pending.length - max} more; each stays until its cause is resolved.`);
  return `\n\nNeeds attention (each stays until its cause is resolved):\n\n${lines.join("\n")}`;
}

function entry(workId: string, workName: string, cause: ExceptionCause, revision: string): PendingException {
  return { workId, workName, cause, revision, resolvedBy: RESOLVED_BY[cause] };
}

/** Each failed task, at the event that failed it. */
function failedTasks(store: Store): PendingException[] {
  return store.listTasks("failed").map((task) => {
    const failedAt = store.history(task.id).findLast((event) => event.data.state === "failed")?.id;
    return entry(task.id, task.title, "task_failed", failedAt ?? task.commitSha ?? task.id);
  });
}

/**
 * Each open feature branch whose tip a failed review holds, or that a pass covered before the tip moved; a Human waiver
 * at the tip clears both. A historical tip, the last recorded task commit standing in for one unread, shows no move.
 */
function featureReviews(store: Store, tips: FeatureTips): PendingException[] {
  const waived = new Set(store.listWaivers().flatMap((waiver) => (waiver.featureId === null ? [] : [`${waiver.featureId}\u0000${waiver.commitSha}`])));
  return OPEN_FEATURE_STATES.flatMap((state) => store.listFeatures(state)).flatMap((feature) => {
    const { commit: tip, historical } = tips(feature);
    if (tip === null || waived.has(`${feature.id}\u0000${tip}`)) return [];
    const reviews = store.listFeatureReviews(feature.id);
    const atTip = reviews.filter((review) => review.commitSha === tip).at(-1);
    if (atTip !== undefined) return atTip.verdict === "pass" ? [] : [entry(feature.id, feature.name, "review_failed", tip)];
    return !historical && reviews.some((review) => review.verdict === "pass") ? [entry(feature.id, feature.name, "review_stale", tip)] : [];
  });
}

/** Each open issue whose work is merged but whose required outcomes are unmet or not listed, at the issue's newest event. */
function openOutcomes(store: Store): PendingException[] {
  // Most issues have no task yet, and issueWorkDone reads every task: ask it only about those with one.
  const worked = new Set(store.listTasks().map((task) => task.issueId));
  return store.listIssues({ state: "open" }).flatMap((summary) => {
    const issue = worked.has(summary.id) ? store.getIssue(summary.id) : null;
    if (issue === null) return [];
    const { state } = outcomeState(issue.body);
    if (state === "settled" || !issueWorkDone(store, issue.id)) return [];
    return [entry(issue.id, issue.title, state === "unmet" ? "outcomes_unmet" : "outcomes_missing", store.history(issue.id).at(-1)?.id ?? issue.id)];
  });
}

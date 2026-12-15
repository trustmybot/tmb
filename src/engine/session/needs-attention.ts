// The exceptions the planner must see (IP-11), derived from the record on each read: no store, no
// background process. Routine progress, such as a task closing or checks passing, adds nothing. Each
// exception is one entry per affected work, cause and evidence revision, the commit or event the
// condition rests on, so a second read gives the same entries, the same cause on a new revision
// stands in place of the old, and an entry is gone once its condition stops holding: that is its
// resolution. A run that never ended is no cause here: the record marks a stalled run by its missing
// end alone, with no age, so a running worker's run would read as an exception.
import { APPROVED, type Feature, OPEN, type Store, issueWorkDone, requiredOutcomes } from "../record/index.ts";

/** The commit a feature branch is at now, or null when it cannot be read, as open work reads it. */
export type FeatureTipOf = (feature: Feature) => string | null;

/** A feature branch's tip, read once per feature: the branch itself through `tipOf`, else its newest done task's commit. */
export function memoisedTipOf(store: Store, tipOf?: FeatureTipOf): FeatureTipOf {
  const tips = new Map<string, string | null>();
  return (feature) => {
    if (!tips.has(feature.id)) {
      tips.set(feature.id, tipOf?.(feature) ?? store.listFeatureTasks(feature.id).filter((task) => task.state === "done" && task.commitSha !== null).at(-1)?.commitSha ?? null);
    }
    return tips.get(feature.id) ?? null;
  };
}

export const EXCEPTION_CAUSES = ["task_failed", "review_failed", "review_stale", "outcomes_unmet"] as const;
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
};

const DESCRIBED: Record<ExceptionCause, string> = {
  task_failed: "the task failed",
  review_failed: "the newest review at the tip failed",
  review_stale: "a passing review no longer covers the moved tip",
  outcomes_unmet: "the work is merged but required outcomes are unmet",
};

/** Every exception the record holds now, one per work, cause and revision, ordered by work id then cause; reads only. */
export function pendingExceptions(store: Store, tipOf?: FeatureTipOf): PendingException[] {
  const found = [...failedTasks(store), ...featureReviews(store, memoisedTipOf(store, tipOf)), ...unmetOutcomes(store)];
  const unique = new Map(found.map((entry) => [`${entry.workId}\u0000${entry.cause}\u0000${entry.revision}`, entry]));
  return [...unique.values()].sort((a, b) => (a.workId === b.workId ? EXCEPTION_CAUSES.indexOf(a.cause) - EXCEPTION_CAUSES.indexOf(b.cause) : a.workId < b.workId ? -1 : 1));
}

/** The planner's "Needs attention" section, one line per exception and at most `max`; empty when there is none. */
export function needsAttention(store: Store, max: number, tipOf?: FeatureTipOf): string {
  const pending = pendingExceptions(store, tipOf);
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

/** Each open feature branch whose tip a failed review holds, or that a pass covered before the tip moved; a Human waiver at the tip clears both. */
function featureReviews(store: Store, tipOf: FeatureTipOf): PendingException[] {
  const waived = new Set(store.listWaivers().flatMap((waiver) => (waiver.featureId === null ? [] : [`${waiver.featureId}\u0000${waiver.commitSha}`])));
  return OPEN_FEATURE_STATES.flatMap((state) => store.listFeatures(state)).flatMap((feature) => {
    const tip = tipOf(feature);
    if (tip === null || waived.has(`${feature.id}\u0000${tip}`)) return [];
    const reviews = store.listFeatureReviews(feature.id);
    const atTip = reviews.filter((review) => review.commitSha === tip).at(-1);
    if (atTip !== undefined) return atTip.verdict === "pass" ? [] : [entry(feature.id, feature.name, "review_failed", tip)];
    return reviews.some((review) => review.verdict === "pass") ? [entry(feature.id, feature.name, "review_stale", tip)] : [];
  });
}

/** Each open issue whose work is merged but whose required outcomes are not all met, at the issue's newest event. */
function unmetOutcomes(store: Store): PendingException[] {
  return store.listIssues({ state: "open" }).flatMap((summary) => {
    const issue = store.getIssue(summary.id);
    if (issue === null || (requiredOutcomes(issue.body)?.unmet.length ?? 0) === 0 || !issueWorkDone(store, issue.id)) return [];
    return [entry(issue.id, issue.title, "outcomes_unmet", store.history(issue.id).at(-1)?.id ?? issue.id)];
  });
}

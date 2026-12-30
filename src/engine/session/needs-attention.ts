// The exceptions the planner must see (IP-11), derived from the record on each read: no store, no
// background process. Routine progress, such as a task closing or checks passing, adds nothing. Each
// exception is one entry per affected work, cause and evidence revision, the commit or event the
// condition rests on, so a second read gives the same entries, the same cause on a new revision
// stands in place of the old, and an entry is gone once its condition stops holding: that is its
// resolution. A run that never ended is no cause here: whether it stalled is a judgment that rests on no
// commit or event, so the session start tells it apart (stalled-runs.ts).
import { APPROVED, type Feature, OPEN, OPEN_FEATURE_STATES, openEdits, placeOfEdit, type RemoteEdit, type Store, type Task, outcomeState, panelOpenAt, reopenedBy, tasksMergedAt, tickedBy, unconfirmedTicks } from "../record/index.ts";
import { runningName } from "../platform/index.ts";
import { loginsByRepo } from "../workspace/index.ts";
import { firstLines } from "./first-lines.ts";
import { titleOf } from "./post-author.ts";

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

/** Every cause, most urgent first: entries are listed in this order, so a cut list drops the least urgent. */
export const EXCEPTION_CAUSES = ["task_failed", "review_failed", "review_stale", "text_edited", "ticks_unconfirmed", "close_missed", "outcomes_unmet", "outcomes_missing"] as const;
export type ExceptionCause = (typeof EXCEPTION_CAUSES)[number];

export type PendingException = {
  /** The task, feature branch or issue the exception is on. */
  workId: string;
  /** How the work is named on its line: its title, or a feature branch's name. */
  workName: string;
  cause: ExceptionCause;
  /** The commit sha or event id the condition rests on. */
  revision: string;
  /** What resolves it: a tool, or an edit of the work. */
  resolvedBy: string;
};


/** What resolves each cause, but those that name how many texts they are about. */
const RESOLVED_BY: Record<Exclude<ExceptionCause, "text_edited" | "ticks_unconfirmed">, string> = {
  task_failed: "task_start with reopen, or task_abandon",
  review_failed: "task_start for the fix, then feature_review",
  review_stale: "feature_review at the new tip",
  outcomes_unmet: "an edit of the issue's body that ticks each met outcome, with its evidence, once the task items that serve it are ticked, or strikes out each one the user removed, or task_start for the work left",
  outcomes_missing: "an edit of the issue's body that lists the required outcomes and ticks each, with its evidence, once the task items that serve it are ticked, or a manual close of the issue",
  close_missed: "a manual close of the issue, on its remote when it has one",
};

const DESCRIBED: Record<ExceptionCause, string> = {
  text_edited: "somebody else edited the user's text on GitHub, and it waits for their answer",
  ticks_unconfirmed: "the work is merged, but somebody else ticked an outcome and nobody confirmed it",
  task_failed: "the task failed",
  review_failed: "the newest review at the tip failed",
  review_stale: "a passing review no longer covers the moved tip",
  outcomes_unmet: "the work is merged but required outcomes are unmet",
  outcomes_missing: "the work is merged but no required outcomes are listed",
  close_missed: "the work is merged and its outcomes are settled but the issue is still open",
};

/** How many issues the planner's one outcomes_missing line names, the newest first. */
export const OUTCOMES_MISSING_NAMED = 3;

/** Every exception the record holds now, one per work, cause and revision, ordered by cause, then newest work first; reads only. */
export function pendingExceptions(store: Store, tips: FeatureTips = memoisedTipOf(store)): PendingException[] {
  // One read of the task list serves every cause: a read per issue costs seconds on a large record.
  const tasks = store.listTasks();
  const edited = editedIssues(store);
  const found = [...failedTasks(store, tasks), ...featureReviews(store, tips), ...edited, ...openIssues(store, tasks, new Set(edited.map(({ workId }) => workId)))];
  const unique = new Map(found.map((entry) => [`${entry.workId}\u0000${entry.cause}\u0000${entry.revision}`, entry]));
  // Each source lists its work newest first, and the sort is stable, so that order holds within a cause.
  return [...unique.values()].sort((a, b) => EXCEPTION_CAUSES.indexOf(a.cause) - EXCEPTION_CAUSES.indexOf(b.cause));
}

/**
 * The planner's "Needs attention" section, at most `max` lines and a count of what they leave out: one per question that waits and per exception, but one in all for outcomes_missing,
 * so old issues that list no outcomes cost one line; empty when there is none.
 */
export function needsAttention(store: Store, max: number, tips?: FeatureTips): string {
  return needsAttentionAt(store, tips)(max);
}

/** needsAttention at any list size, with the record read once for all of them. */
export function needsAttentionAt(store: Store, tips: FeatureTips = memoisedTipOf(store)): (max: number) => string {
  const questions = waitingQuestions(store);
  const pending = pendingExceptions(store, tips);
  if (pending.length + questions.length === 0) return () => "";
  const logins = loginsByRepo(store);
  // The entries keep every title, as the dashboard shows them to the Human; here a stranger's is left out.
  const named = (entry: PendingException): string => `${entry.workId} ${titleOf(store, { id: entry.workId, title: entry.workName }, logins)}`;
  const single = pending.filter((each) => each.cause !== "outcomes_missing");
  // outcomes_missing is the last cause, so its line closes the list.
  const shared = pending.filter((each) => each.cause === "outcomes_missing");
  const firstSingle = firstLines(single, (entry) => `- ${named(entry)}: ${described(entry.cause)} at ${entry.revision.slice(0, 12)}; ${entry.resolvedBy}`);
  const sharedLines = firstLines(shared.length === 0 ? [] : [shared], (entries) => sharedLine(entries, named));
  return (max) => {
    const waiting = questions.slice(0, max);
    const room = max - waiting.length;
    const unlisted = questions.length - waiting.length;
    if (unlisted > 0) waiting.push(`- …and ${unlisted} more question${unlisted === 1 ? "" : "s"}; run_list shows each with its run.`);
    const lines = firstSingle(room);
    let listed = lines.length;
    if (shared.length > 0 && lines.length < room) {
      lines.push(...sharedLines(1));
      listed += shared.length;
    }
    if (pending.length > listed) lines.push(`- …and ${pending.length - listed} more; each stays until its cause is resolved.`);
    return `\n\nNeeds attention (each stays until its cause is resolved):\n\n${[...waiting, ...lines].join("\n")}`;
  };
}

/** The most of a question's text its line holds; the brief and run_list hold it whole. */
const QUESTION_SHOWN = 200;

/**
 * One line for each question a role ended its run to wait on, newest first: it holds up that role's work, so it comes
 * before every exception. An answered one of a run on no task and no feature branch is left out, as nothing shows that its work is still wanted.
 */
function waitingQuestions(store: Store): string[] {
  return store.questions.waiting().flatMap(({ id, runId, question, answer }) => {
    const { role, taskId, featureId } = store.getRun(runId)!;
    if (answer !== null && taskId === null && featureId === null) return [];
    const title = taskId !== null ? store.getTask(taskId)?.title : featureId !== null ? store.getFeature(featureId)?.name : undefined;
    const on = title === undefined ? "" : ` on “${title}”`;
    const line = question.replace(/\s+/gu, " ").trim();
    const shown = line.length <= QUESTION_SHOWN ? line : `${line.slice(0, QUESTION_SHOWN - 1)}…`;
    const next = answer === null ? `question_answer with id ${id}` : `it is answered; continue the ${role} with \`${[runningName(), "role", "start", role, "--resume", id].join(" ")}\``;
    return [`- the ${role}${on} ended to wait for an answer to its question ${JSON.stringify(shown)}; ${next}`];
  });
}

const described = (cause: ExceptionCause): string => `${cause} (${DESCRIBED[cause]})`;

/** The one line for every issue of `entries`, all of one cause and newest first: their count, the newest few and the resolution. */
function sharedLine(entries: PendingException[], named: (entry: PendingException) => string): string {
  const { cause, resolvedBy } = entries[0]!;
  const newest = entries.slice(0, OUTCOMES_MISSING_NAMED).map(named).join(", ");
  const others = entries.length > OUTCOMES_MISSING_NAMED ? ` and ${entries.length - OUTCOMES_MISSING_NAMED} more` : "";
  return `- ${entries.length} ${entries.length === 1 ? "issue" : "issues"}: ${described(cause)}, newest first ${newest}${others}; ${resolvedBy}`;
}

function entry(workId: string, workName: string, cause: keyof typeof RESOLVED_BY, revision: string): PendingException {
  return { workId, workName, cause, revision, resolvedBy: RESOLVED_BY[cause] };
}

/** Each failed task, at the event that failed it, newest first. */
function failedTasks(store: Store, tasks: Task[]): PendingException[] {
  return tasks.filter((task) => task.state === "failed").reverse().map((task) => {
    const failedAt = store.history(task.id).findLast((event) => event.data.state === "failed")?.id;
    return entry(task.id, task.title, "task_failed", failedAt ?? task.commitSha ?? task.id);
  });
}

/**
 * Each open feature branch whose tip a failed review holds, or that a pass covered before the tip moved; a Human waiver
 * at the tip clears both; newest made first. A historical tip, the last recorded task commit standing in for one unread, shows no move.
 */
function featureReviews(store: Store, tips: FeatureTips): PendingException[] {
  const waived = new Set(store.listWaivers().flatMap((waiver) => (waiver.featureId === null ? [] : [`${waiver.featureId}\u0000${waiver.commitSha}`])));
  // A feature's id is a ULID made when the record made it, so descending ids are newest first across the states.
  const open = OPEN_FEATURE_STATES.flatMap((state) => store.listFeatures(state)).sort((a, b) => (a.id > b.id ? -1 : 1));
  return open.flatMap((feature) => {
    const { commit: tip, historical } = tips(feature);
    if (tip === null || waived.has(`${feature.id}\u0000${tip}`)) return [];
    const reviews = store.listFeatureReviews(feature.id);
    const atTip = reviews.filter((review) => review.commitSha === tip).at(-1);
    if (atTip !== undefined) {
      if (atTip.verdict === "pass") return [];
      const failed = entry(feature.id, feature.name, "review_failed", tip);
      // A fix task would move the tip and end a panel opened there after the fail.
      return [panelOpenAt(store, feature, tip) ? { ...failed, resolvedBy: "the planner's ruling on the panel review open at this tip" } : failed];
    }
    return !historical && reviews.some((review) => review.verdict === "pass") ? [entry(feature.id, feature.name, "review_stale", tip)] : [];
  });
}

/**
 * Each issue with a text somebody else edited that waits for the user's answer: one entry an issue, at the
 * newest of those edits' events, naming how many texts; the newest edited first. A change in conflict with an edit asks by itself, and a comment on a pull request is on no issue.
 */
function editedIssues(store: Store): PendingException[] {
  const newest = (edits: readonly RemoteEdit[]): string => edits.map(({ id }) => store.history(id).at(-1)!.id).toSorted().at(-1)!;
  const open = Map.groupBy(openEdits(store).flatMap((edit) => Object.entries(placeOfEdit(store, edit)).filter(([kind]) => kind === "issueId").map(([, issueId]) => ({ issueId, edit }))), ({ issueId }) => issueId);
  return [...open].map(([issueId, entries]): PendingException => {
    const texts = entries.length === 1 ? "1 edited text" : `${entries.length} edited texts`;
    return { workId: issueId, workName: store.getIssue(issueId)!.title, cause: "text_edited", revision: newest(entries.map(({ edit }) => edit)), resolvedBy: `the user's answer on ${texts}: show both versions from issue_get, then issue_answer_edits with the user's words` };
  }).toSorted((a, b) => (a.revision > b.revision ? -1 : 1));
}

/**
 * Each open issue whose work is merged, at the issue's newest event: its required outcomes are unmet or not listed, or
 * they are settled and a tick of somebody else's waits for its confirmation, or nothing closed it; newest opened first, by the record's own order of issues. One gone from its remote is left out, since nobody can act on it.
 */
function openIssues(store: Store, tasks: Task[], edited: ReadonlySet<string>): PendingException[] {
  const byIssue = Map.groupBy(tasks, (task) => task.issueId);
  return store.listIssues({ state: "open" }).reverse().flatMap((summary) => {
    const worked = byIssue.get(summary.id);
    const issue = worked === undefined ? null : store.getIssue(summary.id);
    if (worked === undefined || issue === null || issue.remoteGoneAt !== null) return [];
    const mergedAt = tasksMergedAt(store, worked);
    if (mergedAt === null) return [];
    const history = store.history(issue.id);
    const { state } = outcomeState(issue.body);
    // Someone who reopens a merged issue means it to stay open.
    if (state === "settled" && (reopenedBy(history)?.id ?? "") > mergedAt) return [];
    const ticks = state === "settled" ? unconfirmedTicks(store, issue.id) : [];
    if (ticks.length > 0) {
      // An issue has one entry for its edits, and an unanswered text comes first.
      if (edited.has(issue.id)) return [];
      const count = ticks.flatMap(({ outcomes }) => outcomes).length;
      return [{ workId: issue.id, workName: issue.title, cause: "ticks_unconfirmed" as const, revision: store.history(ticks.at(-1)!.edit.id).at(-1)!.id, resolvedBy: `a check of the ${count === 1 ? "outcome" : `${count} outcomes`} ${tickedBy(ticks)} ticked, then issue_confirm_ticks, or an untick on GitHub of what is not met` }];
    }
    const cause = state === "settled" ? "close_missed" : state === "unmet" ? "outcomes_unmet" : "outcomes_missing";
    return [entry(issue.id, issue.title, cause, history.at(-1)?.id ?? issue.id)];
  });
}

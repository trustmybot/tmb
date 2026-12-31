// What a planner is told of its subagents' work that stopped when the host's process ended under them (docs/architecture/COMMUNICATION.md,
// section 3): once, at its next prompt, and only while the work is still to be done. No other session hears of it.
import { IN_PROGRESS, OPEN_FEATURE_STATES, PANEL_REPORT, type Run, type Store, type StoredEvent } from "../record/index.ts";
import { STOPPED } from "../team/index.ts";
import { textSize, type TextUnit } from "./fit.ts";
import { markOutsideChangesTold, shortenItemLine, untoldNews } from "./outside-changes.ts";
import { quoted } from "./post-author.ts";

export const INTERRUPTED_WORK_HEADING = "## Work of yours that stopped";
const LEAD =
  "These agents of yours stopped when their session's process ended, so no report of theirs will come, even where this chat says that they still run. Start the work again if it is still wanted.";

const lastEndOf = (store: Store, runId: string): StoredEvent | undefined => store.history(runId).findLast(({ data }) => "ended_at" in data);

/** Leaves the end of a run whose agent was killed with its host's process, when its work was not done, to the current session of the conversation of `session`, whose planner started it. */
export function deliverInterruptedRun(store: Store, runId: string, session: string): void {
  if (store.getRun(runId)?.outcome !== STOPPED) return;
  store.deliveries.add(lastEndOf(store, runId)!.id, [{ sessionId: store.sessions.newestOf(session), rule: "doing" }]);
}

/** The line on a stopped run's work; null when the work is no longer to be done, or was started again since. */
function lineOf(store: Store, run: Run): string | null {
  const the = `- The ${run.role}`;
  if (run.taskId !== null) {
    const task = store.getTask(run.taskId)!;
    if (task.state !== IN_PROGRESS || isStartedAgain(run, store.runs.listTaskRuns(task.id))) return null;
    return `${the} on task ${task.id} ${quoted(task.title)}.${task.worktree === null ? "" : " The task's worktree keeps what was not committed."}`;
  }
  if (run.featureId !== null) {
    const feature = store.getFeature(run.featureId)!;
    // Each host has its own part in a panel review.
    const runs = store.runs.listFeatureRuns(feature.id).filter(({ host }) => feature.panel === null || host === run.host);
    const isOpen = OPEN_FEATURE_STATES.some((state) => state === feature.state);
    if (!isOpen || isReviewedSince(store, feature.id, store.runOpenSince(run)) || isStartedAgain(run, runs)) return null;
    return `${the} on feature branch ${quoted(feature.name)}.`;
  }
  return `${the}, on work the record does not name.`;
}

/** Whether another of the `runs` on the work of `run` is open in its role, or started after it. */
const isStartedAgain = (run: Run, runs: readonly Run[]): boolean => runs.some(({ id, role, endedAt }) => role === run.role && id !== run.id && (endedAt === null || id > run.id));

function isReviewedSince(store: Store, featureId: string, since: string): boolean {
  const verdicts = store.listFeatureReviews(featureId).filter(({ verdict }) => verdict !== PANEL_REPORT);
  const waivers = store.listWaivers().filter((waiver) => waiver.featureId === featureId);
  return [...verdicts, ...waivers].some(({ createdAt }) => createdAt >= since);
}

/**
 * The section on the session's interrupted work, marked told with the read; empty when there is nothing to say. Work that needs no word any
 * more is marked told without one. With `budget`, only whole lines that fit are told; with `shorten`, a first line that does not fit is cut.
 */
export function takeInterruptedWork(store: Store, session: string | null, budget?: number, unit: TextUnit = "characters", shorten: boolean = true): string {
  // Most turns have nothing new, and take no write lock to find that out.
  if (untoldNews(store, session, ["run"]).events.length === 0) return "";
  return store.transaction(() => {
    const items = untoldNews(store, session, ["run"]).events.map(({ id, recordId }) => {
      // A run that went on since has a later end, or none.
      const isStillItsEnd = lastEndOf(store, recordId)?.id === id;
      return { id, line: isStillItsEnd ? lineOf(store, store.getRun(recordId)!) : null };
    });
    const settled = items.filter(({ line }) => line === null);
    const { text, told } = fit(items.flatMap(({ id, line }) => (line === null ? [] : [{ id, line }])), budget, unit, shorten);
    markOutsideChangesTold(store, session, [...settled.map(({ id }) => id), ...told]);
    return text;
  });
}

function fit(items: readonly { id: string; line: string }[], budget: number | undefined, unit: TextUnit, shorten: boolean): { text: string; told: string[] } {
  const render = (lines: readonly string[]): string => {
    const left = items.length - lines.length;
    return `${INTERRUPTED_WORK_HEADING}\n\n${LEAD}\n\n${[...lines, ...(left > 0 ? [`- and ${left} more, named the next time`] : [])].join("\n")}`;
  };
  for (let count = items.length; count > 0; count -= 1) {
    const kept = items.slice(0, count);
    const text = render(kept.map(({ line }) => line));
    if (budget === undefined || textSize(text, unit) <= budget) return { text, told: kept.map(({ id }) => id) };
  }
  const [first] = items;
  const cut = first === undefined || !shorten ? null : shortenItemLine(first.line, "run_list", budget! - textSize(render([""]), unit), unit);
  return cut === null ? { text: "", told: [] } : { text: render([cut]), told: [first!.id] };
}

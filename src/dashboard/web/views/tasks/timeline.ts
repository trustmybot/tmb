// The order, the numbers and the total time of a task's timeline, apart from its drawing.
import type { FailedRemoteCheck, Row, TaskDetail, TaskReview } from '../../api/index.ts';

type Timed = {
  id: string;
  startedAt: string;
  /** Null while it runs, or when the record holds no end. */
  endedAt: string | null;
};

/** One entry: a worker run, a review, a panel reviewer's report or answer, a check run, a failed remote check that may come from the task, or a run of another role that wrote no review shown. */
export type TimelineEntry = Timed &
  (
    | { kind: 'work'; number: number; run: Row }
    | { kind: 'check'; check: TaskDetail['check_runs'][number] }
    | { kind: 'remote_check'; check: FailedRemoteCheck }
    | { kind: 'run'; run: Row }
    /** `usageIn` names the earlier entry that already shows the usage of the run that wrote the review, null when this one does. */
    | { kind: 'review'; number: number; review: TaskReview; usageIn: string | null }
    | { kind: 'panel_report'; review: TaskReview; usageIn: string | null }
  );

const WORKER = 'worker';
/** The stored verdict of a panel review's report or answer, which is neither a pass nor a fail. */
const PANEL_REPORT = 'panel';
/** What a panel reviewer handed in: its answer holds what it says of another host's finding, and its report none. */
export const panelReportName = (review: TaskReview): string => (review.findings.some((finding) => finding.answers !== undefined) ? 'Panel answer' : 'Panel report');

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const timed = (row: Row): Timed => ({ id: String(row['id']), startedAt: String(row['started_at'] ?? row['created_at']), endedAt: text(row['ended_at']) });

/** A review is timed by the reviewer's run that wrote it; one with no run, or that a rebase carried to a new commit, by when it was recorded. */
function reviewTimes(review: TaskReview): Timed {
  const id = String(review['id']);
  if (review.run === null || text(review['carried_from']) !== null) return { id, startedAt: String(review['created_at']), endedAt: null };
  return { ...timed(review.run), id };
}

/** Ids sort by when their row was made, which settles two entries that started together, such as two reviews of one run. */
const oldestFirst = (a: Timed, b: Timed) => Date.parse(a.startedAt) - Date.parse(b.startedAt) || (a.id < b.id ? -1 : 1);

/** A task's worker runs, reviews, check runs and failed remote checks as one sequence, oldest first, the worker runs and the reviews each numbered from 1; a panel report or answer takes no number. */
export function taskTimeline({ runs, reviews, check_runs, failed_checks }: Pick<TaskDetail, 'runs' | 'reviews' | 'check_runs' | 'failed_checks'>): TimelineEntry[] {
  const reviewRuns = new Set(reviews.map((review) => review.run?.['id']));
  const work = runs.filter((run) => run['role'] === WORKER);
  const others = runs.filter((run) => run['role'] !== WORKER && !reviewRuns.has(run['id']));
  const numberedWork = work.map((run) => ({ ...timed(run), run })).sort(oldestFirst).map((entry, i) => ({ ...entry, kind: 'work' as const, number: i + 1 }));
  const shownIn = new Map(numberedWork.map(({ run, number }) => [run['id'], `Work ${number}`]));
  let verdicts = 0;
  const numberedReviews = reviews.map((review) => ({ ...reviewTimes(review), review })).sort(oldestFirst).map((entry) => {
    const kinds = entry.review['verdict'] === PANEL_REPORT ? { kind: 'panel_report' as const } : { kind: 'review' as const, number: ++verdicts };
    const runId = entry.review.run?.['id'];
    const usageIn = shownIn.get(runId) ?? null;
    if (runId !== undefined && usageIn === null) shownIn.set(runId, kinds.kind === 'review' ? `Review ${kinds.number}` : panelReportName(entry.review));
    return { ...entry, ...kinds, usageIn };
  });
  return [
    ...numberedWork,
    ...numberedReviews,
    ...check_runs.map((check) => ({ ...timed(check), kind: 'check' as const, check })),
    ...failed_checks.map((check) => ({ id: check.id, startedAt: check.ended_at ?? check.recorded_at, endedAt: null, kind: 'remote_check' as const, check })),
    ...others.map((run) => ({ ...timed(run), kind: 'run' as const, run })),
  ].sort(oldestFirst);
}

/** How long the agent runs behind a task took together, each once however many entries show it; null when none has ended. A check runs inside an agent's run, so it adds nothing. */
export function agentTime({ runs, reviews }: Pick<TaskDetail, 'runs' | 'reviews'>): number | null {
  const byId = new Map([...runs, ...reviews.flatMap(({ run }): Row[] => (run === null ? [] : [run]))].map((run) => [run['id'], timed(run)]));
  const ended = [...byId.values()].filter(({ endedAt }) => endedAt !== null);
  return ended.length === 0 ? null : ended.reduce((sum, { startedAt, endedAt }) => sum + Date.parse(endedAt!) - Date.parse(startedAt), 0);
}

// The order and the numbers of a task's timeline, apart from its drawing.
import type { Row, TaskDetail, TaskReview } from '../../api/index.ts';

type Timed = {
  id: string;
  startedAt: string;
  /** Null while it runs, or when the record holds no end. */
  endedAt: string | null;
};

/** One entry: a worker run, a review, a check run, or a run of another role that wrote no review shown. */
export type TimelineEntry = Timed &
  (
    | { kind: 'work'; number: number; run: Row }
    | { kind: 'check'; check: TaskDetail['check_runs'][number] }
    | { kind: 'run'; run: Row }
    | { kind: 'review'; number: number; review: TaskReview }
  );

const WORKER = 'worker';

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

/** A task's worker runs, reviews and check runs as one sequence, oldest first, the worker runs and the reviews each numbered from 1. */
export function taskTimeline({ runs, reviews, check_runs }: Pick<TaskDetail, 'runs' | 'reviews' | 'check_runs'>): TimelineEntry[] {
  const reviewRuns = new Set(reviews.map((review) => review.run?.['id']));
  const work = runs.filter((run) => run['role'] === WORKER);
  const others = runs.filter((run) => run['role'] !== WORKER && !reviewRuns.has(run['id']));
  return [
    ...work.map((run) => ({ ...timed(run), run })).sort(oldestFirst).map((entry, i) => ({ ...entry, kind: 'work' as const, number: i + 1 })),
    ...reviews.map((review) => ({ ...reviewTimes(review), review })).sort(oldestFirst).map((entry, i) => ({ ...entry, kind: 'review' as const, number: i + 1 })),
    ...check_runs.map((check) => ({ ...timed(check), kind: 'check' as const, check })),
    ...others.map((run) => ({ ...timed(run), kind: 'run' as const, run })),
  ].sort(oldestFirst);
}

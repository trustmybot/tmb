// A task's own page, and a task as the pages of an issue and a pull request draw it.
import type { TaskAmountTotal } from "./amounts.ts";
import type { CheckCommand, FailedRemoteCheck } from "./checks.ts";
import type { Row } from "./rows.ts";
import type { RunRanOn, TitledState } from "./work.ts";

/** A run's measured tokens: each kind its record holds, and their sum. */
export type TokenUsage = { total: number; kinds: Array<{ kind: string; tokens: number }> };

/** The tokens of a task's runs, the reviews of its feature branch included: null when none was measured, `notMeasured` of the `runs` left out. */
export type TaskTokenTotal = { total: number | null; runs: number; notMeasured: number };

/** A task as a pull request's page draws it: what the Tasks page lists of it, its issue, and its worker's model and time. */
export type PullRequestTask = TitledState & RunRanOn & {
  /** Null for a task recorded before tasks had a kind. */
  kind: string | null;
  /** Its spec's intent in full; null when the spec holds none. */
  intent: string | null;
  commit_sha: string | null;
  agent_runs: number;
  tokens: TaskTokenTotal;
  amount: TaskAmountTotal;
  /** When it was last marked done; null when it is not done or no event tells. */
  closed_at: string | null;
  /** Its newest worker run's models, as are its maker and billing; each null when it has no worker run or the run names none. */
  model: string | null;
  requested_model: string | null;
  /** How long its ended worker runs took together; null when none has ended. */
  work_ms: number | null;
  issue: TitledState;
};

/** What the runs behind several tasks used together, each run counted once however many of the tasks it served. */
export type TasksUsage = Pick<PullRequestTask, "tokens" | "amount">;

/** One thing a review found; a review fails on a blocking one. */
export type ReviewFinding = {
  text: string;
  blocking: boolean;
  /** Made from a checklist item the review left undone. */
  undone?: true;
  /** The panel's finding this one speaks of, by the host and the model that found it. */
  reported?: { by: string; text: string };
  /** Only in a panel reviewer's answer: what it says of another host's finding. */
  answers?: { review: string; note: string };
};

/** A review, or a panel reviewer's report or answer, whose `verdict` is `panel`, with the reviewer's run that wrote it; `shared_with` is how many tasks a branch review covered, null for a review of the task itself. */
export type TaskReview = Row & { findings: ReviewFinding[]; run: Row | null; shared_with: number | null };

/** A check run of tmb's own, with its commands. */
export type CheckRun = Row & { commands: CheckCommand[] };

/** GET /api/tasks/:id. */
export type TaskDetail = {
  task: Row;
  check_runs: CheckRun[];
  runs: Row[];
  /** The reviews of the task, and those of its feature branch made after the task's first run started. */
  reviews: TaskReview[];
  /** The failed remote checks that may come from the task. */
  failed_checks: FailedRemoteCheck[];
  /** The failed remote checks it was started or reopened to fix. */
  fixes: FailedRemoteCheck[];
};

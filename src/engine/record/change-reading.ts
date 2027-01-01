// What a trace says in short, for the tool and for the dashboard alike: who decided, whether a note is an assumption, and what still waits.
import type { ChangeTrace } from "./change-trace.ts";
import type { DecisionLink } from "./decision-links.ts";
import type { IssueOutcome } from "./issue-progress.ts";
import type { Comment } from "./issues.ts";
import { ABANDONED, DONE } from "./values.ts";

const NOT_RECORDED = "not recorded";
export type Decider = "user" | "planner" | typeof NOT_RECORDED;
/** The ids of the open tasks, and each issue with its outcomes that are not ticked. */
export type WaitingWork = { openTasks: string[]; issues: { issueId: string; merged: boolean; acceptance: string; outcomes: IssueOutcome[] }[] };

/** Who decided, from the author a comment names; a decision from before the record kept one names none. */
export function deciderOf({ author }: Pick<Comment, "author">): Decider {
  if (author === undefined) return NOT_RECORDED;
  return author === "human" ? "user" : "planner";
}

/** Whether the entry is a note that waits on an issue, open or closed by now, by the links that count (`DecisionLinkRepository.counting`). */
export const isAssumption = ({ id, kind }: Pick<Comment, "id" | "kind">, counting: readonly DecisionLink[]): boolean =>
  kind === "note" && counting.some((link) => link.kind === "waits_on" && link.entryId === id);

/** What still waits: the tasks nobody finished or abandoned, and each issue's outcomes that are not ticked. */
export function waitingOf({ issues, tasks }: Pick<ChangeTrace, "issues" | "tasks">): WaitingWork {
  return {
    openTasks: tasks.filter(({ task }) => task.state !== DONE && task.state !== ABANDONED).map(({ task }) => task.id),
    issues: issues.map(({ issue, progress: { delivery, acceptance, outcomes } }) => ({
      issueId: issue.id,
      merged: delivery.merged,
      acceptance,
      outcomes: (outcomes ?? []).filter(({ status }) => status === "unmet" || status === "blocked"),
    })),
  };
}

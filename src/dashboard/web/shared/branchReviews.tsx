import type { ReactNode } from 'react';
import type { BranchReviewUsage, Row } from '../api/index.ts';
import { TaskAmount } from './amounts.tsx';
import { TaskTokens } from './usage.tsx';

/** What the branch reviews that covered a task used, as the record's reads give it; null when none did. */
export const branchReviewsOf = (task: Row) => (task['branch_reviews'] ?? null) as BranchReviewUsage | null;

/** How many tasks share a branch review: "shared with 8 tasks". */
export const sharedWithText = (tasks: number) => `shared with ${tasks} ${tasks === 1 ? 'task' : 'tasks'}`;

const sharedSentence = (tasks: number, own: string) =>
  `Plus branch reviews, ${sharedWithText(tasks)}: the tasks of the feature branch they covered, this one included. The figure is the whole of the reviews' usage and is not added into the task's own ${own}.`;

function SharedLine({ tasks, own, children }: { tasks: number; own: string; children: ReactNode }) {
  return (
    <span data-branch-reviews title={sharedSentence(tasks, own)} className="block w-max max-w-[20ch] text-xs whitespace-normal text-fg-muted">
      <span className="inline-flex items-baseline gap-x-1.5">plus {children}</span>{' '}
      <span className="block">in branch reviews, {sharedWithText(tasks)}</span>
    </span>
  );
}

const hasTokens = ({ tokens }: BranchReviewUsage) => tokens.total !== null;
const hasAmount = ({ amount }: BranchReviewUsage) => amount.totals.length > 0;

/** The second line of a Tokens cell; nothing when no branch review with measured tokens covered the task. */
export function SharedTokensLine({ task }: { task: Row }) {
  const shared = branchReviewsOf(task);
  return shared && hasTokens(shared) ? <SharedLine tasks={shared.tasks} own="tokens"><span className="inline-flex flex-col"><TaskTokens tokens={shared.tokens} /></span></SharedLine> : null;
}

/** The second line of an Amount cell; nothing when no branch review with an amount covered the task. */
export function SharedAmountLine({ task }: { task: Row }) {
  const shared = branchReviewsOf(task);
  return shared && hasAmount(shared) ? <SharedLine tasks={shared.tasks} own="amount"><TaskAmount amount={shared.amount} stacked /></SharedLine> : null;
}

/** The tokens and the amount of the branch reviews that covered a task, on one labelled line. */
export function BranchReviewTotals({ task }: { task: Row }) {
  const shared = branchReviewsOf(task);
  if (shared === null || !(hasTokens(shared) || hasAmount(shared))) return null;
  return (
    <p data-branch-reviews title={sharedSentence(shared.tasks, 'figures')} className="flex flex-wrap items-baseline gap-x-1.5 text-sm text-fg-muted">
      <span>plus branch reviews, {sharedWithText(shared.tasks)}:</span>
      {hasTokens(shared) ? <TaskTokens tokens={shared.tokens} named /> : null}
      {hasTokens(shared) && hasAmount(shared) ? <span aria-hidden="true">·</span> : null}
      {hasAmount(shared) ? <TaskAmount amount={shared.amount} /> : null}
    </p>
  );
}

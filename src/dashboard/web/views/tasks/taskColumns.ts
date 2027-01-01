// What the Tasks page's rows are sorted by, and the orders its Sort menu offers.
import type { BoundPullRequest, Row } from '../../api/index.ts';
import { amountColumn, type Column, hasRuns, PLANNER_COLUMN, type SortChoice, type TableSort } from '../../shared/index.ts';

export const TASK_STATES = ['in_progress', 'in_review', 'approved', 'failed', 'done', 'abandoned'] as const;

const stateRank = (r: Row) => {
  const at = TASK_STATES.indexOf(String(r['state'] ?? '') as (typeof TASK_STATES)[number]);
  return at === -1 ? TASK_STATES.length : at;
};

const RUNS_COUNTED =
  "the task's own agent runs and every review that covered it. A review covering several tasks is counted in each of them, so their totals add up to more than was used. What the planner used is in no task: it stands with its conversation.";

/** The titles of these two say what the figures on a row count. */
export const TOKENS_COLUMN: Column = {
  key: 'tokens',
  header: 'Tokens',
  title: `Tokens of every kind, summed over ${RUNS_COUNTED}`,
  sortValue: (r) => (hasRuns(r['tokens']) ? r['tokens'].total : null),
  emptyLast: true,
};
export const AMOUNT_COLUMN: Column = amountColumn({ title: `What the tokens of the same runs as under Tokens come to at the vendors' list prices, per currency: ${RUNS_COUNTED}` });

/** A task that holds nothing for a sort stands last in both directions. */
export const TASK_COLUMNS: Column[] = [
  { key: 'state', header: 'State', sortValue: stateRank },
  { key: 'title', header: 'Title' },
  { ...PLANNER_COLUMN, emptyLast: true },
  { key: 'pull_request', header: 'Pull request', sortValue: (r) => (r['pull_request'] as BoundPullRequest | null | undefined)?.number, emptyLast: true },
  { key: 'kind', header: 'Kind', emptyLast: true },
  { key: 'issue_title', header: 'Issue', emptyLast: true },
  { key: 'branch', header: 'Branch', emptyLast: true },
  { key: 'last_check', header: 'Last check', emptyLast: true },
  { key: 'agent_runs', header: 'Agent runs' },
  TOKENS_COLUMN,
  AMOUNT_COLUMN,
  { key: 'updated_at', header: 'Updated' },
];

export const TASK_DEFAULT_SORT: TableSort = { key: 'updated_at', desc: true };

/** The Sort menu's choices, the default first. */
export const TASK_SORTS: readonly [SortChoice, ...SortChoice[]] = [
  { name: 'Recently updated', sort: TASK_DEFAULT_SORT },
  { name: 'Least recently updated', sort: { key: 'updated_at', desc: false } },
  { name: 'Title, A to Z', sort: { key: 'title', desc: false } },
  { name: 'Title, Z to A', sort: { key: 'title', desc: true } },
  { name: 'State', sort: { key: 'state', desc: false } },
  { name: 'Planner', sort: { key: 'planner', desc: false } },
  { name: 'Highest pull request number', sort: { key: 'pull_request', desc: true } },
  { name: 'Lowest pull request number', sort: { key: 'pull_request', desc: false } },
  { name: 'Kind', sort: { key: 'kind', desc: false } },
  { name: 'Issue', sort: { key: 'issue_title', desc: false } },
  { name: 'Branch', sort: { key: 'branch', desc: false } },
  { name: 'Last check', sort: { key: 'last_check', desc: false } },
  { name: 'Most agent runs', sort: { key: 'agent_runs', desc: true } },
  { name: 'Fewest agent runs', sort: { key: 'agent_runs', desc: false } },
  { name: 'Most tokens', sort: { key: 'tokens', desc: true } },
  { name: 'Fewest tokens', sort: { key: 'tokens', desc: false } },
  { name: 'Highest amount', sort: { key: 'amount', desc: true } },
  { name: 'Lowest amount', sort: { key: 'amount', desc: false } },
];

/** The sort the address names, or the default when it names nothing a task is sorted by. */
export const knownSort = (sort: TableSort) => (TASK_COLUMNS.some(({ key }) => key === sort.key) ? sort : TASK_DEFAULT_SORT);

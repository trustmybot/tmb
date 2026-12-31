// The statistics of the Insights page's Cost section: what tasks, merged pull requests and rework
// cost. An amount rests on the runs that have one, as usageAmountOf counts them, and is never estimated.
import type { AmountSum, CostShare, PullRequestCosts, ReworkCosts, TaskCostGroup, TaskCostGrouping, TaskCosts, UsageAmount } from "../answers/index.ts";
import { type HeldAmount, taskAmountOf } from "./amounts.ts";
import { amountShareOf, amountSummary, type AmountUse, byNameNoneLast, DEFAULT_LABEL_GROUP, isPriced, labelGroupOf, summaryOf, sumOf, usageAmountOf, useOfRun, type LabelledIssue } from "./insights.ts";

/** A run as the cost read counts it: `taskId` its own task's, null for a review of a whole pull request or a run of no task; `tokens` those its models used, null when not measured. */
export type CostRun = {
  startedAt: string;
  model: string | null;
  taskId: string | null;
  tokens: number | null;
  amount: HeldAmount;
};

export const usesOf = (runs: readonly CostRun[]): AmountUse[] => runs.map((run) => useOfRun(run.amount));
const runTokens = (runs: readonly CostRun[]) => sumOf(runs.map((run) => run.tokens));
const isWhollyPriced = (amount: HeldAmount) => isPriced(amount) && !amount.partial;
/** The one total of runs that are each wholly priced, null when any is not. */
export const wholeAmount = (runs: readonly CostRun[]): AmountSum | null => (runs.length > 0 && runs.every((run) => isWhollyPriced(run.amount)) ? taskAmountOf(runs.map((run) => run.amount)) : null);

/** How the amount per task is grouped. */
export const TASK_COST_GROUPINGS = ["type", "area", "model"] as const satisfies readonly TaskCostGrouping[];

export type CostTask = { id: string; issueId: string };

/** What tasks cost, `runs` being every own run of each. By model, a task's amount is its runs' by that model. */
export function taskCostsOf(tasks: readonly CostTask[], runs: ReadonlyMap<string, readonly CostRun[]>, issues: ReadonlyMap<string, LabelledIssue>): TaskCosts {
  const held = tasks.map((task) => {
    const own = runs.get(task.id) ?? [];
    return { issue: issues.get(task.issueId), runs: own, whole: wholeAmount(own) !== null };
  });
  type Held = (typeof held)[number];
  const areasOf = (issue: LabelledIssue | undefined) => [...new Set((issue?.labels ?? []).filter((label) => labelGroupOf(label) === DEFAULT_LABEL_GROUP))];
  const orNone = (names: readonly string[]): Array<string | null> => (names.length === 0 ? [null] : [...names]);
  const partsOf: Record<TaskCostGrouping, (of: Held) => Array<{ name: string | null; runs: readonly CostRun[] }>> = {
    type: ({ issue, runs }) => [{ name: issue?.type ?? null, runs }],
    area: ({ issue, runs }) => orNone(areasOf(issue)).map((name) => ({ name, runs })),
    model: ({ runs }) => [...Map.groupBy(runs, (run) => run.model)].map(([name, own]) => ({ name, runs: own })),
  };
  const groupsBy = (grouping: TaskCostGrouping): TaskCostGroup[] =>
    [...Map.groupBy(held.flatMap((of) => partsOf[grouping](of).map((part) => ({ ...part, whole: of.whole }))), ({ name }) => name)]
      .map(([name, parts]) => ({
        name,
        tokens: summaryOf(parts.filter(({ whole }) => whole).map((part) => runTokens(part.runs) ?? 0), parts.filter(({ whole }) => !whole).length),
        amount: amountSummary(parts.map((part) => (part.whole ? wholeAmount(part.runs) : null)), usesOf(parts.flatMap((part) => part.runs))),
      }))
      .sort((a, b) => byNameNoneLast(a.name, b.name));
  const priced = held.filter(({ whole }) => whole);
  const byGrouping = <T>(of: (grouping: TaskCostGrouping) => T) => Object.fromEntries(TASK_COST_GROUPINGS.map((grouping) => [grouping, of(grouping)])) as Record<TaskCostGrouping, T>;
  return {
    amount: usageAmountOf(usesOf(held.flatMap((of) => of.runs))),
    priced: priced.length,
    notPriced: held.length - priced.length,
    groups: byGrouping(groupsBy),
    several: byGrouping((grouping) => priced.filter((of) => partsOf[grouping](of).length > 1).length),
  };
}

/** A pull request merged at `mergedAt`, on the local day `mergedOn`, and the tasks that belong to it; `name` is its title, its url until that is read. */
export type MergedPullRequest = { id: string; url: string; name: string; mergedAt: string; mergedOn: string; taskIds: readonly string[] };

export function pullRequestCostsOf(merged: readonly MergedPullRequest[], runs: ReadonlyMap<string, readonly CostRun[]>, notInPullRequest: number): PullRequestCosts {
  const held = merged.map(({ taskIds, mergedAt: _, ...pull }) => ({ pull, tasks: taskIds.length, runs: taskIds.flatMap((id) => runs.get(id) ?? []) }));
  const withRuns = held.filter((of) => of.runs.length > 0);
  return {
    amount: amountSummary(withRuns.map((of) => wholeAmount(of.runs)), usesOf(withRuns.flatMap((of) => of.runs))),
    pullRequests: withRuns
      .filter((of) => wholeAmount(of.runs) !== null)
      .map(({ pull, tasks, runs: own }) => ({ ...pull, tasks, amount: usageAmountOf(usesOf(own)) }))
      .sort((a, b) => b.mergedOn.localeCompare(a.mergedOn) || b.id.localeCompare(a.id)),
    withoutRuns: held.length - withRuns.length,
    notInPullRequest,
  };
}

/** When a task first went back to work after a close, and first failed a review, each null when it never did. */
export type TaskTurns = { reopenedAt: string | null; failedAt: string | null };

const costShareOf = (runs: readonly CostRun[], whole: UsageAmount): CostShare => {
  const amount = usageAmountOf(usesOf(runs));
  return { amount, share: amountShareOf(amount, whole), totalTokens: runTokens(runs) };
};

export function reworkCostsOf(runs: readonly CostRun[], turns: ReadonlyMap<string, TaskTurns>): ReworkCosts {
  const ofTasks = runs.filter((run) => run.taskId !== null);
  const isRework = ({ taskId, startedAt }: CostRun) => {
    const { reopenedAt = null, failedAt = null } = turns.get(taskId!) ?? {};
    return [reopenedAt, failedAt].some((at) => at !== null && startedAt > at);
  };
  const amount = usageAmountOf(usesOf(ofTasks));
  return {
    amount,
    firstAttempt: costShareOf(ofTasks.filter((run) => !isRework(run)), amount),
    rework: costShareOf(ofTasks.filter(isRework), amount),
    withoutTask: runs.length - ofTasks.length,
  };
}

// The statistics of the Insights page's Cost section: what tokens, tasks, merged pull requests, rework and
// roles cost. An amount rests on the runs that have one, as usageAmountOf counts them, and is never estimated.
import type { AmountSum, CostShare, ModelCost, PullRequestCosts, ReworkCosts, RoleCost, RoleCosts, TaskCostGroup, TaskCostGrouping, TaskCosts, UsageAmount } from "../answers/index.ts";
import { type HeldAmount, taskAmountOf } from "./amounts.ts";
import { amountShareOf, amountSummary, type AmountUse, byNameNoneLast, DEFAULT_LABEL_GROUP, inOneCurrency, isPriced, labelGroupOf, type RoleUse, summaryOf, sumOf, usageAmountOf, useOfRun, type LabelledIssue } from "./insights.ts";

/** How many tokens the cost of a model is given for. */
export const COST_TOKENS = 1_000_000;
/** The role main sessions count under: the planner runs in them. */
export const MAIN_SESSION_ROLE = "planner";

/** A run as the cost read counts it: `taskId` its own task's, null for a review of a whole pull request or a run of no task; `usage` its tokens and amount by the model that used them, null when not measured. */
export type CostRun = {
  startedAt: string;
  role: string;
  model: string | null;
  taskId: string | null;
  usage: Array<{ model: string; tokens: number; amount: HeldAmount }> | null;
  amount: HeldAmount;
};

export const usesOf = (runs: readonly CostRun[]): AmountUse[] => runs.map((run) => useOfRun(run.amount));
const tokensOfRun = (run: CostRun): number | null => (run.usage === null ? null : run.usage.reduce((sum, { tokens }) => sum + tokens, 0));
const runTokens = (runs: readonly CostRun[]) => sumOf(runs.map(tokensOfRun)) ?? 0;
const isWhollyPriced = (amount: HeldAmount) => isPriced(amount) && !amount.partial;
/** The one total of runs that are each wholly priced, null when any is not. */
export const wholeAmount = (runs: readonly CostRun[]): AmountSum | null => (runs.length > 0 && runs.every((run) => isWhollyPriced(run.amount)) ? taskAmountOf(runs.map((run) => run.amount)) : null);

export function modelCostsOf(runs: readonly CostRun[]): ModelCost[] {
  const uses = runs.flatMap((run): Array<{ model: string | null; tokens: number; amount: HeldAmount }> => {
    if (run.usage === null || run.usage.length === 0) return [{ model: run.model, tokens: 0, amount: run.amount }];
    return [...Map.groupBy(run.usage, ({ model }) => model)].map(([model, held]) => ({ model, tokens: held.reduce((sum, { tokens }) => sum + tokens, 0), amount: held[0]!.amount }));
  });
  return [...Map.groupBy(uses, ({ model }) => model)]
    .map(([model, held]) => {
      const whole = held.filter(({ amount }) => isWhollyPriced(amount));
      const priced = taskAmountOf(whole.map(({ amount }) => amount));
      const pricedTokens = whole.reduce((sum, { tokens }) => sum + tokens, 0);
      return {
        model,
        perMillion: inOneCurrency(priced) && pricedTokens > 0 ? (priced.totals[0]!.low / pricedTokens) * COST_TOKENS : null,
        pricedTokens,
        amount: usageAmountOf(held.map(({ amount }) => useOfRun(amount))),
        partly: held.filter(({ amount }) => isPriced(amount) && amount.partial).length,
      };
    })
    .sort((a, b) => byNameNoneLast(a.model, b.model));
}

/** How the amount per task is grouped. */
export const TASK_COST_GROUPINGS = ["type", "area", "model"] as const satisfies readonly TaskCostGrouping[];

export type CostTask = { id: string; title: string; issueId: string };

/** What tasks cost, `runs` being every own run of each. By model, a task's amount is its runs' by that model. */
export function taskCostsOf(tasks: readonly CostTask[], runs: ReadonlyMap<string, readonly CostRun[]>, issues: ReadonlyMap<string, LabelledIssue>): TaskCosts {
  const held = tasks.map((task) => {
    const own = runs.get(task.id) ?? [];
    return { task, issue: issues.get(task.issueId), runs: own, whole: wholeAmount(own) !== null };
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
        tokens: summaryOf(parts.filter(({ whole }) => whole).map((part) => runTokens(part.runs)), parts.filter(({ whole }) => !whole).length),
        amount: amountSummary(parts.map((part) => (part.whole ? wholeAmount(part.runs) : null)), usesOf(parts.flatMap((part) => part.runs))),
      }))
      .sort((a, b) => byNameNoneLast(a.name, b.name));
  const priced = held.filter(({ whole }) => whole);
  const byGrouping = <T>(of: (grouping: TaskCostGrouping) => T) => Object.fromEntries(TASK_COST_GROUPINGS.map((grouping) => [grouping, of(grouping)])) as Record<TaskCostGrouping, T>;
  return {
    amount: usageAmountOf(usesOf(held.flatMap((of) => of.runs))),
    tasks: priced.map(({ task, runs }) => ({ id: task.id, title: task.title, runs: runs.length, totalTokens: runTokens(runs), amount: usageAmountOf(usesOf(runs)) })).sort((a, b) => b.totalTokens - a.totalTokens || a.id.localeCompare(b.id)),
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
  return { amount, share: amountShareOf(amount, whole), totalTokens: sumOf(runs.map(tokensOfRun)) };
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

/** The amount of each role, by name; every main session counts under MAIN_SESSION_ROLE. */
export function roleCostsOf(uses: readonly RoleUse[]): RoleCosts {
  const amount = usageAmountOf(uses);
  const roles = [...Map.groupBy(uses, (use) => (use.session === null ? use.role : MAIN_SESSION_ROLE))].map(([role, held]): RoleCost => {
    const ofRole = usageAmountOf(held);
    const sessions = held.filter((use) => use.session !== null);
    return { role, outputTokens: held.reduce((sum, use) => sum + use.outputTokens, 0), amount: ofRole, share: amountShareOf(ofRole, amount), mainSessions: sessions.length === 0 ? null : usageAmountOf(sessions) };
  });
  return { amount, roles: roles.sort((a, b) => a.role.localeCompare(b.role)) };
}

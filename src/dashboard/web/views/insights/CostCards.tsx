// The Cost section's cards. Each is about money whichever measure the page draws its usage in.
import type { InsightCost, InsightTokens } from '../../api/index.ts';
import { goQuery, useListParams } from '../../shared/index.ts';
import { BarList, BoxPlot, ColumnPanels, ScatterPlot } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { amountPerPullRequest, amountPerTask, COST_BY_CHOICES, costByChange, costByOf, costPerMillion, PRICED_TASK, reworkAmount, roleAmount, taskTokensAmount, usageOverTime } from './cost.ts';
import { shortCount } from './format.ts';
import { InsightCard } from './InsightCard.tsx';
import { LEAST_AMOUNT } from './measure.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { Remarks } from './Section.tsx';

interface Scoped {
  scope: InsightScope;
}

const AMOUNT_SERIES = { key: 'amount', label: 'amount' };
const useCost = (scope: InsightScope) => useInsight<InsightCost>('cost', scope);

export function CostPerMillionCard({ scope }: Scoped) {
  return (
    <InsightCard title="Cost per million tokens" subtitle="What a million tokens of each model really cost" q={useCost(scope)} scope={scope} model={costPerMillion} footer={(m) => <Remarks remarks={m.remarks} />}>
      {(m) => <BarList label={m.label} items={m.items} series={AMOUNT_SERIES} format={m.format} />}
    </InsightCard>
  );
}

export function TaskTokensAmountCard({ scope }: Scoped) {
  return (
    <InsightCard title="Tokens against amount" subtitle="Each point a task, on log axes; press one to open it" q={useCost(scope)} scope={scope} model={taskTokensAmount} footer={(m) => <Remarks remarks={m.remarks} />}>
      {(m) => <ScatterPlot label={m.label} points={m.points} groups={[PRICED_TASK]} xLabel="tokens per task" yLabel="amount per task" xFormat={shortCount} yFormat={m.format} yLeast={LEAST_AMOUNT} />}
    </InsightCard>
  );
}

export function UsageOverTimeCard({ scope }: Scoped) {
  const q = useInsight<InsightTokens>('tokens', scope);
  return (
    <InsightCard title="Tokens and amount over time" subtitle="Tokens above and amount below, on the same dates" q={q} scope={scope} model={(read) => usageOverTime(read, scope.period)} footer={(m) => <Remarks remarks={m.remarks} />}>
      {(m) => <ColumnPanels panels={m.panels} />}
    </InsightCard>
  );
}

export function TaskAmountCard({ scope }: Scoped) {
  const by = costByOf(useListParams());
  return (
    <InsightCard
      title="Amount per task"
      subtitle="Median and spread, on a log axis"
      q={useCost(scope)}
      scope={scope}
      model={(read) => amountPerTask(read, by)}
      controls={<SegmentedControl label="Group tasks by" segments={COST_BY_CHOICES} value={by} onChange={(next) => goQuery(costByChange(next))} />}
      footer={(m) => <Remarks remarks={m.remarks} />}
    >
      {(m) => <BoxPlot label={m.label} rows={m.rows} fewLabel="few tasks" format={m.format} least={LEAST_AMOUNT} />}
    </InsightCard>
  );
}

export function PullRequestAmountCard({ scope }: Scoped) {
  return (
    <InsightCard title="Amount per merged pull request" subtitle="Median and spread, on a log axis" q={useCost(scope)} scope={scope} model={amountPerPullRequest} footer={(m) => <Remarks remarks={m.remarks} />}>
      {(m) => <BoxPlot label={m.label} rows={m.rows} fewLabel="few pull requests" format={m.format} least={LEAST_AMOUNT} />}
    </InsightCard>
  );
}

export function ReworkAmountCard({ scope }: Scoped) {
  return (
    <InsightCard title="What rework costs" subtitle="The amount of rework beside that of first attempts" q={useCost(scope)} scope={scope} model={reworkAmount} footer={(m) => <Remarks remarks={m.remarks} />}>
      {(m) => <BarList label={m.label} items={m.items} series={AMOUNT_SERIES} format={m.format} />}
    </InsightCard>
  );
}

export function RoleAmountCard({ scope }: Scoped) {
  return (
    <InsightCard title="Where the amount goes by role" subtitle="Each role's amount and its share" q={useCost(scope)} scope={scope} model={roleAmount} footer={(m) => <Remarks remarks={m.remarks} />}>
      {(m) => <BarList label={m.label} items={m.items} series={AMOUNT_SERIES} format={m.format} />}
    </InsightCard>
  );
}

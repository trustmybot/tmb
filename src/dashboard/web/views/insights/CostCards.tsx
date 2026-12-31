// The Cost section's cards. Each is about money whichever measure the page draws its usage in.
import type { InsightCost, InsightTokens } from '../../api/index.ts';
import { goQuery, useListParams } from '../../shared/index.ts';
import { BarList, BoxPlot, ColumnPanels } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { amountPerPullRequest, amountPerTask, COST_BY_CHOICES, costByChange, costByOf, reworkAmount, usageOverTime } from './cost.ts';
import { TOO_FEW } from './format.ts';
import { InsightCard } from './InsightCard.tsx';
import { LEAST_AMOUNT } from './measure.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { Remarks } from './Section.tsx';

interface Scoped {
  scope: InsightScope;
}

const AMOUNT_SERIES = { key: 'amount', label: 'amount' };
const useCost = (scope: InsightScope) => useInsight<InsightCost>('cost', scope);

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
      {(m) => <BoxPlot label={m.label} rows={m.rows} fewLabel={TOO_FEW} format={m.format} least={LEAST_AMOUNT} />}
    </InsightCard>
  );
}

export function PullRequestAmountCard({ scope }: Scoped) {
  return (
    <InsightCard title="Amount per merged pull request" subtitle="Median and spread, on a log axis" q={useCost(scope)} scope={scope} model={amountPerPullRequest} footer={(m) => <Remarks remarks={m.remarks} />}>
      {(m) => <BoxPlot label={m.label} rows={m.rows} fewLabel={TOO_FEW} format={m.format} least={LEAST_AMOUNT} />}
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

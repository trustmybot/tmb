import type { InsightOutcomes } from '../../api/index.ts';
import { ColumnChart, StackedBar } from '../../ui/index.ts';
import { InsightCard } from './InsightCard.tsx';
import { outcomesOverTime, stopCauses } from './mappings.ts';
import { type InsightScope, useInsight } from './reads.ts';

export function RunOutcomesCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightOutcomes>('outcomes', scope);
  return (
    <InsightCard title="Runs by outcome" subtitle="Agent runs that ended, finished or stopped, over time" q={q} scope={scope} model={(data) => outcomesOverTime(data, scope.period, scope)}>
      {(m) => <ColumnChart label={m.label} series={m.series} categories={m.categories} />}
    </InsightCard>
  );
}

export function StopCausesCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightOutcomes>('outcomes', scope);
  return (
    <InsightCard title="Stop causes" subtitle="Why stopped runs stopped" q={q} scope={scope} model={(data) => stopCauses(data, scope)}>
      {(m) => <StackedBar label={m.label} segments={m.segments} />}
    </InsightCard>
  );
}

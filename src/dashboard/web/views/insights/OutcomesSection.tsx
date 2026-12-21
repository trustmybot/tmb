import type { InsightOutcomes } from '../../api/index.ts';
import { ColumnChart, StackedBar } from '../../ui/index.ts';
import { InsightCard } from './InsightCard.tsx';
import { outcomesPerDay, stopCauses } from './mappings.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { Section } from './Section.tsx';

export function OutcomesSection({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightOutcomes>('outcomes', scope);
  return (
    <Section id="outcomes" title="Outcomes">
      <InsightCard title="Runs per day by outcome" subtitle="Agent runs that ended each day, finished or stopped" q={q} scope={scope} model={(data) => outcomesPerDay(data, scope.period)}>
        {(m) => <ColumnChart label={m.label} series={m.series} categories={m.categories} />}
      </InsightCard>
      <InsightCard title="Stop causes" subtitle="Why stopped runs stopped" q={q} scope={scope} model={stopCauses}>
        {(m) => <StackedBar label={m.label} segments={m.segments} />}
      </InsightCard>
    </Section>
  );
}

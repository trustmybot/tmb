import type { ReactNode } from 'react';
import type { InsightThroughput } from '../../api/index.ts';
import { ColumnChart } from '../../ui/index.ts';
import { InsightCard } from './InsightCard.tsx';
import { throughputChart } from './mappings.ts';
import { IGNORED_FILTERS } from './filters.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { Section } from './Section.tsx';

export function ThroughputCard({ scope, action }: { scope: InsightScope; action?: ReactNode }) {
  const q = useInsight<InsightThroughput>('throughput', scope);
  return (
    <InsightCard title="Closed tasks per day" subtitle="Tasks that reached done on each day" q={q} scope={scope} ignoredFilters={IGNORED_FILTERS.throughput} model={(data) => throughputChart(data, scope.period)} action={action}>
      {(m) => <ColumnChart label={m.label} series={m.series} categories={m.categories} />}
    </InsightCard>
  );
}

export function ThroughputSection({ scope }: { scope: InsightScope }) {
  return (
    <Section id="throughput" title="Throughput">
      <ThroughputCard scope={scope} />
    </Section>
  );
}

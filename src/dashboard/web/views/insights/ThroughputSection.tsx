import type { ReactNode } from 'react';
import type { InsightRange, InsightThroughput } from '../../api/index.ts';
import { ColumnChart } from '../../ui/index.ts';
import { InsightCard } from './InsightCard.tsx';
import { throughputChart } from './mappings.ts';
import { useInsight } from './reads.ts';
import { Section } from './Section.tsx';

export function ThroughputCard({ range, action }: { range: InsightRange; action?: ReactNode }) {
  const q = useInsight<InsightThroughput>('throughput', range);
  return (
    <InsightCard title="Closed tasks per day" subtitle="Tasks that reached done on each day" q={q} range={range} model={(data) => throughputChart(data, range)} action={action}>
      {(m) => <ColumnChart label={m.label} series={m.series} categories={m.categories} />}
    </InsightCard>
  );
}

export function ThroughputSection({ range }: { range: InsightRange }) {
  return (
    <Section id="throughput" title="Throughput">
      <ThroughputCard range={range} />
    </Section>
  );
}

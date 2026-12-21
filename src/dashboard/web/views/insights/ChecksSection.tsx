import type { InsightChecks, InsightRange } from '../../api/index.ts';
import { BarList } from '../../ui/index.ts';
import { durationWords } from './format.ts';
import { InsightCard } from './InsightCard.tsx';
import { slowestChecks } from './mappings.ts';
import { useInsight } from './reads.ts';
import { Section } from './Section.tsx';

export function ChecksSection({ range }: { range: InsightRange }) {
  const q = useInsight<InsightChecks>('checks', range);
  return (
    <Section id="checks" title="Checks">
      <InsightCard title="Slowest check commands" subtitle="Each check command's p95 time, its p50 marked" q={q} range={range} model={slowestChecks}>
        {(m) => <BarList label={m.label} items={m.items} series={{ key: 'p95', label: 'p95 time' }} valueLabel="p95" format={durationWords} mono />}
      </InsightCard>
    </Section>
  );
}

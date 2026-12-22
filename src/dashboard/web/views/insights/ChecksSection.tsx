import type { InsightChecks } from '../../api/index.ts';
import { BarList } from '../../ui/index.ts';
import { durationWords } from './format.ts';
import { InsightCard } from './InsightCard.tsx';
import { slowestChecks } from './mappings.ts';
import { IGNORED_FILTERS } from './filters.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { Section } from './Section.tsx';

export function ChecksSection({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightChecks>('checks', scope);
  return (
    <Section id="checks" title="Checks">
      <InsightCard title="Slowest check commands" subtitle="Each check command's median time, its 90th percentile marked" q={q} scope={scope} ignoredFilters={IGNORED_FILTERS.checks} model={slowestChecks}>
        {(m) => <BarList label={m.label} items={m.items} series={{ key: 'median', label: 'median time' }} valueLabel="median" format={durationWords} mono />}
      </InsightCard>
    </Section>
  );
}

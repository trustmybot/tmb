import type { InsightChecks } from '../../api/index.ts';
import { BarList } from '../../ui/index.ts';
import { durationWords } from './format.ts';
import { InsightCard } from './InsightCard.tsx';
import { slowestChecks } from './mappings.ts';
import { IGNORED_FILTERS } from './filters.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { More } from './Section.tsx';

export function SlowestChecksCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightChecks>('checks', scope);
  return (
    <InsightCard title="Slowest check commands" subtitle="Each check command's median time, its 90th percentile marked where enough runs give one" q={q} scope={scope} ignoredFilters={IGNORED_FILTERS.checks} model={slowestChecks}>
      {(m) => (
        <>
          <BarList label={m.label} items={m.items} series={{ key: 'median', label: 'median time' }} valueLabel="median" format={durationWords} mono tellApart />
          <More words={m.more} />
        </>
      )}
    </InsightCard>
  );
}

import type { InsightOutcomes } from '../../api/index.ts';
import { StackedBar } from '../../ui/index.ts';
import { InsightCard } from './InsightCard.tsx';
import { stopCauses } from './mappings.ts';
import { type InsightScope, useInsight } from './reads.ts';

export function StopCausesCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightOutcomes>('outcomes', scope);
  return (
    <InsightCard title="Stop causes" subtitle="Why stopped runs stopped" q={q} scope={scope} model={(data) => stopCauses(data, scope)}>
      {(m) => <StackedBar label={m.label} segments={m.segments} />}
    </InsightCard>
  );
}

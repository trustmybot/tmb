import type { InsightTools } from '../../api/index.ts';
import { BarList } from '../../ui/index.ts';
import { InsightCard } from './InsightCard.tsx';
import { toolsChart } from './mappings.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { Section } from './Section.tsx';

export function ToolsSection({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightTools>('tools', scope);
  return (
    <Section id="tools" title="Tools">
      <InsightCard title="Calls per tool" subtitle="Tool calls of agent runs, the most called tools, then the rest as other" q={q} scope={scope} model={toolsChart}>
        {(m) => <BarList label={m.label} items={m.items} series={{ key: 'calls', label: 'calls' }} valueLabel="calls" />}
      </InsightCard>
    </Section>
  );
}

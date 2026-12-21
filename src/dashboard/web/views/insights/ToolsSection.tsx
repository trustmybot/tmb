import type { InsightRange, InsightTools } from '../../api/index.ts';
import { BarList } from '../../ui/index.ts';
import { InsightCard } from './InsightCard.tsx';
import { toolsChart } from './mappings.ts';
import { useInsight } from './reads.ts';
import { Section } from './Section.tsx';

export function ToolsSection({ range }: { range: InsightRange }) {
  const q = useInsight<InsightTools>('tools', range);
  return (
    <Section id="tools" title="Tools">
      <InsightCard title="Calls per tool" subtitle="Tool calls of agent runs, the most called tools, then the rest as other" q={q} range={range} model={toolsChart}>
        {(m) => <BarList label={m.label} items={m.items} series={{ key: 'calls', label: 'calls' }} valueLabel="calls" />}
      </InsightCard>
    </Section>
  );
}

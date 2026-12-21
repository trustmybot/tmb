import type { ReactNode } from 'react';
import type { InsightRange, InsightTokens } from '../../api/index.ts';
import { ColumnChart } from '../../ui/index.ts';
import { exactCount, shortCount } from './format.ts';
import { InsightCard } from './InsightCard.tsx';
import { tokensChart } from './mappings.ts';
import { useInsight } from './reads.ts';
import { Section } from './Section.tsx';

export function TokensCard({ range, action }: { range: InsightRange; action?: ReactNode }) {
  const q = useInsight<InsightTokens>('tokens', range);
  return (
    <InsightCard title="Tokens per day" subtitle="Input and output tokens per day, stacked by model" q={q} range={range} model={(data) => tokensChart(data, range)} action={action}>
      {(m) => <ColumnChart label={m.label} series={m.series} categories={m.categories} format={shortCount} tipFormat={exactCount} />}
    </InsightCard>
  );
}

export function TokensSection({ range }: { range: InsightRange }) {
  return (
    <Section id="tokens" title="Tokens">
      <TokensCard range={range} />
    </Section>
  );
}

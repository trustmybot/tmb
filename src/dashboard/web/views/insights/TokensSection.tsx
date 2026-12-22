import type { ReactNode } from 'react';
import type { InsightTokens } from '../../api/index.ts';
import { ColumnChart } from '../../ui/index.ts';
import { exactCount, shortCount } from './format.ts';
import { InsightCard } from './InsightCard.tsx';
import { tokensChart } from './mappings.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { Section } from './Section.tsx';

export function TokensCard({ scope, action }: { scope: InsightScope; action?: ReactNode }) {
  const q = useInsight<InsightTokens>('tokens', scope);
  return (
    <InsightCard title="Tokens per day" subtitle="Input, output and cache tokens per day, stacked by source and model" q={q} scope={scope} model={(data) => tokensChart(data, scope.period)} action={action}>
      {(m) => <ColumnChart label={m.label} series={m.series} categories={m.categories} format={shortCount} tipFormat={exactCount} />}
    </InsightCard>
  );
}

export function TokensSection({ scope }: { scope: InsightScope }) {
  return (
    <Section id="tokens" title="Tokens">
      <TokensCard scope={scope} />
    </Section>
  );
}

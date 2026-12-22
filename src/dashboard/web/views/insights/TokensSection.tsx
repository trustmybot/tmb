import type { ReactNode } from 'react';
import type { InsightTokens } from '../../api/index.ts';
import { ColumnChart } from '../../ui/index.ts';
import { exactCount, shortCount } from './format.ts';
import { InsightCard } from './InsightCard.tsx';
import { LEAD_TOKEN_MEASURE, TOKEN_MEASURES, type TokenMeasure, tokensChart, type TokensModel } from './mappings.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { Section } from './Section.tsx';

/** The other kinds of tokens beside the lead one, each by its name and total. */
function OtherTokens({ others }: { others: TokensModel['others'] }) {
  return (
    <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs" data-token-measures="">
      {others.map(({ title, value }) => (
        <div key={title} className="inline-flex items-center gap-1.5">
          <dt className="text-fg">{title}</dt>
          <dd className="text-fg-muted tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** One kind of token over time, output tokens unless named, which also shows the other kinds' totals. */
export function TokensCard({ scope, measure = LEAD_TOKEN_MEASURE, action }: { scope: InsightScope; measure?: TokenMeasure; action?: ReactNode }) {
  const q = useInsight<InsightTokens>('tokens', scope);
  const { title } = TOKEN_MEASURES.find((t) => t.measure === measure)!;
  return (
    <InsightCard
      title={title}
      subtitle={`${title} over time, stacked by source and model`}
      q={q}
      scope={scope}
      model={(data) => tokensChart(data, scope.period, measure)}
      action={action}
      footer={measure === LEAD_TOKEN_MEASURE ? (m) => <OtherTokens others={m.others} /> : undefined}
    >
      {(m) => <ColumnChart label={m.label} series={m.series} categories={m.categories} format={shortCount} tipFormat={exactCount} everySeries />}
    </InsightCard>
  );
}

export function TokensSection({ scope }: { scope: InsightScope }) {
  return (
    <Section id="tokens" title="Tokens">
      {TOKEN_MEASURES.map(({ measure }) => (
        <TokensCard key={measure} scope={scope} measure={measure} />
      ))}
    </Section>
  );
}

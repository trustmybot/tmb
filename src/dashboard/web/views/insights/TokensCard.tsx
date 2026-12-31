import type { ReactNode } from 'react';
import type { InsightTokens } from '../../api/index.ts';
import { ColumnChart } from '../../ui/index.ts';
import { exactCount, shortCount } from './format.ts';
import { InsightCard } from './InsightCard.tsx';
import { tokensChart, type TokensModel } from './mappings.ts';
import { type InsightScope, useInsight } from './reads.ts';

/** The other kinds of tokens beside the output ones, each by its name and total. */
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

/** The output tokens over time, with the other kinds' totals. */
export function TokensCard({ scope, action }: { scope: InsightScope; action?: ReactNode }) {
  const q = useInsight<InsightTokens>('tokens', scope);
  return (
    <InsightCard title="Output tokens" subtitle="Output tokens over time" q={q} scope={scope} model={(data) => tokensChart(data, scope.period)} action={action} footer={(m) => m.others.length > 0 && <OtherTokens others={m.others} />}>
      {(m) => <ColumnChart label={m.label} series={m.series} categories={m.categories} format={shortCount} tipFormat={exactCount} />}
    </InsightCard>
  );
}

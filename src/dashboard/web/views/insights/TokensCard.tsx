import type { ReactNode } from 'react';
import type { InsightTokens } from '../../api/index.ts';
import { goQuery, useListParams } from '../../shared/index.ts';
import { ColumnChart } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { InsightCard } from './InsightCard.tsx';
import { byMeasure } from './measure.ts';
import { LEAD_TOKEN_MEASURE, TOKENS_FIGURE_CHOICES, type TokensFigure, tokensFigureChange, tokensFigureChart, tokensFigureOf, tokensFigureTitle, type TokensModel } from './mappings.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { Remarks } from './Section.tsx';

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

/** A figure of the tokens over time, output tokens unless named, which also shows the other kinds' totals; or the amount, which covers every kind. */
export function TokensCard({ scope, measure = LEAD_TOKEN_MEASURE, controls, action }: { scope: InsightScope; measure?: TokensFigure; controls?: ReactNode; action?: ReactNode }) {
  const q = useInsight<InsightTokens>('tokens', scope);
  const title = byMeasure(scope.measure, { tokens: tokensFigureTitle(measure), amount: 'Amount' });
  return (
    <InsightCard
      title={title}
      subtitle={`${title} over time`}
      q={q}
      scope={scope}
      model={(data) => tokensFigureChart(data, scope.period, measure, scope.measure)}
      controls={controls}
      action={action}
      footer={(m) => (
        <>
          {(measure === LEAD_TOKEN_MEASURE || measure === 'total') && m.others.length > 0 && <OtherTokens others={m.others} />}
          <Remarks remarks={m.remarks} />
        </>
      )}
    >
      {(m) => <ColumnChart label={m.label} series={m.series} categories={m.categories} format={m.view.format} tipFormat={m.view.exact} fractionalTicks={m.view.measure === 'amount' || measure === 'cacheShare'} />}
    </InsightCard>
  );
}

/** The Tokens card with the figure it draws chosen on it; an amount covers every kind of token, so it has no such choice. */
export function SwitchedTokensCard({ scope }: { scope: InsightScope }) {
  const figure = tokensFigureOf(useListParams());
  if (scope.measure === 'amount') return <TokensCard scope={scope} />;
  return <TokensCard scope={scope} measure={figure} controls={<SegmentedControl label="Tokens card shows" segments={TOKENS_FIGURE_CHOICES} value={figure} onChange={(next) => goQuery(tokensFigureChange(next))} />} />;
}

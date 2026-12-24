import type { InsightSummary } from '../../api/index.ts';
import { ColourMark, KpiTile, periodColour } from '../../ui/index.ts';
import { ChangeWords } from './ComparePeriods.tsx';
import { IGNORED_FILTERS } from './filters.ts';
import { InsightCard } from './InsightCard.tsx';
import { type InsightScope, useInsight } from './reads.ts';
import { type SummaryModel, summaryTiles } from './summary.ts';

export const SummaryTiles = ({ tiles }: Pick<SummaryModel, 'tiles'>) => (
  <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3" data-summary-tiles="">
    {tiles.map(({ key, change, before, later, ...tile }) => (
      <KpiTile key={key} {...tile} change={
          change && (
            <>
              <ChangeWords change={change} />
              {before && <span className="block text-fg-muted tabular-nums"><ColourMark colour={periodColour(0)} />{before}</span>}
              {later.map((period) => (
                <span key={period.place} data-later-period={period.place + 1} className="mt-1 block border-t border-(--tmb-line) pt-1">
                  <span className="block text-fg tabular-nums"><ColourMark colour={periodColour(period.place)} />{period.words}</span>
                  <ChangeWords change={period.change} place={period.place} />
                </span>
              ))}
            </>
          )
        } />
    ))}
  </div>
);

export function HeadlinesCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightSummary>('summary', scope);
  return (
    <InsightCard title="Headline measures" subtitle="What the period came to" q={q} scope={scope} ignoredFilters={IGNORED_FILTERS.summary} model={(read) => summaryTiles(read, scope.measure)}>
      {(m) => <SummaryTiles tiles={m.tiles} />}
    </InsightCard>
  );
}

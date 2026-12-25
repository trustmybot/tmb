import type { InsightHosts } from '../../api/index.ts';
import { BoxPlot, RateTile } from '../../ui/index.ts';
import { IGNORED_FILTERS } from './filters.ts';
import { hostBoxes, hostPassRates, hostShares } from './hosts.ts';
import { TOO_FEW } from './format.ts';
import { InsightCard } from './InsightCard.tsx';
import { FIRST_CHECK_WORDS } from './mappings.ts';
import { BOX_AXES, RoleShares, Sections, Wide } from './ModelCards.tsx';
import { type RunMeasure, usageOfRun } from './models.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { Remarks } from './Section.tsx';

const useHosts = (scope: InsightScope) => useInsight<InsightHosts>('hosts', scope);

export function HostShareCard({ scope }: { scope: InsightScope }) {
  return (
    <Wide>
      <InsightCard title="Share of runs by host" subtitle="Which hosts the agent runs were on, each role apart" q={useHosts(scope)} scope={scope} model={(read) => hostShares(read, scope)}>
        {(m) => <RoleShares roles={m.roles} />}
      </InsightCard>
    </Wide>
  );
}

const BOX_CARDS: Record<RunMeasure, { title: string; subtitle: string }> = {
  outputTokens: { title: 'Output tokens per run by host', subtitle: 'The median and the middle half of the runs, on a log axis' },
  amount: { title: 'Amount per run by host', subtitle: 'The median and the middle half of the priced runs, on a log axis' },
  durationMs: { title: 'Run time by host', subtitle: 'The median and the middle half of the runs, on a log axis' },
};

export function HostBoxCard({ scope, measure }: { scope: InsightScope; measure: RunMeasure }) {
  const { title, subtitle } = BOX_CARDS[measure];
  return (
    <InsightCard title={title} subtitle={subtitle} q={useHosts(scope)} scope={scope} model={(read) => hostBoxes(read, measure)}>
      {(m) => <Sections sections={m.sections}>{(section) => <BoxPlot label={`${title}, ${section.title}. ${m.label}`} rows={section.rows} fewLabel={TOO_FEW} format={m.format} tipFormat={m.exact} {...BOX_AXES[measure]} />}</Sections>}
    </InsightCard>
  );
}

/** The spread of what a run used, in the measure drawn. */
export const HostUsageCard = ({ scope }: { scope: InsightScope }) => <HostBoxCard scope={scope} measure={usageOfRun(scope.measure)} />;

export function HostPassRateCard({ scope }: { scope: InsightScope }) {
  return (
    <InsightCard title="First-time pass rate by host" subtitle="Tasks whose first check run passed, by their worker's host" q={useHosts(scope)} scope={scope} ignoredFilters={IGNORED_FILTERS.hostFirstChecks} model={hostPassRates} footer={(m) => <Remarks remarks={m.remarks} />}>
      {(m) => (
        <div role="group" aria-label={m.label} className="grid min-w-0 gap-3 sm:grid-cols-2">
          {m.tiles.map(({ key, ...tile }) => (
            <RateTile key={key} of={FIRST_CHECK_WORDS.of} did={FIRST_CHECK_WORDS.did} {...tile} />
          ))}
        </div>
      )}
    </InsightCard>
  );
}

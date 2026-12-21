import { useEffect } from 'react';
import { useHashParam } from '../../shared/index.ts';
import { ChecksSection } from './ChecksSection.tsx';
import { InsightFilters } from './InsightFilters.tsx';
import { OutcomesSection } from './OutcomesSection.tsx';
import { periodWords } from './period.ts';
import { PeriodControl } from './PeriodControl.tsx';
import { QualitySection } from './QualitySection.tsx';
import { SECTION_PARAM, useInsightScope } from './reads.ts';
import { sectionId } from './Section.tsx';
import { ThroughputSection } from './ThroughputSection.tsx';
import { TimeSection } from './TimeSection.tsx';
import { TokensSection } from './TokensSection.tsx';
import { ToolsSection } from './ToolsSection.tsx';

export function InsightsView() {
  const scope = useInsightScope();
  const section = useHashParam(SECTION_PARAM);
  useEffect(() => {
    if (section) document.getElementById(sectionId(section))?.scrollIntoView?.({ block: 'start' });
  }, [section]);
  return (
    <div className="min-w-0 space-y-8">
      <div className="space-y-3">
        <PeriodControl scope={scope} />
        <InsightFilters scope={scope} />
        <p className="text-sm text-fg-muted" data-period-line="">
          {periodWords(scope.period, scope.today)}, by the day in your time zone.
        </p>
      </div>
      <TokensSection scope={scope} />
      <TimeSection scope={scope} />
      <QualitySection scope={scope} />
      <ThroughputSection scope={scope} />
      <ToolsSection scope={scope} />
      <OutcomesSection scope={scope} />
      <ChecksSection scope={scope} />
    </div>
  );
}

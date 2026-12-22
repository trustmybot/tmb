import { useEffect } from 'react';
import { goQuery, useHashParam, useListParams } from '../../shared/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { baselineOf, MODE_CHOICES, modeChanges, modeOf } from './compare.ts';
import { ChecksSection } from './ChecksSection.tsx';
import { ComparePickers, CompareResults } from './ComparePeriods.tsx';
import { FlowSection } from './FlowSection.tsx';
import { GranularityControl } from './GranularityControl.tsx';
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
  const params = useListParams();
  const mode = modeOf(params);
  const period1 = baselineOf(params, scope.today);
  const section = useHashParam(SECTION_PARAM);
  useEffect(() => {
    if (section) document.getElementById(sectionId(section))?.scrollIntoView?.({ block: 'start' });
  }, [section]);
  return (
    <div className="min-w-0 space-y-8">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <SegmentedControl label="Mode" segments={MODE_CHOICES} value={mode} onChange={(next) => goQuery(modeChanges(next))} />
          {mode === 'single' && <PeriodControl period={scope.period} today={scope.today} />}
          <GranularityControl scope={scope} />
        </div>
        {mode === 'compare' && <ComparePickers scope={scope} period1={period1} />}
        <InsightFilters scope={scope} />
        <p className="text-sm text-fg-muted" data-period-line="">
          {mode === 'compare' ? `The sections below show Period 2: ${periodWords(scope.period, scope.today).replace(/^\w/, (c) => c.toLowerCase())}` : periodWords(scope.period, scope.today)}, days in your time zone and weeks from Monday.
        </p>
      </div>
      {mode === 'compare' && <CompareResults scope={scope} period1={period1} />}
      <TokensSection scope={scope} />
      <TimeSection scope={scope} />
      <ThroughputSection scope={scope} />
      <ToolsSection scope={scope} />
      <OutcomesSection scope={scope} />
      <QualitySection scope={scope} />
      <FlowSection scope={scope} />
      <ChecksSection scope={scope} />
    </div>
  );
}

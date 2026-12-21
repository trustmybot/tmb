import { useEffect } from 'react';
import { useHashParam } from '../../shared/index.ts';
import { ChecksSection } from './ChecksSection.tsx';
import { OutcomesSection } from './OutcomesSection.tsx';
import { QualitySection } from './QualitySection.tsx';
import { RangeControl } from './RangeControl.tsx';
import { SECTION_PARAM, useRange } from './reads.ts';
import { sectionId } from './Section.tsx';
import { ThroughputSection } from './ThroughputSection.tsx';
import { TimeSection } from './TimeSection.tsx';
import { TokensSection } from './TokensSection.tsx';
import { ToolsSection } from './ToolsSection.tsx';

export function InsightsView() {
  const range = useRange();
  const section = useHashParam(SECTION_PARAM);
  useEffect(() => {
    if (section) document.getElementById(sectionId(section))?.scrollIntoView?.({ block: 'start' });
  }, [section]);
  return (
    <div className="min-w-0 space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-fg-muted">The last {range} days, by the day in your time zone.</p>
        <RangeControl range={range} />
      </div>
      <TokensSection range={range} />
      <TimeSection range={range} />
      <QualitySection range={range} />
      <ThroughputSection range={range} />
      <ToolsSection range={range} />
      <OutcomesSection range={range} />
      <ChecksSection range={range} />
    </div>
  );
}

// The two Insights charts the Overview shows small, over the default range, each linking to its section.
import { pageHref } from '../../shared/index.ts';
import { DEFAULT_RANGE, RANGE_PARAM, SECTION_PARAM } from './reads.ts';
import { ThroughputCard } from './ThroughputSection.tsx';
import { TokensCard } from './TokensSection.tsx';

const sectionLink = (section: string, text: string) => (
  <a href={pageHref('insights', { [RANGE_PARAM]: String(DEFAULT_RANGE), [SECTION_PARAM]: section })} className="tmb-link" data-insights-link={section}>
    {text}
  </a>
);

export function OverviewCharts() {
  return (
    <div data-overview-charts="" className="grid min-w-0 items-start gap-6 md:grid-cols-2">
      <TokensCard range={DEFAULT_RANGE} action={sectionLink('tokens', 'Open Tokens in Insights')} />
      <ThroughputCard range={DEFAULT_RANGE} action={sectionLink('throughput', 'Open Throughput in Insights')} />
    </div>
  );
}

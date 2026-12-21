// The two Insights charts the Overview shows small, over the default period and no filters, each linking to its section.
import { pageHref } from '../../shared/index.ts';
import { DAYS_PARAM, DEFAULT_PRESET } from './period.ts';
import { defaultScope, SECTION_PARAM } from './reads.ts';
import { ThroughputCard } from './ThroughputSection.tsx';
import { TokensCard } from './TokensSection.tsx';

const sectionLink = (section: string, text: string) => (
  <a href={pageHref('insights', { [DAYS_PARAM]: DEFAULT_PRESET, [SECTION_PARAM]: section })} className="tmb-link" data-insights-link={section}>
    {text}
  </a>
);

export function OverviewCharts() {
  const scope = defaultScope();
  return (
    <div data-overview-charts="" className="grid min-w-0 items-start gap-6 md:grid-cols-2">
      <TokensCard scope={scope} action={sectionLink('tokens', 'Open Tokens in Insights')} />
      <ThroughputCard scope={scope} action={sectionLink('throughput', 'Open Throughput in Insights')} />
    </div>
  );
}

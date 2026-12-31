// The two Insights charts the Overview shows small, over the default period and no filters, each linking to its card there.
import { pageHref } from '../../shared/index.ts';
import { CardPlace } from '../../ui/index.ts';
import { DAYS_PARAM, DEFAULT_PRESET } from './period.ts';
import { defaultScope, SECTION_PARAM } from './reads.ts';
import { type InsightCardKey, sectionOfCard, sectionPath } from './sections.ts';
import { ThroughputCard } from './ThroughputCard.tsx';
import { TokensCard } from './TokensCard.tsx';

const cardLink = (card: InsightCardKey, text: string) => (
  <a href={pageHref(sectionPath(sectionOfCard(card).key), { [DAYS_PARAM]: DEFAULT_PRESET, [SECTION_PARAM]: card })} className="tmb-link" data-insights-link={card}>
    {text}
  </a>
);

export function OverviewCharts() {
  const scope = defaultScope();
  return (
    <CardPlace side="left" data-overview-charts="">
      <TokensCard scope={scope} action={cardLink('usage-over-time', 'Open Tokens in Insights')} />
      <ThroughputCard scope={scope} action={cardLink('closed-tasks', 'Open Closed Tasks in Insights')} />
    </CardPlace>
  );
}

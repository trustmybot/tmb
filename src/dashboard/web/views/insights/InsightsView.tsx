import { notifyManager, useIsFetching, useQueryClient } from '@tanstack/react-query';
import { type ComponentType, useEffect, useRef } from 'react';
import type { InsightSignals } from '../../api/index.ts';
import { queryHref, useHashParam } from '../../shared/index.ts';
import { CardColumns, cardSides } from '../../ui/index.ts';
import { SlowestChecksCard } from './ChecksCard.tsx';
import { CompareResults } from './ComparePeriods.tsx';
import { BacklogCard, BurnUpCard, LeadTimeCard, StatusTodayCard, WaitingCard } from './FlowCards.tsx';
import { PullRequestAmountCard, ReworkAmountCard, TaskAmountCard, UsageOverTimeCard } from './CostCards.tsx';
import { PivotCard, PivotMenu } from './ExploreCards.tsx';
import { InsightFilters } from './InsightFilters.tsx';
import { InsightSectionNav } from './InsightSectionNav.tsx';
import { StopCausesCard } from './OutcomeCards.tsx';
import { MeasureMenu } from './MeasureMenu.tsx';
import { MAX_PERIODS, modeChanges, periodWords } from './period.ts';
import { PeriodMenu } from './PeriodMenu.tsx';
import { ExpensiveTasksCard, FailingChecksCard, FirstChecksCard, StoppedRunsCard } from './QualityCards.tsx';
import { RemoteFailuresCard } from './RemoteFailuresCard.tsx';
import { ReopenCausesCard, RerunTasksCard, ReviewFailuresCard, ReworkRatesCard } from './ReworkCards.tsx';
import { type InsightScope, SECTION_PARAM, useInsight, useInsightScope } from './reads.ts';
import { CARD_SIDES, CardAnchor, scrollToCard, Section } from './Section.tsx';
import { type InsightCardKey, type InsightSection, type InsightSectionKey, linkedCard, openSection, sectionOfCard } from './sections.ts';
import { SignalsCard } from './SignalsCard.tsx';
import { splitSpanWords } from './signals.ts';
import { type Split, splitWords } from './split.ts';
import { ThroughputCard } from './ThroughputCard.tsx';

type ScopedCard = ComponentType<{ scope: InsightScope }>;

const CARDS: Readonly<Record<Exclude<InsightCardKey, 'signals' | 'compare-periods'>, ScopedCard>> = {
  'expensive-tasks': ExpensiveTasksCard,
  'usage-over-time': UsageOverTimeCard,
  'amount-per-task': TaskAmountCard,
  'amount-per-pull-request': PullRequestAmountCard,
  'rework-amount': ReworkAmountCard,
  'first-checks': FirstChecksCard,
  'rework-rates': ReworkRatesCard,
  'remote-failures': RemoteFailuresCard,
  'reopen-causes': ReopenCausesCard,
  'rerun-tasks': RerunTasksCard,
  'review-failures': ReviewFailuresCard,
  'failing-checks': FailingChecksCard,
  'stop-causes': StopCausesCard,
  'stopped-runs': StoppedRunsCard,
  'closed-tasks': ThroughputCard,
  backlog: BacklogCard,
  'status-today': StatusTodayCard,
  'burn-up': BurnUpCard,
  'slowest-checks': SlowestChecksCard,
  'lead-time': LeadTimeCard,
  waiting: WaitingCard,
  pivot: PivotCard,
};

/** The controls that a section's cards use beside the period and the filters. */
const controlsOf = (section: InsightSectionKey, { compared }: InsightScope) => ({
  measure: section === 'summary' && compared.length > 0,
  granularity: section === 'cost' || section === 'flow' || (section === 'summary' && compared.length > 0),
});

const SCROLL_KEYS = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '];

/** Brings the linked card into view, and again as the cards above it load and grow, until every read has answered once or the reader scrolls. Mounted for one visit to one card, so that a visit cut short leaves nothing to the next. It stands after the cards, whose reads start in their own effects: before them, it would find none to wait for. An address change can reach `card` a render before the section that holds it opens. Apart from the view, as the fetches it follows include the poll every two seconds, which would draw every card again. */
function ScrollToCard({ card, open }: { card: InsightCardKey; open: InsightSection }) {
  const client = useQueryClient();
  const fetching = useIsFetching();
  const finished = useRef(false);
  useEffect(() => {
    const stopping = new AbortController();
    const heard = { passive: true, capture: true, signal: stopping.signal };
    const leave = () => void (finished.current = true);
    // A press may take hold of the scroll bar.
    for (const input of ['wheel', 'touchmove', 'pointerdown']) window.addEventListener(input, leave, heard);
    window.addEventListener('keydown', (e) => void (SCROLL_KEYS.includes(e.key) && leave()), heard);
    return () => stopping.abort();
  }, []);
  useEffect(() => {
    if (finished.current || sectionOfCard(card) !== open) return;
    scrollToCard(card);
    if (client.isFetching() > 0) return;
    let isStale = false;
    // A read that has just ended is drawn by a notification still on its way: the last scroll waits its turn behind it.
    notifyManager.schedule(() => {
      if (isStale || finished.current || client.isFetching() > 0) return;
      scrollToCard(card);
      finished.current = true;
    });
    return () => void (isStale = true);
  }, [card, open, client, fetching]);
  return null;
}

export function InsightsView({ section }: { section?: string }) {
  const scope = useInsightScope();
  const linked = useHashParam(SECTION_PARAM);
  const card = linkedCard(linked);
  const open = openSection(section, linked);
  const controls = controlsOf(open.key, scope);
  const period = periodWords(scope.period, scope.today);
  return (
    <div className="tmb-beside-side-dock min-w-0 space-y-6">
      <div className="space-y-3">
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
          <PeriodMenu scope={scope} isGrouped={controls.granularity} />
          {controls.measure && <MeasureMenu measure={scope.measure} />}
          <InsightFilters scope={scope} />
        </div>
        <p className="text-sm text-fg-muted" data-tour="period-line" data-period-line="">
          <PeriodLine section={open.key} scope={scope} period={period} />
        </p>
      </div>
      <InsightSectionNav current={open.key} />
      <Section id={open.key} title={open.title}>
        <SectionBody section={open} scope={scope} />
      </Section>
      {card !== null && <ScrollToCard key={card} card={card} open={open} />}
    </div>
  );
}

const lowerFirst = (words: string) => words.replace(/^\w/, (c) => c.toLowerCase());

const DAYS_AND_WEEKS = 'days in your time zone and weeks from Monday.';

/** What the section's charts cover. Summary's signals take no period, so on Summary it says what they compare. */
function PeriodLine({ section, scope, period }: { section: InsightSectionKey; scope: InsightScope; period: string }) {
  if (scope.compared.length > 0) return `${comparedLine(section, scope, period)}, ${DAYS_AND_WEEKS}`;
  if (section !== 'summary') return `${period}, ${DAYS_AND_WEEKS}`;
  if (scope.split !== null) return <SplitLine scope={scope} split={scope.split} />;
  return 'Summary compares your latest work with the work before it, whatever the period.';
}

/** The two spans as the signals' read answers them, which the card under the line reads too. */
function SplitLine({ scope, split }: { scope: InsightScope; split: Split }) {
  const spans = useInsight<InsightSignals>('signals', scope).data?.split;
  return `Summary compares ${spans ? splitSpanWords(spans, 'with') : `your work ${splitWords(split)}`}, days in your time zone.`;
}

/** Which cards compare the periods, and which show Period 2 alone. */
function comparedLine(section: InsightSectionKey, { compared }: InsightScope, period: string): string {
  const periods = `the ${compared.length === 2 ? 'two' : compared.length} periods`;
  if (section === 'explore') return `The pivot compares ${periods}`;
  if (section === 'summary') return `Summary compares ${periods}`;
  return `Summary compares ${periods}; every other chart shows Period 2: ${lowerFirst(period)}`;
}

function SectionBody({ section, scope }: { section: InsightSection; scope: InsightScope }) {
  const comparing = scope.compared.length > 0;
  if (section.key === 'summary') {
    return (
      <div className="grid min-w-0 grid-cols-1 gap-6">
        <CardAnchor card="signals" side="both">
          <SignalsCard scope={scope} />
        </CardAnchor>
        {comparing ? (
          <CardAnchor card="compare-periods" side="both">
            <CompareResults scope={scope} />
          </CardAnchor>
        ) : (
          <CompareInvite />
        )}
      </div>
    );
  }
  const sides = cardSides(section.cards.map((card) => CARD_SIDES[card]));
  return (
    <>
      {section.key === 'explore' && <PivotMenu />}
      <CardColumns>
        {section.cards.map((card, i) => {
          const Card = CARDS[card];
          return (
            <CardAnchor key={card} card={card} side={sides[i]!}>
              <Card scope={scope} />
            </CardAnchor>
          );
        })}
      </CardColumns>
    </>
  );
}

const CompareInvite = () => (
  <p className="text-sm text-fg-muted">
    Summary shows up to {MAX_PERIODS} periods side by side.{' '}
    <a href={queryHref(modeChanges('compare'))} className="tmb-link">
      Compare Periods
    </a>
  </p>
);

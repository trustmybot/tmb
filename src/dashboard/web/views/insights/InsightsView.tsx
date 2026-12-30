import { notifyManager, useIsFetching, useQueryClient } from '@tanstack/react-query';
import { type ComponentType, useEffect, useRef } from 'react';
import { queryHref, useHashParam } from '../../shared/index.ts';
import { CardColumns, cardSides } from '../../ui/index.ts';
import { SlowestChecksCard } from './ChecksCard.tsx';
import { CompareResults } from './ComparePeriods.tsx';
import { BacklogCard, BurnUpCard, ClosesPerDayCard, IssueTokensCard, LeadTimeCard, RunHoursCard, StatusTodayCard, WaitingCard } from './FlowCards.tsx';
import { CostPerMillionCard, PullRequestAmountCard, ReworkAmountCard, RoleAmountCard, TaskAmountCard, TaskTokensAmountCard, UsageOverTimeCard } from './CostCards.tsx';
import { HostBoxCard, HostPassRateCard, HostShareCard, HostUsageCard } from './HostCards.tsx';
import { ChangeImpactCard, PivotCard, PivotMenu } from './ExploreCards.tsx';
import { InsightFilters } from './InsightFilters.tsx';
import { InsightSectionNav } from './InsightSectionNav.tsx';
import { RunOutcomesCard, StopCausesCard } from './OutcomeCards.tsx';
import { byMeasure } from './measure.ts';
import { MeasureMenu } from './MeasureMenu.tsx';
import { ModelAveragesCard, ModelBoxCard, ModelChangesCard, ModelShareCard, ModelUsageCard } from './ModelCards.tsx';
import { MAX_PERIODS, modeChanges, periodWords } from './period.ts';
import { PeriodMenu } from './PeriodMenu.tsx';
import { PromptCard, PromptsIntro } from './PromptCards.tsx';
import { ExpensiveTasksCard, FailingChecksCard, FirstChecksCard, GateRefusalsCard, PassRatesCard, ReviewAttemptsCard, ReviewsPassedCard, StoppedRunsCard } from './QualityCards.tsx';
import { RemoteFailuresCard } from './RemoteFailuresCard.tsx';
import { ReopenCausesCard, RerunTasksCard, ReviewFailuresCard, ReworkRatesCard, TaskRunsCard } from './ReworkCards.tsx';
import { type InsightScope, SECTION_PARAM, useInsightScope } from './reads.ts';
import { CARD_SIDES, CardAnchor, scrollToCard, Section } from './Section.tsx';
import { COMPARE_CARDS, type InsightCardKey, type InsightSection, linkedCard, openSection, sectionOfCard, TOKEN_KIND_CARDS } from './sections.ts';
import { HeadlinesCard } from './SummaryCards.tsx';
import { TaskTokensCard } from './TaskTokensCard.tsx';
import { ThroughputCard } from './ThroughputCard.tsx';
import { RoleMeasureCard, RoleUsageCard, RunDurationCards } from './TimeCards.tsx';
import { SwitchedTokensCard, TokensCard } from './TokensCard.tsx';
import { ToolsCard } from './ToolsCard.tsx';
import { AreaByTypeCard, LabelTokensCard, RoleTokensCard, TopIssuesCard, TypeTokensCard } from './WorkMixCards.tsx';

type ScopedCard = ComponentType<{ scope: InsightScope }>;

const CARDS: Readonly<Record<Exclude<InsightCardKey, 'headline-measures' | 'compare-periods'>, ScopedCard>> = {
  'label-tokens': LabelTokensCard,
  'type-tokens': TypeTokensCard,
  'role-tokens': RoleTokensCard,
  'area-by-type': AreaByTypeCard,
  'top-issues': TopIssuesCard,
  'expensive-tasks': ExpensiveTasksCard,
  'issue-tokens': IssueTokensCard,
  'model-share': ModelShareCard,
  'model-changes': ModelChangesCard,
  'model-tokens': ModelUsageCard,
  'model-durations': ({ scope }) => <ModelBoxCard scope={scope} measure="durationMs" />,
  'model-averages': ModelAveragesCard,
  'output-tokens': SwitchedTokensCard,
  'input-tokens': ({ scope }) => <TokensCard scope={scope} measure="input" />,
  'cache-read-tokens': ({ scope }) => <TokensCard scope={scope} measure="cacheRead" />,
  'cache-write-tokens': ({ scope }) => <TokensCard scope={scope} measure="cacheWrite" />,
  'task-tokens': TaskTokensCard,
  'run-duration': RunDurationCards,
  'tool-calls-per-run': ({ scope }) => <RoleMeasureCard scope={scope} measure="toolCalls" />,
  'output-tokens-per-run': RoleUsageCard,
  'cache-hit-share': ({ scope }) => <RoleMeasureCard scope={scope} measure="cacheHitShare" />,
  'calls-per-tool': ToolsCard,
  'cost-per-million': CostPerMillionCard,
  'task-tokens-amount': TaskTokensAmountCard,
  'usage-over-time': UsageOverTimeCard,
  'amount-per-task': TaskAmountCard,
  'amount-per-pull-request': PullRequestAmountCard,
  'rework-amount': ReworkAmountCard,
  'role-amount': RoleAmountCard,
  'host-share': HostShareCard,
  'host-tokens': HostUsageCard,
  'host-durations': ({ scope }) => <HostBoxCard scope={scope} measure="durationMs" />,
  'host-pass-rate': HostPassRateCard,
  'prompt-pass-rate': ({ scope }) => <PromptCard scope={scope} measure="firstPassRate" />,
  'prompt-tokens': ({ scope }) => <PromptCard scope={scope} measure={byMeasure(scope.measure, { tokens: 'outputTokens', amount: 'amount' })} />,
  'prompt-durations': ({ scope }) => <PromptCard scope={scope} measure="durationMs" />,
  'prompt-reviews': ({ scope }) => <PromptCard scope={scope} measure="reviews" />,
  'first-checks': FirstChecksCard,
  'rework-rates': ReworkRatesCard,
  'remote-failures': RemoteFailuresCard,
  'reopen-causes': ReopenCausesCard,
  'task-runs': TaskRunsCard,
  'rerun-tasks': RerunTasksCard,
  'review-failures': ReviewFailuresCard,
  'reviews-passed': ReviewsPassedCard,
  'pass-rates': PassRatesCard,
  'review-attempts': ReviewAttemptsCard,
  'failing-checks': FailingChecksCard,
  'run-outcomes': RunOutcomesCard,
  'stop-causes': StopCausesCard,
  'stopped-runs': StoppedRunsCard,
  'gate-refusals': GateRefusalsCard,
  'closed-tasks': ThroughputCard,
  backlog: BacklogCard,
  'status-today': StatusTodayCard,
  'burn-up': BurnUpCard,
  'closes-per-day': ClosesPerDayCard,
  'run-hours': RunHoursCard,
  'slowest-checks': SlowestChecksCard,
  'lead-time': LeadTimeCard,
  waiting: WaitingCard,
  pivot: PivotCard,
  'change-impact': ChangeImpactCard,
};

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
  const card = linkedCard(useHashParam(SECTION_PARAM));
  const open = openSection(section, card);
  const period = periodWords(scope.period, scope.today);
  return (
    <div className="tmb-beside-side-dock min-w-0 space-y-6">
      <div className="space-y-3">
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
          <PeriodMenu scope={scope} />
          {open.key !== 'explore' && <MeasureMenu measure={scope.measure} />}
          <InsightFilters scope={scope} />
        </div>
        <p className="text-sm text-fg-muted" data-tour="period-line" data-period-line="">
          {scope.compared.length > 0 ? comparedLine(open.key, scope, period) : period}, days in your time zone and weeks from Monday.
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

/** Which cards compare the periods, and which show Period 2 alone. */
function comparedLine(section: InsightSection['key'], { compared, measure }: InsightScope, period: string): string {
  const periods = `the ${compared.length === 2 ? 'two' : compared.length} periods`;
  const second = `Period 2: ${period.replace(/^\w/, (c) => c.toLowerCase())}`;
  if (section === 'explore') return `The pivot compares ${periods}; change impact shows ${second}`;
  return `Summary compares ${periods}, and Models each model's ${byMeasure(measure, { tokens: "tokens per run and each task's tokens", amount: 'amount per run' })} in them; every other chart shows ${second}`;
}

function SectionBody({ section, scope }: { section: InsightSection; scope: InsightScope }) {
  const comparing = scope.compared.length > 0;
  if (section.key === 'summary') {
    return (
      <div className="grid min-w-0 grid-cols-1 gap-6">
        <CardAnchor card="headline-measures" side="both">
          <HeadlinesCard scope={scope} />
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
  const cards = section.cards.filter((card) => (comparing || !COMPARE_CARDS.has(card)) && (scope.measure === 'tokens' || !TOKEN_KIND_CARDS.has(card)));
  const sides = cardSides(cards.map((card) => CARD_SIDES[card]));
  return (
    <>
      {section.key === 'explore' && <PivotMenu />}
      {section.key === 'prompts' && <PromptsIntro scope={scope} />}
      <CardColumns>
        {cards.map((card, i) => {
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

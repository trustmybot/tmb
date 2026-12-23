import { useIsFetching, useQueryClient } from '@tanstack/react-query';
import { type ComponentType, useEffect, useRef } from 'react';
import { queryHref, useHashParam, useListParams } from '../../shared/index.ts';
import { SlowestChecksCard } from './ChecksCard.tsx';
import { baselineOf, type InsightMode, modeChanges, modeOf } from './compare.ts';
import { CompareResults } from './ComparePeriods.tsx';
import { BacklogCard, BurnUpCard, ClosesPerDayCard, IssueTokensCard, LeadTimeCard, RunHoursCard, StatusTodayCard, WaitingCard } from './FlowCards.tsx';
import { CostPerMillionCard, PullRequestAmountCard, ReworkAmountCard, RoleAmountCard, TaskAmountCard, TaskTokensAmountCard, UsageOverTimeCard } from './CostCards.tsx';
import { HostBoxCard, HostPassRateCard, HostShareCard, HostUsageCard } from './HostCards.tsx';
import { InsightFilters } from './InsightFilters.tsx';
import { InsightSectionNav } from './InsightSectionNav.tsx';
import { RunOutcomesCard, StopCausesCard } from './OutcomeCards.tsx';
import { byMeasure } from './measure.ts';
import { MeasureMenu } from './MeasureMenu.tsx';
import { ModelAveragesCard, ModelBoxCard, ModelChangesCard, ModelShareCard, ModelUsageCard } from './ModelCards.tsx';
import { type InsightPeriod, periodWords } from './period.ts';
import { PeriodMenu } from './PeriodMenu.tsx';
import { PromptCard, PromptsIntro } from './PromptCards.tsx';
import { ExpensiveTasksCard, FailingChecksCard, FirstChecksCard, GateRefusalsCard, PassRatesCard, ReviewAttemptsCard, ReviewsPassedCard, StoppedRunsCard } from './QualityCards.tsx';
import { RemoteFailuresCard } from './RemoteFailuresCard.tsx';
import { ReopenCausesCard, RerunTasksCard, ReviewFailuresCard, ReworkRatesCard, TaskRunsCard } from './ReworkCards.tsx';
import { type InsightScope, SECTION_PARAM, useInsightScope } from './reads.ts';
import { CardAnchor, CardGrid, scrollToCard, Section } from './Section.tsx';
import { COMPARE_CARDS, type InsightCardKey, type InsightSection, linkedCard, openSection, sectionOfCard, TOKEN_KIND_CARDS } from './sections.ts';
import { HeadlinesCard } from './SummaryCards.tsx';
import { ThroughputCard } from './ThroughputCard.tsx';
import { RoleMeasureCard, RoleUsageCard, RunDurationCards } from './TimeCards.tsx';
import { TokensCard } from './TokensCard.tsx';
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
  'output-tokens': ({ scope }) => <TokensCard scope={scope} measure="output" />,
  'input-tokens': ({ scope }) => <TokensCard scope={scope} measure="input" />,
  'cache-read-tokens': ({ scope }) => <TokensCard scope={scope} measure="cacheRead" />,
  'cache-write-tokens': ({ scope }) => <TokensCard scope={scope} measure="cacheWrite" />,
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
};

/** Brings the linked card into view, and again as the cards above it load and grow, until every read has answered once. An address change can reach `card` a render before the section that holds it opens. */
function useScrollToCard(card: InsightCardKey | null, open: InsightSection) {
  const client = useQueryClient();
  const fetching = useIsFetching();
  const landed = useRef<InsightCardKey | null>(null);
  useEffect(() => {
    if (card === landed.current || (card !== null && sectionOfCard(card) !== open)) return;
    if (card !== null) scrollToCard(card);
    if (client.isFetching() === 0) landed.current = card;
  }, [card, open, client, fetching]);
}

export function InsightsView({ section }: { section?: string }) {
  const scope = useInsightScope();
  const params = useListParams();
  const mode = modeOf(params);
  const period1 = baselineOf(params, scope.today);
  const card = linkedCard(useHashParam(SECTION_PARAM));
  const open = openSection(section, card);
  useScrollToCard(card, open);
  const period = periodWords(scope.period, scope.today);
  return (
    <div className="tmb-beside-side-dock min-w-0 space-y-6">
      <div className="space-y-3">
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
          <PeriodMenu scope={scope} mode={mode} period1={period1} />
          <MeasureMenu measure={scope.measure} />
          <InsightFilters scope={scope} />
        </div>
        <p className="text-sm text-fg-muted" data-period-line="">
          {mode === 'compare' ? `Summary compares the two periods, and Models each model's ${byMeasure(scope.measure, { tokens: 'tokens', amount: 'amount' })} per run in them; every other chart shows Period 2: ${period.replace(/^\w/, (c) => c.toLowerCase())}` : period}, days in your time zone and weeks from Monday.
        </p>
      </div>
      <InsightSectionNav current={open.key} />
      <Section id={open.key} title={open.title}>
        <SectionBody section={open} scope={scope} mode={mode} period1={period1} />
      </Section>
    </div>
  );
}

function SectionBody({ section, scope, mode, period1 }: { section: InsightSection; scope: InsightScope; mode: InsightMode; period1: InsightPeriod }) {
  const compared = mode === 'compare' ? { ...scope, baseline: period1 } : scope;
  if (section.key === 'summary') {
    return (
      <div className="grid min-w-0 grid-cols-1 gap-6">
        <CardAnchor card="headline-measures">
          <HeadlinesCard scope={compared} />
        </CardAnchor>
        {mode === 'compare' ? (
          <CardAnchor card="compare-periods">
            <CompareResults scope={scope} period1={period1} />
          </CardAnchor>
        ) : (
          <CompareInvite />
        )}
      </div>
    );
  }
  const cards = section.cards.filter((card) => (mode === 'compare' || !COMPARE_CARDS.has(card)) && (scope.measure === 'tokens' || !TOKEN_KIND_CARDS.has(card)));
  return (
    <>
      {section.key === 'prompts' && <PromptsIntro scope={scope} />}
      <CardGrid>
        {cards.map((card) => {
          const Card = CARDS[card];
          return (
            <CardAnchor key={card} card={card}>
              <Card scope={compared} />
            </CardAnchor>
          );
        })}
      </CardGrid>
    </>
  );
}

const CompareInvite = () => (
  <p className="text-sm text-fg-muted">
    Summary shows two periods side by side.{' '}
    <a href={queryHref(modeChanges('compare'))} className="tmb-link">
      Compare Periods
    </a>
  </p>
);

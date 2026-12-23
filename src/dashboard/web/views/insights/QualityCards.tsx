import type { InsightQuality } from '../../api/index.ts';
import { ENTITY_LINK, hrefFor, pageHref } from '../../shared/index.ts';
import { BarList, RateTile, StackedBar } from '../../ui/index.ts';
import { plural } from './format.ts';
import { InsightCard } from './InsightCard.tsx';
import { byMeasure } from './measure.ts';
import {
  expensiveTasks,
  failingChecks,
  FIRST_CHECK_WORDS,
  firstChecks,
  gateRefusals,
  type GateRefusalsModel,
  gateWord,
  qualityRates,
  RATE_WORDS,
  reviewAttempts,
  reviewsPassed,
  type StoppedRunsModel,
  stoppedRunList,
} from './mappings.ts';
import { IGNORED_FILTERS } from './filters.ts';
import { dayWords, localToday } from './period.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { More } from './Section.tsx';

const reviewCount = (value: number) => plural(value, 'review');
const taskCount = (value: number) => plural(value, 'task');
const startedWords = (instant: string) => dayWords(localToday(new Date(instant)));

/** Each stopped run, linking to its task, or to itself on Runs & Gates when it has none. */
export function StoppedRunList({ model }: { model: StoppedRunsModel }) {
  return (
    <ul className="space-y-2 text-xs" aria-label={model.label} data-stopped-runs="">
      {model.runs.map((run) => (
        <li key={run.key} className="min-w-0">
          <a href={run.taskId === null ? pageHref('runs', { q: run.key }) : hrefFor('task', run.taskId)} className={`${ENTITY_LINK} break-words text-sm`}>
            {run.name}
          </a>
          <p className="text-fg-muted tabular-nums">
            {run.role} · {run.model} · started {startedWords(run.startedAt)} · {run.duration} · {run.cause}
          </p>
        </li>
      ))}
      {model.more && (
        <li>
          <a href={pageHref('runs', { outcome: 'stopped' })} className={`${ENTITY_LINK} text-fg-muted`}>
            {model.more}
          </a>
        </li>
      )}
    </ul>
  );
}

/** The newest refusals, each with its gate, who met it and its reason, and the way to all of them. */
export function LatestRefusals({ model }: { model: GateRefusalsModel }) {
  return (
    <div className="space-y-1 text-xs" data-latest-refusals="">
      <More words={model.more} />
      <p className="text-fg-muted">Latest refusals:</p>
      <ul className="space-y-2">
        {model.latest.map((refusal) => (
          <li key={refusal.id} className="min-w-0">
            <p className="text-fg-muted tabular-nums">
              {startedWords(refusal.at)} · {gateWord(refusal.gate)}
              {refusal.by && ` · ${refusal.by}`}
            </p>
            <p className="break-words text-fg">{refusal.reason}</p>
          </li>
        ))}
      </ul>
      <a href={pageHref('runs')} className={ENTITY_LINK}>
        Open Runs & Gates
      </a>
    </div>
  );
}

export function FirstChecksCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightQuality>('quality', scope);
  return (
    <InsightCard title="First-time pass rate" subtitle="Tasks by how their first check run ended" q={q} scope={scope} ignoredFilters={IGNORED_FILTERS.checks} model={firstChecks}>
      {(m) => (
        <div className="space-y-3">
          <RateTile {...FIRST_CHECK_WORDS} {...m.rate} />
          <StackedBar label={m.label} segments={m.segments} format={taskCount} />
        </div>
      )}
    </InsightCard>
  );
}

export function ReviewsPassedCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightQuality>('quality', scope);
  return (
    <InsightCard title="Reviews passed" subtitle="Review verdicts, pass and fail" q={q} scope={scope} model={reviewsPassed}>
      {(m) => <StackedBar label={m.label} segments={m.segments} format={reviewCount} />}
    </InsightCard>
  );
}

export function PassRatesCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightQuality>('quality', scope);
  return (
    <InsightCard title="Pass rates" subtitle="Reviewed branches and tasks that passed their first review, and check runs that passed" q={q} scope={scope} ignoredFilters={IGNORED_FILTERS.checkPassRate} model={qualityRates}>
      {(m) => (
        <div role="img" aria-label={m.label} className="grid min-w-0 gap-3 sm:grid-cols-2">
          <RateTile {...RATE_WORDS.firstPass} {...m.firstPass} />
          <RateTile {...RATE_WORDS.checks} {...m.checks} />
        </div>
      )}
    </InsightCard>
  );
}

export function ReviewAttemptsCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightQuality>('quality', scope);
  return (
    <InsightCard title="Reviews until first pass" subtitle="Reviews of each feature branch and task until its first pass" q={q} scope={scope} model={reviewAttempts}>
      {(m) => <BarList label={m.label} items={m.items} series={{ key: 'reviews', label: 'reviews' }} format={reviewCount} />}
    </InsightCard>
  );
}

export function FailingChecksCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightQuality>('quality', scope);
  return (
    <InsightCard title="Check commands that fail most" subtitle="How many times each check command failed" q={q} scope={scope} ignoredFilters={IGNORED_FILTERS.checks} model={failingChecks} footer={(m) => <More words={m.more} />}>
      {(m) => <BarList label={m.label} items={m.items} series={{ key: 'failed', label: 'failures' }} valueLabel="failed" mono />}
    </InsightCard>
  );
}

export function ExpensiveTasksCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightQuality>('quality', scope);
  return (
    <InsightCard title="Most expensive tasks" subtitle={byMeasure(scope.measure, { tokens: "Output tokens of each task's agent runs", amount: "Amount of each task's priced agent runs" })} q={q} scope={scope} model={(read) => expensiveTasks(read, scope.measure)} footer={(m) => <More words={m.more} />}>
      {(m) => <BarList label={m.label} items={m.items} series={{ key: m.view.key, label: m.view.noun }} format={m.view.format} tipFormat={m.view.exact} />}
    </InsightCard>
  );
}

export function StoppedRunsCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightQuality>('quality', scope);
  return (
    <InsightCard title="Stopped runs" subtitle="Agent runs that stopped before they finished, newest first" q={q} scope={scope} model={stoppedRunList}>
      {(m) => <StoppedRunList model={m} />}
    </InsightCard>
  );
}

export function GateRefusalsCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightQuality>('quality', scope);
  return (
    <InsightCard title="Gate refusals" subtitle="What the gate refused, by gate and reason" q={q} scope={scope} ignoredFilters={IGNORED_FILTERS.gateRefusals} model={gateRefusals} footer={(m) => <LatestRefusals model={m} />}>
      {(m) => <BarList label={m.label} items={m.items} series={{ key: 'refusals', label: 'refusals' }} valueLabel="refused" />}
    </InsightCard>
  );
}

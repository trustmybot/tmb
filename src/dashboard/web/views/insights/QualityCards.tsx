import type { InsightQuality } from '../../api/index.ts';
import { ENTITY_LINK } from '../../shared/index.ts';
import { BarList, RateTile, StackedBar } from '../../ui/index.ts';
import { plural } from './format.ts';
import { InsightCard } from './InsightCard.tsx';
import { byMeasure } from './measure.ts';
import { expensiveTasks, failingChecks, FIRST_CHECK_WORDS, firstChecks, runHref, type StoppedRunsModel, stoppedRunList } from './mappings.ts';
import { IGNORED_FILTERS } from './filters.ts';
import { dayWords, localToday } from './period.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { More } from './Section.tsx';

const taskCount = (value: number) => plural(value, 'task');
const startedWords = (instant: string) => dayWords(localToday(new Date(instant)));

/** Each stopped run, linking to its task, or to itself on Runs & Gates when it has none. */
export function StoppedRunList({ model }: { model: StoppedRunsModel }) {
  return (
    <ul className="space-y-2 text-xs" aria-label={model.label} data-stopped-runs="">
      {model.runs.map((run) => (
        <li key={run.key} className="min-w-0">
          <a href={runHref(run)} className={`${ENTITY_LINK} break-words text-sm`}>
            {run.name}
          </a>
          <p className="text-fg-muted tabular-nums">
            {run.role} · {run.model} · started {startedWords(run.startedAt)} · {run.duration} · {run.cause}
          </p>
        </li>
      ))}
      {model.more && (
        <li>
          <a href={model.allHref} className={`${ENTITY_LINK} text-fg-muted`}>
            {model.more}
          </a>
        </li>
      )}
    </ul>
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
    <InsightCard title="Stopped runs" subtitle="Agent runs that stopped before they finished, newest first" q={q} scope={scope} model={(data) => stoppedRunList(data, scope)}>
      {(m) => <StoppedRunList model={m} />}
    </InsightCard>
  );
}

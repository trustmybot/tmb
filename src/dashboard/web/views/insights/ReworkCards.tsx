import type { InsightQuality } from '../../api/index.ts';
import { BarList, ScatterPlot } from '../../ui/index.ts';
import { IGNORED_FILTERS } from './filters.ts';
import { exactCount, percentWords, plural } from './format.ts';
import { InsightCard } from './InsightCard.tsx';
import { byMeasure, LEAST_AMOUNT } from './measure.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { reopenCauses, rerunTasks, reviewFailures, reworkRates, TASK_OUTCOMES, taskRuns } from './rework.ts';
import { More, Remarks } from './Section.tsx';

const useQuality = (scope: InsightScope) => useInsight<InsightQuality>('quality', scope);

export function ReworkRatesCard({ scope }: { scope: InsightScope }) {
  return (
    <InsightCard title="How work held up" subtitle="Tasks and feature branches, each rate with its 95% interval" q={useQuality(scope)} scope={scope} ignoredFilters={IGNORED_FILTERS.rework} model={reworkRates} footer={(m) => <Remarks remarks={m.remarks} />}>
      {(m) => (
        <div className="space-y-4">
          {m.strips.map((strip) => (
            <section key={strip.key} data-rate-strip={strip.key} className="min-w-0 space-y-2">
              <h4 className="text-xs font-semibold text-fg">{strip.title}</h4>
              <BarList label={strip.label} items={strip.items} series={{ key: 'rate', label: 'rate' }} format={percentWords} max={1} />
            </section>
          ))}
        </div>
      )}
    </InsightCard>
  );
}

export function ReopenCausesCard({ scope }: { scope: InsightScope }) {
  return (
    <InsightCard title="Why tasks were reopened" subtitle="Each time a task went back to work, by its recorded cause" q={useQuality(scope)} scope={scope} ignoredFilters={IGNORED_FILTERS.rework} model={reopenCauses}>
      {(m) => <BarList label={m.label} items={m.items} series={{ key: 'reopenings', label: 'reopenings' }} />}
    </InsightCard>
  );
}

export function TaskRunsCard({ scope }: { scope: InsightScope }) {
  return (
    <InsightCard title={byMeasure(scope.measure, { tokens: 'Runs and tokens per task', amount: 'Runs and amount per task' })} subtitle="Each point a task, on log axes; press one to open it" q={useQuality(scope)} scope={scope} model={(read) => taskRuns(read, scope.measure)}>
      {(m) => <ScatterPlot label={m.label} points={m.points} groups={TASK_OUTCOMES} xLabel="agent runs per task" yLabel={`${m.view.noun} per task`} xFormat={exactCount} yFormat={m.view.format} yLeast={byMeasure(scope.measure, { tokens: undefined, amount: LEAST_AMOUNT })} />}
    </InsightCard>
  );
}

export function RerunTasksCard({ scope }: { scope: InsightScope }) {
  return (
    <InsightCard title="Tasks with the most runs" subtitle="Worker runs of each task that took more than one" q={useQuality(scope)} scope={scope} ignoredFilters={IGNORED_FILTERS.rerunTasks} model={rerunTasks} footer={(m) => <More words={m.more} />}>
      {(m) => <BarList label={m.label} items={m.items} series={{ key: 'runs', label: 'worker runs' }} format={(value) => plural(value, 'run')} />}
    </InsightCard>
  );
}

export function ReviewFailuresCard({ scope }: { scope: InsightScope }) {
  return (
    <InsightCard title="Why branch reviews fail" subtitle="Blocking findings of failed feature branch reviews, by the branch's areas" q={useQuality(scope)} scope={scope} model={reviewFailures} footer={(m) => <Remarks remarks={m.remarks} />}>
      {(m) => <BarList label={m.label} items={m.items} series={{ key: 'findings', label: 'blocking findings' }} valueLabel="blocking" />}
    </InsightCard>
  );
}

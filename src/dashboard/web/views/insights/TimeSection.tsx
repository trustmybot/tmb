import type { InsightTime } from '../../api/index.ts';
import { ENTITY_LINK, hrefFor, pageHref } from '../../shared/index.ts';
import { BarList, Histogram } from '../../ui/index.ts';
import { durationWords, exactCount, percentWords, plural, shortCount } from './format.ts';
import { InsightCard, type InsightQuery } from './InsightCard.tsx';
import { type DurationModel, durationHistogram, noRoleDurations, type RoleMeasure, roleMeasureBars } from './mappings.ts';
import { dayWords, localToday } from './period.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { Section } from './Section.tsx';

const runNoun = (count: number) => (count === 1 ? 'run' : 'runs');

const MEASURES: { measure: RoleMeasure; title: string; subtitle: string; format: (value: number) => string; tipFormat?: (value: number) => string }[] = [
  { measure: 'toolCalls', title: 'Tool calls per run', subtitle: 'Tool calls per run by role, p95 with the p50 marked', format: exactCount },
  { measure: 'outputTokens', title: 'Output tokens per run or session', subtitle: 'Output tokens per run, or per planner session, by role, p95 with the p50 marked', format: shortCount, tipFormat: exactCount },
  { measure: 'cacheHitShare', title: 'Cache-hit share per run or session', subtitle: 'Share of prompt tokens read from cache per run, or per planner session, by role, p95 with the p50 marked', format: percentWords },
];

/** The runs above the far fence, longest first, each linking to its task, or to itself on Runs & Gates when it has none. */
export function OutlierRuns({ role, apart }: { role: string; apart: NonNullable<DurationModel['apart']> }) {
  return (
    <div className="space-y-1 text-xs" data-outliers={role}>
      <p className="text-fg-muted">
        Listed apart: {plural(apart.count, 'run')} longer than {apart.fence}, counted in the median and p90 but not drawn above.
      </p>
      <ul className="space-y-1">
        {apart.runs.map((run) => (
          <li key={run.runId} className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-fg tabular-nums">{durationWords(run.durationMs)}</span>
            <a href={run.taskId === null ? pageHref('runs', { q: run.runId }) : hrefFor('task', run.taskId)} className={ENTITY_LINK}>
              {run.taskTitle ?? `${role} run`}
            </a>
            <span className="text-fg-muted">started {dayWords(localToday(new Date(run.startedAt)))}</span>
          </li>
        ))}
        {apart.more > 0 && <li className="text-fg-muted">and {plural(apart.more, 'shorter one')}</li>}
      </ul>
    </div>
  );
}

function RoleDurations({ q, scope }: { q: InsightQuery<InsightTime>; scope: InsightScope }) {
  const roles = q.data?.roles.filter((role) => role.runs > 0) ?? [];
  if (!q.data || q.error || roles.length === 0) {
    return (
      <InsightCard title="Run duration" subtitle="How long each run took, by role" q={q} scope={scope} model={noRoleDurations}>
        {() => null}
      </InsightCard>
    );
  }
  return (
    <>
      {roles.map((role) => (
        <InsightCard key={role.role} title={`Run duration: ${role.role}`} subtitle={`How long each ${role.role} run took, the median and the 90th percentile marked`} q={q} scope={scope} model={(data) => durationHistogram(role, data.minSample)} footer={(m) => m.apart && <OutlierRuns role={role.role} apart={m.apart} />}>
          {(m) => <Histogram label={m.label} buckets={m.buckets} markers={m.markers} series={{ key: 'runs', label: 'runs' }} noun={runNoun} format={durationWords} />}
        </InsightCard>
      ))}
    </>
  );
}

export function TimeSection({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightTime>('time', scope);
  return (
    <Section id="time" title="Time">
      <RoleDurations q={q} scope={scope} />
      {MEASURES.map(({ measure, title, subtitle, format, tipFormat }) => (
        <InsightCard key={measure} title={title} subtitle={subtitle} q={q} scope={scope} model={(data) => roleMeasureBars(data, measure, format)}>
          {(m) => <BarList label={m.label} items={m.items} series={{ key: measure, label: title }} valueLabel="p95" format={format} tipFormat={tipFormat} />}
        </InsightCard>
      ))}
    </Section>
  );
}

import type { InsightTime } from '../../api/index.ts';
import { ENTITY_LINK, hrefFor, pageHref } from '../../shared/index.ts';
import { BarList, Histogram } from '../../ui/index.ts';
import { durationWords, exactCount, percentWords, plural, shortCount } from './format.ts';
import { foldFew } from './few.ts';
import { InsightCard } from './InsightCard.tsx';
import { type DurationModel, durationHistogram, fewDurations, noRoleDurations, type RoleMeasure, roleMeasureBars } from './mappings.ts';
import { dayWords, localToday } from './period.ts';
import { byMeasure, usageView } from './measure.ts';
import { type InsightScope, useInsight } from './reads.ts';

const runNoun = (count: number) => (count === 1 ? 'run' : 'runs');

const MEASURES: Record<Exclude<RoleMeasure, 'amount'>, { title: string; subtitle: string; format: (value: number) => string; tipFormat?: (value: number) => string }> = {
  toolCalls: { title: 'Tool calls per run', subtitle: 'Tool calls per run by role: the median, with the p95 marked where enough give one', format: exactCount },
  outputTokens: { title: 'Output tokens per run or session', subtitle: 'Output tokens per run, or per main session, by role: the median, with the p95 marked where enough give one', format: shortCount, tipFormat: exactCount },
  cacheHitShare: { title: 'Cache-hit share per run or session', subtitle: 'Share of prompt tokens read from cache per run, or per main session, by role: the median, with the p95 marked where enough give one', format: percentWords },
};

const AMOUNT_PER_RUN = { title: 'Amount per run or session', subtitle: 'Amount per priced run, or per priced main session, by role: the median, with the p95 marked where enough give one' };

/** The runs above the far fence, longest first, each linking to its task, or to itself on Runs & Gates when it has none. */
export function OutlierRuns({ role, apart }: { role: string; apart: NonNullable<DurationModel['apart']> }) {
  return (
    <div className="space-y-1 text-xs" data-outliers={role}>
      <p className="text-fg-muted">
        Listed apart: {plural(apart.count, 'run')} longer than {apart.fence}, counted in {apart.countedIn} but not drawn above.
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

/** One card per role that ran, those on too few ended runs together in one, or one that says none did. */
export function RunDurationCards({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightTime>('time', scope);
  const roles = q.data?.roles.filter((role) => role.runs > 0) ?? [];
  if (!q.data || q.error || roles.length === 0) {
    return (
      <InsightCard title="Run duration" subtitle="How long each run took, by role" q={q} scope={scope} model={noRoleDurations}>
        {() => null}
      </InsightCard>
    );
  }
  const { drawn, few } = foldFew(roles, ({ durationMs }) => durationMs.count >= q.data!.minSample);
  return (
    <>
      {drawn.map((role) => (
        <InsightCard key={role.role} title={`Run duration: ${role.role}`} subtitle={`How long each ${role.role} run took`} q={q} scope={scope} model={(data) => durationHistogram(role, data.minSample)} footer={(m) => m.apart && <OutlierRuns role={role.role} apart={m.apart} />}>
          {(m) => <Histogram label={m.label} buckets={m.buckets} markers={m.markers} series={{ key: 'runs', label: 'runs' }} noun={runNoun} format={durationWords} />}
        </InsightCard>
      ))}
      {few.length > 0 && (
        <InsightCard title="Run duration: other roles" subtitle="Roles with too few ended runs for a chart" q={q} scope={scope} model={(data) => fewDurations(few, data.minSample)}>
          {() => null}
        </InsightCard>
      )}
    </>
  );
}

/** One measure of a run, a bar per role. */
export function RoleMeasureCard({ scope, measure }: { scope: InsightScope; measure: RoleMeasure }) {
  const q = useInsight<InsightTime>('time', scope);
  const inAmount = measure === 'amount';
  const { title, subtitle } = inAmount ? AMOUNT_PER_RUN : MEASURES[measure];
  const writes = (data: InsightTime) => {
    const { format, exact } = usageView('amount', data.amount);
    return inAmount ? { format, tipFormat: exact } : MEASURES[measure];
  };
  return (
    <InsightCard
      title={title}
      subtitle={subtitle}
      q={q}
      scope={scope}
      model={(data) => {
        const { format, tipFormat } = writes(data);
        return { ...roleMeasureBars(data, measure, format), format, tipFormat };
      }}
    >
      {(m) => <BarList label={m.label} items={m.items} series={{ key: measure, label: title }} valueLabel="median" format={m.format} tipFormat={m.tipFormat} />}
    </InsightCard>
  );
}

/** What a run or main session used, by role, in the measure drawn. */
export const RoleUsageCard = ({ scope }: { scope: InsightScope }) => <RoleMeasureCard scope={scope} measure={byMeasure(scope.measure, { tokens: 'outputTokens', amount: 'amount' } as const)} />;

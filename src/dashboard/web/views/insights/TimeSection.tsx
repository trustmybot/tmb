import type { InsightTime } from '../../api/index.ts';
import { BarList, Histogram } from '../../ui/index.ts';
import { durationWords, exactCount, percentWords, shortCount } from './format.ts';
import { InsightCard, type InsightQuery } from './InsightCard.tsx';
import { durationHistogram, noRoleDurations, type RoleMeasure, roleMeasureBars } from './mappings.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { Section } from './Section.tsx';

const runNoun = (count: number) => (count === 1 ? 'run' : 'runs');

const MEASURES: { measure: RoleMeasure; title: string; subtitle: string; format: (value: number) => string; tipFormat?: (value: number) => string }[] = [
  { measure: 'toolCalls', title: 'Tool calls per run', subtitle: 'Tool calls per run by role, p95 with the p50 marked', format: exactCount },
  { measure: 'outputTokens', title: 'Output tokens per run', subtitle: 'Output tokens per run by role, p95 with the p50 marked', format: shortCount, tipFormat: exactCount },
  { measure: 'cacheHitShare', title: 'Cache-hit share per run', subtitle: 'Share of prompt tokens read from cache by role, p95 with the p50 marked', format: percentWords },
];

function RoleDurations({ q, scope }: { q: InsightQuery<InsightTime>; scope: InsightScope }) {
  if (!q.data || q.error || q.data.roles.length === 0) {
    return (
      <InsightCard title="Run duration" subtitle="How long each run took, by role" q={q} scope={scope} model={noRoleDurations}>
        {() => null}
      </InsightCard>
    );
  }
  return (
    <>
      {q.data.roles.map((role) => (
        <InsightCard key={role.role} title={`Run duration: ${role.role}`} subtitle={`How long each ${role.role} run took, p50, p95 and max marked`} q={q} scope={scope} model={() => durationHistogram(role)}>
          {(m) => <Histogram label={m.label} buckets={m.buckets} p50={m.p50} p95={m.p95} max={m.max} series={{ key: 'runs', label: 'runs' }} noun={runNoun} format={durationWords} />}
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

import type { InsightQuality, InsightRange } from '../../api/index.ts';
import { BarList, RateTile, StackedBar } from '../../ui/index.ts';
import { InsightCard } from './InsightCard.tsx';
import { qualityRates, RATE_WORDS, reviewAttempts, verdictMix } from './mappings.ts';
import { useInsight } from './reads.ts';
import { Section } from './Section.tsx';

const reviewCount = (value: number) => `${value.toLocaleString('en-US')} ${value === 1 ? 'review' : 'reviews'}`;

export function QualitySection({ range }: { range: InsightRange }) {
  const q = useInsight<InsightQuality>('quality', range);
  return (
    <Section id="quality" title="Quality">
      <InsightCard title="Pass rates" subtitle="Reviewed branches and tasks that passed their first review, and check runs that passed" q={q} range={range} model={qualityRates}>
        {(m) => (
          <div role="img" aria-label={m.label} className="grid min-w-0 gap-3 sm:grid-cols-2">
            <RateTile {...RATE_WORDS.firstPass} {...m.firstPass} />
            <RateTile {...RATE_WORDS.checks} {...m.checks} />
          </div>
        )}
      </InsightCard>
      <InsightCard title="Verdict mix" subtitle="Review verdicts, pass and fail" q={q} range={range} model={verdictMix}>
        {(m) => <StackedBar label={m.label} segments={m.segments} format={reviewCount} />}
      </InsightCard>
      <InsightCard title="Reviews until first pass" subtitle="Reviews of each feature branch and task until its first pass" q={q} range={range} model={reviewAttempts}>
        {(m) => <BarList label={m.label} items={m.items} series={{ key: 'reviews', label: 'reviews' }} format={reviewCount} />}
      </InsightCard>
    </Section>
  );
}

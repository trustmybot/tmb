// What the Overview shows of Insights: Summary's sentence as a line that opens it, and the closed tasks as a small chart.
import { ArrowRightIcon } from '@primer/octicons-react';
import type { ReactNode } from 'react';
import type { InsightSignals } from '../../api/index.ts';
import { pageHref } from '../../shared/index.ts';
import { Box } from '../../ui/index.ts';
import { type InsightQuery, ReadError } from './InsightCard.tsx';
import { DAYS_PARAM, DEFAULT_PRESET } from './period.ts';
import { defaultScope, SECTION_PARAM, useInsight } from './reads.ts';
import { sectionOfCard, sectionPath } from './sections.ts';
import { HeadlineMark, SIGNAL_TONE } from './SignalsCard.tsx';
import { headlineOf } from './signals.ts';
import { ThroughputCard } from './ThroughputCard.tsx';

function SummaryLink({ tone, children }: { tone?: string; children: ReactNode }) {
  return (
    <Box tone={tone} data-signals-line="" className="group relative has-[a:focus-visible]:outline-(length:--focus-outline-width) has-[a:focus-visible]:outline-offset-2 has-[a:focus-visible]:outline-(--focus-outline-color)">
      <a href={pageHref(sectionPath('summary'))} className="flex min-w-0 items-center gap-3 p-4 text-fg outline-none after:absolute after:inset-0 after:rounded-card after:content-['']">
        {children}
        <span className="sr-only">Open Summary in Insights</span>
        <ArrowRightIcon size={16} aria-hidden="true" className="ml-auto shrink-0 text-fg-muted transition-transform group-hover:translate-x-0.5 group-hover:text-fg" />
      </a>
    </Box>
  );
}

/** Summary's sentence and its icon as one link to Summary, or what its card says while the read loads or once it fails. */
export function SignalsLineOf({ q }: { q: InsightQuery<InsightSignals> }) {
  if (q.error) {
    return (
      <Box hoverHighlight={false} data-signals-line="" className="flex flex-wrap items-center gap-3 p-4">
        <ReadError q={q} />
      </Box>
    );
  }
  if (q.data === undefined) {
    return (
      <SummaryLink>
        <span className="min-h-6 text-fg-muted">Loading…</span>
      </SummaryLink>
    );
  }
  const { tone, words } = headlineOf(q.data);
  return (
    <SummaryLink tone={SIGNAL_TONE[tone].tone}>
      <HeadlineMark tone={tone} />
      <span className="min-w-0 font-semibold text-pretty" data-signals-headline={tone}>
        {words}
      </span>
    </SummaryLink>
  );
}

export const SignalsLine = () => <SignalsLineOf q={useInsight<InsightSignals>('signals', defaultScope())} />;

export const ClosedTasks = () => (
  <ThroughputCard
    scope={defaultScope()}
    action={
      <a href={pageHref(sectionPath(sectionOfCard('closed-tasks').key), { [DAYS_PARAM]: DEFAULT_PRESET, [SECTION_PARAM]: 'closed-tasks' })} className="tmb-link" data-insights-link="closed-tasks">
        Open Closed Tasks in Insights
      </a>
    }
  />
);

// Summary's first card: one sentence on whether delivery is better, steady or worse than usual, and a row per key figure.
import { AlertIcon, ArrowSwitchIcon, CheckCircleIcon, CheckIcon, DashIcon, EyeIcon, type Icon, PersonIcon, QuestionIcon } from '@primer/octicons-react';
import type { InsightSignals } from '../../api/index.ts';
import { HelpToggletip, type Tone, toneClass } from '../../shared/index.ts';
import { Sparkline } from '../../ui/index.ts';
import { IGNORED_FILTERS } from './filters.ts';
import { InsightCard } from './InsightCard.tsx';
import { type InsightScope, useInsight } from './reads.ts';
import { type SignalFigure, type SignalRow, SIGNALS_HELP, signalsModel, type SignalsModel, type SignalTone } from './signals.ts';

export const SIGNAL_TONE: Record<SignalTone, { icon: Icon; tone: Tone }> = {
  better: { icon: CheckCircleIcon, tone: 'ok' },
  may_be_better: { icon: CheckIcon, tone: 'ok' },
  steady: { icon: DashIcon, tone: 'neutral' },
  may_be_worse: { icon: EyeIcon, tone: 'warn' },
  worse: { icon: AlertIcon, tone: 'bad' },
  trade_off: { icon: ArrowSwitchIcon, tone: 'warn' },
  too_little: { icon: QuestionIcon, tone: 'neutral' },
};

function State({ tone, state, detail }: Pick<SignalRow, 'tone' | 'state' | 'detail'>) {
  const { icon: Glyph, tone: colour } = SIGNAL_TONE[tone];
  return (
    <div className={`${toneClass(colour)} min-w-0`} data-signal-state={tone}>
      <span className="flex items-center gap-1.5 text-sm font-semibold text-(--tone-text)">
        <Glyph size={16} aria-hidden="true" />
        {state}
      </span>
      {detail && <span className="block text-xs text-fg-muted">{detail}</span>}
    </div>
  );
}

const Figure = ({ label, value, basis }: SignalFigure) => (
  <div className="min-w-0">
    <dt className="text-xs text-fg-muted">{label}</dt>
    <dd className="text-base font-semibold tabular-nums text-fg">
      {value}
      <span className="block text-xs font-normal text-fg-muted">{basis}</span>
    </dd>
  </div>
);

const Row = ({ row }: { row: SignalRow }) => (
  <li className="grid min-w-0 grid-cols-2 items-center gap-x-4 gap-y-2 border-t border-(--tmb-line) py-3 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1.2fr)_7rem]" data-signal={row.key}>
    <a href={row.href} className="tmb-link min-w-0 text-sm font-medium">
      {row.name}
    </a>
    <dl className="order-3 col-span-2 grid grid-cols-2 gap-x-4 lg:order-none lg:col-span-1">
      <Figure {...row.latest} />
      <Figure {...row.usual} />
    </dl>
    <State tone={row.tone} state={row.state} detail={row.detail} />
    <div className="order-4 min-w-0 lg:order-none">{row.course && <Sparkline {...row.course} />}</div>
    <div className="order-5 min-w-0 text-sm lg:order-none">
      {row.work && (
        <a href={row.work.href} className="tmb-link" aria-label={row.work.name} data-signal-work="">
          {row.work.words}
        </a>
      )}
    </div>
  </li>
);

/** The icon before the sentence, whose words say what it shows. */
export function HeadlineMark({ tone }: { tone: SignalTone }) {
  const { icon: Glyph, tone: colour } = SIGNAL_TONE[tone];
  return <Glyph size={24} aria-hidden="true" className={`${toneClass(colour)} shrink-0 text-(--tone-text)`} />;
}

export function SignalsBody({ headline, rows, waiting }: Pick<SignalsModel, 'headline' | 'rows' | 'waiting'>) {
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        <span className="mt-1 flex shrink-0">
          <HeadlineMark tone={headline.tone} />
        </span>
        <div className="min-w-0 space-y-1.5">
          <p className="text-xl font-semibold text-balance text-fg sm:text-2xl" data-signals-headline={headline.tone}>
            {headline.words}
          </p>
          <div className="flex items-center gap-2 text-sm text-fg-muted">
            <HelpToggletip term="How this is worked out" text={SIGNALS_HELP} />
            Steady means unchanged, not good.
          </div>
        </div>
      </div>
      <ul className="min-w-0">
        {rows.map((row) => (
          <Row key={row.key} row={row} />
        ))}
      </ul>
      <p className="flex items-center gap-2 border-t border-(--tmb-line) pt-3 text-sm text-fg-muted" data-signals-waiting="">
        <PersonIcon size={16} aria-hidden="true" />
        <a href={waiting.href} className="tmb-link">
          {waiting.words}
        </a>
      </p>
    </div>
  );
}

export function SignalsCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightSignals>('signals', scope);
  return (
    <InsightCard title="Signals" subtitle="Your latest work against the work before it" q={q} scope={scope} ignoredFilters={IGNORED_FILTERS.signals} model={signalsModel}>
      {(m) => <SignalsBody {...m} />}
    </InsightCard>
  );
}

// The period every chart reads: a preset, or Custom Dates with a From and a To date applied on blur
// or Enter. A From after its To, a date after today or a date not whole is refused in words beside
// the dates, and the address keeps the last good period.
import { AlertIcon } from '@primer/octicons-react';
import { type KeyboardEvent, useEffect, useId, useState } from 'react';
import { FIELD, goQuery } from '../../shared/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { addDays, datesRefusal, type InsightPeriod, PERIOD_CHOICES, PERIOD_NAMES, type PeriodChoice, periodChanges, type PeriodNames, periodSpan, type PresetKey, spanWords } from './period.ts';

const SEGMENTS = PERIOD_CHOICES.map(({ value, label }) => ({ value, label }));

/** The Custom Dates a click on that segment applies: the span in force, the last 30 days for All Time. */
function customFrom(period: InsightPeriod, today: string): InsightPeriod {
  const span = periodSpan(period, today);
  return { preset: 'custom', from: span.from ?? addDays(today, -29), to: span.to };
}

/** One period's presets and Custom Dates, kept in the address under `names`; `label` names the period to assistive tech. */
export function PeriodControl({ period, today, names = PERIOD_NAMES, label = 'Period' }: { period: InsightPeriod; today: string; names?: PeriodNames; label?: string }) {
  const choose = (value: PeriodChoice) =>
    goQuery(periodChanges(value === 'custom' ? customFrom(period, today) : { preset: value as PresetKey }, names));
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2" data-period-control={names.days}>
      <div className="-m-1 max-w-[calc(100%+var(--spacing)*2)] overflow-x-auto p-1" data-period-presets="">
        <SegmentedControl label={label} segments={SEGMENTS} value={period.preset} onChange={choose} />
      </div>
      {period.preset === 'custom' && <CustomDates from={period.from} to={period.to} today={today} names={names} label={label} />}
    </div>
  );
}

function CustomDates({ from, to, today, names, label }: { from: string; to: string; today: string; names: PeriodNames; label: string }) {
  const [draft, setDraft] = useState({ from, to });
  const [refusal, setRefusal] = useState<string | null>(null);
  const messageId = useId();
  useEffect(() => {
    setDraft({ from, to });
    setRefusal(null);
  }, [from, to]);
  const apply = () => {
    if (draft.from === from && draft.to === to) return setRefusal(null);
    const why = datesRefusal(draft.from, draft.to, today);
    setRefusal(why);
    if (why === null) goQuery(periodChanges({ preset: 'custom', from: draft.from, to: draft.to }, names));
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      apply();
    }
  };
  const input = (key: 'from' | 'to', label: string) => (
    <label className="flex items-center gap-2 text-sm text-fg-muted">
      {label}
      <input
        type="date"
        name={names[key]}
        value={draft[key]}
        max={today}
        aria-invalid={refusal !== null}
        aria-describedby={refusal ? messageId : undefined}
        onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
        onBlur={apply}
        onKeyDown={onKeyDown}
        className={`${FIELD} w-auto`}
      />
    </label>
  );
  return (
    <>
      <div role="group" aria-label={label === 'Period' ? 'Custom dates' : `${label}: custom dates`} className="flex flex-wrap items-center gap-x-3 gap-y-2" data-custom-dates="">
        {input('from', 'From')}
        {input('to', 'To')}
      </div>
      {refusal && (
        <p id={messageId} role="alert" className="flex basis-full items-center gap-1.5 text-sm text-fg" data-period-refusal="">
          <AlertIcon size={14} aria-hidden="true" className="shrink-0 text-fg-muted" />
          <span>
            {refusal} The charts still show {spanWords(from, to)}.
          </span>
        </p>
      )}
    </>
  );
}

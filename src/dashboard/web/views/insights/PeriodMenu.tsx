// The period every chart reads, folded into one button that says the current choice in words and opens
// one setting at a time: Mode, Range, or each period's range in Compare Periods, and Group by. Custom
// Dates holds a From and a To date applied on blur or Enter. A From after its To, a date after today
// or a date not whole is refused in words beside the dates, and the address keeps the last good period.
import { AlertIcon, ArrowSwitchIcon, CalendarIcon, ColumnsIcon, GraphIcon, HistoryIcon } from '@primer/octicons-react';
import { type KeyboardEvent, useEffect, useId, useState } from 'react';
import { FIELD, goQuery } from '../../shared/index.ts';
import { Button, ChoiceGroup, type MenuSetting, SettingsMenu } from '../../ui/index.ts';
import { type InsightMode, MODE_CHOICES, modeChanges, PERIOD_1, PERIOD_2, periodSummary, swapChanges } from './compare.ts';
import { addDays, BASELINE_NAMES, datesRefusal, type InsightPeriod, PERIOD_CHOICES, PERIOD_NAMES, type PeriodChoice, periodChanges, type PeriodNames, periodSpan, type PresetKey, spanWords } from './period.ts';
import { GRANULARITY_CHOICES, GRANULARITY_PARAM, type InsightScope, useGranularity } from './reads.ts';

const nameOf = (choices: readonly { value: string; label: string }[], value: string) => choices.find((c) => c.value === value)!.label;

export function PeriodMenu({ scope, mode, period1 }: { scope: InsightScope; mode: InsightMode; period1: InsightPeriod }) {
  const { period, today } = scope;
  const by = useGranularity(scope);
  const comparing = mode === 'compare';
  const rows: MenuSetting[] = [
    {
      key: 'mode',
      label: 'Mode',
      icon: ColumnsIcon,
      current: nameOf(MODE_CHOICES, mode),
      choices: (
        <>
          <ChoiceGroup label="Mode" choices={MODE_CHOICES} value={mode} onPick={(next) => goQuery(modeChanges(next))} />
          {comparing && (
            <Button size="small" leadingVisual={ArrowSwitchIcon} onClick={() => goQuery(swapChanges(period1, period))} data-compare-swap="">
              Swap periods
            </Button>
          )}
        </>
      ),
    },
    ...(comparing ? [rangeSetting({ key: 'baseline', label: PERIOD_1, icon: HistoryIcon, period: period1, today, names: BASELINE_NAMES })] : []),
    rangeSetting({ key: 'range', label: comparing ? PERIOD_2 : 'Range', icon: CalendarIcon, period, today, names: PERIOD_NAMES }),
    {
      key: 'by',
      label: 'Group by',
      icon: GraphIcon,
      current: by === undefined ? "Set by the period's length" : nameOf(GRANULARITY_CHOICES, by),
      choices: <ChoiceGroup label="Group by" choices={GRANULARITY_CHOICES} value={by} onPick={(next) => goQuery({ [GRANULARITY_PARAM]: next })} />,
    },
  ];
  return <SettingsMenu name="Period" icon={CalendarIcon} summary={periodSummary(mode, period1, period, today, by)} rows={rows} />;
}

type RangeProps = { period: InsightPeriod; today: string; names: PeriodNames; label: string };

const rangeSetting = ({ key, icon, ...range }: RangeProps & Pick<MenuSetting, 'key' | 'icon'>): MenuSetting => ({
  key,
  icon,
  label: range.label,
  current: range.period.preset === 'custom' ? spanWords(range.period.from, range.period.to) : nameOf(PERIOD_CHOICES, range.period.preset),
  choices: <RangeChoices {...range} />,
});

/** The Custom Dates a click on that segment applies: the span in force, the last 30 days for All Time. */
function customFrom(period: InsightPeriod, today: string): InsightPeriod {
  const span = periodSpan(period, today);
  return { preset: 'custom', from: span.from ?? addDays(today, -29), to: span.to };
}

function RangeChoices({ period, today, names, label }: RangeProps) {
  const choose = (value: PeriodChoice) =>
    goQuery(periodChanges(value === 'custom' ? customFrom(period, today) : { preset: value as PresetKey }, names));
  return (
    <>
      <ChoiceGroup label={label} choices={PERIOD_CHOICES} value={period.preset} onPick={choose} />
      {period.preset === 'custom' && <CustomDates from={period.from} to={period.to} today={today} names={names} label={label} />}
    </>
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
    <label className="grid w-full grid-cols-[2.5rem_1fr] items-center gap-2 text-sm text-fg-muted">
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
        className={`${FIELD} min-w-0`}
      />
    </label>
  );
  return (
    <>
      <div role="group" aria-label={`${label}: custom dates`} className="flex w-0 min-w-full flex-col gap-2 px-2" data-custom-dates="">
        {input('from', 'From')}
        {input('to', 'To')}
      </div>
      {refusal && (
        <p id={messageId} role="alert" className="flex w-0 min-w-full items-center gap-1.5 text-sm text-fg" data-period-refusal="">
          <AlertIcon size={14} aria-hidden="true" className="shrink-0 text-fg-muted" />
          <span>
            {refusal} The charts still show {spanWords(from, to)}.
          </span>
        </p>
      )}
    </>
  );
}

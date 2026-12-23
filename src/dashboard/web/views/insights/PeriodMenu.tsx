// The period every chart reads, folded into one button that says the current choice in words and opens on
// one calendar: a period saved there is the single period, two are Compare Periods with Period 1 as the
// baseline. Group by is the menu's other setting.
import { CalendarIcon, GraphIcon } from '@primer/octicons-react';
import type { InsightThroughput } from '../../api/index.ts';
import { goQuery } from '../../shared/index.ts';
import { ChoiceGroup, type MenuSetting, RangeCalendar, SettingsMenu } from '../../ui/index.ts';
import { type InsightMode, MAX_PERIODS, PERIOD_1, PERIOD_2, periodSummary, savedChanges } from './compare.ts';
import { NO_FILTERS } from './filters.ts';
import { fixedRanges, type InsightPeriod, periodName, periodOfPick, pickedOf } from './period.ts';
import { GRANULARITY_CHOICES, GRANULARITY_PARAM, type InsightScope, useGranularity, useInsight } from './reads.ts';

const CALENDAR = 'range';

export function PeriodMenu({ scope, mode, period1 }: { scope: InsightScope; mode: InsightMode; period1: InsightPeriod }) {
  const { period, today } = scope;
  const by = useGranularity(scope);
  const comparing = mode === 'compare';
  const rows: MenuSetting[] = [
    {
      key: CALENDAR,
      label: 'Range',
      icon: CalendarIcon,
      current: comparing ? `${PERIOD_1}, ${periodName(period1)}; ${PERIOD_2}, ${periodName(period)}` : periodName(period),
      holdsDraft: true,
      choices: (close) => <PeriodCalendar periods={comparing ? [period1, period] : [period]} scope={scope} onSaved={close} />,
    },
    {
      key: 'by',
      label: 'Group by',
      icon: GraphIcon,
      current: GRANULARITY_CHOICES.find((c) => c.value === by)?.label ?? "Set by the period's length",
      choices: <ChoiceGroup label="Group by" choices={GRANULARITY_CHOICES} value={by} onPick={(next) => goQuery({ [GRANULARITY_PARAM]: next })} />,
    },
  ];
  return <SettingsMenu name="Period" icon={CalendarIcon} summary={periodSummary(mode, period1, period, today, by)} rows={rows} opensAt={CALENDAR} />;
}

/** The first day of any row an All Time read counts; undefined until the read answers. */
function useFirstDay(scope: InsightScope): string | undefined {
  const allTime = useInsight<InsightThroughput>('throughput', { ...scope, period: { preset: 'all' }, filters: NO_FILTERS, by: 'week' });
  return allTime.data?.buckets[0]?.from;
}

function PeriodCalendar({ periods, scope, onSaved }: { periods: readonly InsightPeriod[]; scope: InsightScope; onSaved: () => void }) {
  const { today } = scope;
  const firstDay = useFirstDay(scope) ?? null;
  return (
    <RangeCalendar
      today={today}
      firstDay={firstDay}
      fixed={fixedRanges(today, firstDay)}
      periods={periods.map(pickedOf)}
      max={MAX_PERIODS}
      fullReason="Insights compares two periods at most. Remove one to add another."
      onSave={(picked) => {
        goQuery(savedChanges(picked.map((pick) => periodOfPick(pick, today))));
        onSaved();
      }}
    />
  );
}

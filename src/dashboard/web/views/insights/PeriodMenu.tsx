// The period every chart reads, collapsed into one button that says the current choice in words and opens on
// one calendar: a period saved there is the single period, two or more are Compare Periods with Period 1
// as the baseline. Group by is the menu's other setting.
import { CalendarIcon, GraphIcon } from '@primer/octicons-react';
import { Fragment } from 'react';
import type { InsightThroughput } from '../../api/index.ts';
import { goQuery } from '../../shared/index.ts';
import { ChoiceGroup, ColourMark, type MenuSetting, periodColour, RangeCalendar, SettingsMenu } from '../../ui/index.ts';
import { periodSummary, periodSummaryParts, periodTitle, type SummaryPart } from './compare.ts';
import { NO_FILTERS } from './filters.ts';
import { presetRanges, type InsightPeriod, MAX_PERIODS, periodName, periodOfPick, pickedOf, savedChanges } from './period.ts';
import { granularityChoices, GRANULARITY_PARAM, type InsightScope, useGranularity, useInsight } from './reads.ts';

const CALENDAR = 'range';

/** The period button's words, a period's colour before the name of each one compared. */
export const PeriodSummary = ({ parts }: { parts: readonly SummaryPart[] }) =>
  parts.map(({ words, place }, i) => (
    <Fragment key={i}>
      {place !== undefined && <ColourMark colour={periodColour(place)} />}
      {words}
    </Fragment>
  ));

export function PeriodMenu({ scope }: { scope: InsightScope }) {
  const { period, compared, today } = scope;
  const by = useGranularity(scope);
  const choices = granularityChoices(scope);
  const comparing = compared.length > 0;
  const rows: MenuSetting[] = [
    {
      key: CALENDAR,
      label: 'Range',
      icon: CalendarIcon,
      current: comparing ? compared.map((held, place) => `${periodTitle(place)}, ${periodName(held)}`).join('; ') : periodName(period),
      holdsDraft: true,
      choices: (close) => <PeriodCalendar periods={comparing ? compared : [period]} scope={scope} onSaved={close} />,
    },
    {
      key: 'by',
      label: 'Group by',
      icon: GraphIcon,
      current: choices.find((c) => c.value === by)?.label ?? "Set by the period's length",
      choices: <ChoiceGroup label="Group by" choices={choices} value={by} onPick={(next) => goQuery({ [GRANULARITY_PARAM]: next })} />,
    },
  ];
  return <SettingsMenu name="Period" icon={CalendarIcon} summary={periodSummary(period, compared, today, by)} summaryContent={<PeriodSummary parts={periodSummaryParts(period, compared, today, by)} />} rows={rows} opensAt={CALENDAR} />;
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
      presets={presetRanges(today, firstDay)}
      periods={periods.map(pickedOf)}
      max={MAX_PERIODS}
      fullReason={`Insights compares ${MAX_PERIODS} periods at most. Remove one to add another.`}
      onSave={(picked) => {
        goQuery(savedChanges(picked.map((pick) => periodOfPick(pick, today))));
        onSaved();
      }}
    />
  );
}

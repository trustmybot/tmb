// The period every chart reads, collapsed into one button that says the current choice in words and opens on
// one calendar: a period saved there is the single period, two or more are Compare Periods with Period 1
// as the baseline. Group by is the menu's other setting.
import { CalendarIcon, GraphIcon, IterationsIcon } from '@primer/octicons-react';
import { Fragment } from 'react';
import type { InsightThroughput } from '../../api/index.ts';
import { goQuery } from '../../shared/index.ts';
import { Button, ChoiceGroup, ColourMark, type MenuSetting, periodColour, RangeCalendar, SettingsMenu } from '../../ui/index.ts';
import { periodSummaryParts, periodTitle, type SummaryPart } from './compare.ts';
import { NO_FILTERS } from './filters.ts';
import { presetRanges, type InsightPeriod, MAX_PERIODS, periodName, periodOfPick, periodSpan, pickedOf, savedChanges } from './period.ts';
import { splitChanges, splitWords } from './split.ts';
import { granularityChoices, GRANULARITY_PARAM, type InsightScope, useGranularity, useInsight } from './reads.ts';

const CALENDAR = 'range';
const SPLIT = 'split';

/** The period button's words, a period's colour before the name of each one compared. */
export const PeriodSummary = ({ parts }: { parts: readonly SummaryPart[] }) =>
  parts.map(({ words, place }, i) => (
    <Fragment key={i}>
      {place !== undefined && <ColourMark colour={periodColour(place)} />}
      {words}
    </Fragment>
  ));

/** `isGrouped` says whether any card shown groups its figures by day or week. */
export function PeriodMenu({ scope, isGrouped }: { scope: InsightScope; isGrouped: boolean }) {
  const { period, compared, today, split } = scope;
  const granularity = useGranularity(scope);
  const by = isGrouped ? granularity : undefined;
  const choices = granularityChoices(scope);
  const comparing = compared.length > 0;
  const grouping: MenuSetting = {
    key: 'by',
    label: 'Group by',
    icon: GraphIcon,
    current: choices.find((c) => c.value === by)?.label ?? "Set by the period's length",
    choices: <ChoiceGroup label="Group by" choices={choices} value={by} onPick={(next) => goQuery({ [GRANULARITY_PARAM]: next })} />,
  };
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
      key: SPLIT,
      label: 'Before and after a date',
      icon: IterationsIcon,
      current: split === null ? 'None, on Summary' : splitWords(split).replace('before and after ', ''),
      holdsDraft: true,
      choices: (close) => <SplitCalendar scope={scope} onSaved={close} />,
    },
    ...(isGrouped ? [grouping] : []),
  ];
  const chosen = [...periodSummaryParts(period, compared, today, by), ...(split === null ? [] : [{ words: ` · ${splitWords(split)}` }])];
  return <SettingsMenu name="Period" icon={CalendarIcon} summary={chosen.map(({ words }) => words).join('')} summaryContent={<PeriodSummary parts={chosen} />} rows={rows} opensAt={split === null ? CALENDAR : SPLIT} />;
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
        goQuery({ ...splitChanges(null), ...savedChanges(picked.map((pick) => periodOfPick(pick, today))) });
        onSaved();
      }}
    />
  );
}

/** Picks the date Summary's signals are read before and after: one day alone runs through today, two days are the range after it. */
function SplitCalendar({ scope, onSaved }: { scope: InsightScope; onSaved: () => void }) {
  const { today, split } = scope;
  const firstDay = useFirstDay(scope) ?? null;
  const save = (next: Parameters<typeof splitChanges>[0]) => {
    goQuery(splitChanges(next));
    onSaved();
  };
  return (
    <div className="space-y-2">
      <p className="text-sm text-fg-muted">Pick the date something changed, or the first and last day after it. Summary sets those days against as many right before.</p>
      <RangeCalendar
        today={today}
        firstDay={firstDay}
        presets={presetRanges(today, firstDay).filter(({ group }) => group !== null)}
        periods={[]}
        max={1}
        fullReason="Summary takes one date. Remove it to pick another."
        fromOneDay={{ name: 'After', openEnd: 'today' }}
        onSave={([picked]) => {
          const period = picked && periodOfPick(picked, today);
          if (period) {
            const { from, to } = periodSpan(period, today);
            save({ from: from!, to });
          }
        }}
      />
      {split !== null && (
        <Button size="small" onClick={() => save(null)} data-split-clear="">
          Clear the date
        </Button>
      )}
    </div>
  );
}

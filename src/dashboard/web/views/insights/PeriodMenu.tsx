// The period every chart reads, collapsed into one button that says the current choice in words and opens straight on
// one calendar: a period saved there is the single period, two or more are Compare Periods with Period 1
// as the baseline.
import { CalendarIcon } from '@primer/octicons-react';
import { Fragment } from 'react';
import { dayOfPlace } from '../../../../local-times.ts';
import type { InsightThroughput } from '../../api/index.ts';
import { goQuery } from '../../shared/index.ts';
import { Button, ColourMark, periodColour, RangeCalendar, SettingsMenu } from '../../ui/index.ts';
import { periodSummaryParts, type SummaryPart } from './compare.ts';
import { NO_FILTERS } from './filters.ts';
import { defaultChanges, MAX_PERIODS, periodOfPick, pickedOf, presetRanges, savedChanges } from './period.ts';
import { type InsightScope, useInsight } from './reads.ts';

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
  const parts = periodSummaryParts(scope.period, scope.compared, scope.today);
  const summary = parts.map(({ words }) => words).join('');
  const calendar = { key: CALENDAR, label: 'Range', icon: CalendarIcon, current: summary, holdsDraft: true, choices: (close: () => void) => <PeriodCalendar scope={scope} onDone={close} /> };
  return <SettingsMenu name="Period" icon={CalendarIcon} summary={summary} summaryContent={<PeriodSummary parts={parts} />} rows={[calendar]} opensAt={CALENDAR} />;
}

/** The first day of any row an All Time read counts; undefined until the read answers. */
function useFirstDay(scope: InsightScope): string | undefined {
  const first = useInsight<InsightThroughput>('throughput', { ...scope, period: { preset: 'all' }, filters: NO_FILTERS }).data?.buckets[0]?.from;
  return first && dayOfPlace(first);
}

function PeriodCalendar({ scope, onDone }: { scope: InsightScope; onDone: () => void }) {
  const { period, compared, today, isPicked } = scope;
  const firstDay = useFirstDay(scope) ?? null;
  const leaveWith = (changes: Record<string, string | null>) => {
    goQuery(changes);
    onDone();
  };
  return (
    <>
      <RangeCalendar
        today={today}
        firstDay={firstDay}
        presets={presetRanges(today, firstDay)}
        periods={(compared.length > 0 ? compared : [period]).map(pickedOf)}
        max={MAX_PERIODS}
        fullReason={`Insights compares ${MAX_PERIODS} periods at most. Remove one to add another.`}
        onSave={(picked) => leaveWith(savedChanges(picked.map((pick) => periodOfPick(pick, today))))}
      />
      {isPicked && (
        <Button size="small" onClick={() => leaveWith(defaultChanges())} data-period-default="">
          Back to default
        </Button>
      )}
    </>
  );
}

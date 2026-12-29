// Where a mark that counts runs or tasks leads: Runs & Gates or Tasks, filtered to what the mark stands
// for, the card's own period and filters with the mark's group and column narrowed further.
import { timeRangeText } from '../../../../local-times.ts';
import { NO_VALUE, pageHref } from '../../shared/index.ts';
import type { ChartLink } from '../../ui/index.ts';
import { filterParams, intentParams } from './filters.ts';
import { plural } from './format.ts';
import { periodSpan } from './period.ts';
import type { InsightScope } from './reads.ts';

export type DrillScope = Pick<InsightScope, 'period' | 'filters' | 'today'>;

type Span = { from: string; to: string };

/** What a mark holds beside its card's scope: a value per field of the list, or several, null for the rows that name none, and the column's own days or hour. */
export interface MarkGroup {
  values?: Partial<Record<'role' | 'vendor' | 'family' | 'model' | 'model_id' | 'host' | 'outcome' | 'stop_cause', string | null | readonly string[]>>;
  bucket?: Span;
}

/** The stretch of time a mark covers: its column's, else the whole period's, none for All Time. */
function rangeParams(name: string, { period, today }: DrillScope, bucket?: Span): Array<[string, string]> {
  const { from, to } = bucket ?? periodSpan(period, today);
  return from === null ? [] : [[name, timeRangeText({ from, to })]];
}

const opens = (count: number, noun: string, page: string) => `Opens ${count === 1 ? 'this' : 'these'} ${plural(count, noun)} in ${page}`;

/** The runs a mark counts, `count` of them, on Runs & Gates. */
export function runsLink(scope: DrillScope, count: number, { values = {}, bucket }: MarkGroup = {}): ChartLink {
  const own = Object.entries(values).flatMap(([field, value]) => [value ?? NO_VALUE].flat().map((one): [string, string] => [field, one]));
  const kept = filterParams(scope.filters).filter(([field]) => !(field in values));
  return { href: pageHref('runs', [['kind', 'run'], ...kept, ...own, ...rangeParams('started', scope, bucket)]), name: opens(count, 'run', 'Runs & Gates') };
}

/** The tasks closed in a column, `count` of them, on Tasks. */
export const closedTasksLink = (scope: DrillScope, count: number, bucket: Span): ChartLink => ({ href: pageHref('tasks', [...intentParams(scope.filters), ...rangeParams('closed', scope, bucket)]), name: opens(count, 'task', 'Tasks') });

// The task tokens read as the Tokens per task card draws it: one column per task that ended, oldest first,
// in one strip per period on a shared scale, a task with no recorded value an empty slot and never a zero.
import type { InsightTaskTokens, TaskTokens } from '../../api/index.ts';
import type { ChartTable, ColumnCategory, ColumnChartProps, Series } from '../../ui/index.ts';
import { periodLabel, seriesOfPeriod } from './compare.ts';
import { exactCount, instantDay, instantWords, NOT_MEASURED, percentWords, plural, sampleWords, shortCount, withoutFullStop } from './format.ts';
import { type CardModel, CLOSED_TASKS, joined, notMeasuredNote, TOKEN_MEASURES, type TokenMeasure, type TokensFigure, tokensFigureTitle } from './mappings.ts';
import { type InsightPeriod, periodPhrase } from './period.ts';
import { taskRowLink } from './rework.ts';

type Figure = { words: string; valueOf: (task: TaskTokens) => number | null; format: (value: number) => string; exact: (value: number) => string; fractional?: boolean };

const counted = (words: string, valueOf: Figure['valueOf']): Figure => ({ words, valueOf, format: shortCount, exact: (value) => `${exactCount(value)} ${words}` });

const kindFigure = (kind: TokenMeasure): Figure => counted(TOKEN_MEASURES.find((t) => t.measure === kind)!.words, ({ tokens }) => tokens?.[kind] ?? null);

function cacheShare({ tokens }: TaskTokens): number | null {
  if (tokens === null) return null;
  const prompt = tokens.input + tokens.cacheRead + tokens.cacheWrite;
  return prompt === 0 ? null : tokens.cacheRead / prompt;
}

const FIGURES: Record<TokensFigure, Figure> = {
  output: kindFigure('output'),
  input: kindFigure('input'),
  cacheRead: kindFigure('cacheRead'),
  cacheWrite: kindFigure('cacheWrite'),
  total: counted('tokens', ({ tokens }) => tokens && tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite),
  cacheShare: { words: 'cache read share', valueOf: cacheShare, format: percentWords, exact: (value) => `${percentWords(value)} of its prompt tokens read from the cache`, fractional: true },
  toolUses: counted('tool uses', ({ toolCalls }) => toolCalls),
};

export interface TaskStrip {
  key: string;
  title: string;
  chart: ColumnChartProps;
}

export interface TaskTokensModel extends CardModel {
  /** One strip per period, Period 1 first, under the period's name; one alone in Single Period. */
  strips: TaskStrip[];
  /** The top of every strip's value axis. */
  max: number;
  /** What else the card says of its strips, a sentence each. */
  remarks: string[];
}

const runsWords = ({ runs, notMeasured }: TaskTokens) => (runs === 0 ? 'no run recorded' : notMeasured > 0 ? `${exactCount(notMeasured)} of ${plural(runs, 'run')} not measured` : `on ${plural(runs, 'run')}`);

/** The figure of each task that ended, as the Tokens card's switch names it; periods are told apart by their names over their strips. */
export function taskTokens(read: InsightTaskTokens, period: InsightPeriod, figure: TokensFigure): TaskTokensModel {
  const { words, valueOf, format, exact, fractional } = FIGURES[figure];
  const title = tokensFigureTitle(figure);
  const comparing = read.periods.length > 1;
  const nameOf = (place: number) => (comparing ? `${periodLabel(place)}: ` : '');
  const strips = read.periods.map((held, place): TaskStrip => {
    const series: Series = comparing ? seriesOfPeriod(held, place) : { key: 'task', label: words, slot: 0 };
    const categories = held.tasks.map((task): ColumnCategory => {
      const value = valueOf(task);
      const column = { key: task.id, label: withoutFullStop(task.title), axis: { text: instantDay(task.endedAt) }, basis: `ended ${instantWords(task.endedAt)}, ${runsWords(task)}` };
      return value === null ? { ...column, values: {}, notMeasured: true } : { ...column, values: { [series.key]: value }, links: { [series.key]: taskRowLink(task) } };
    });
    return { key: series.key, title: series.label, chart: { label: `${nameOf(place)}${plural(held.tasks.length, 'task')}, oldest first, each column its ${words}.`, series: [series], categories, format, tipFormat: exact, fractionalTicks: fractional } };
  });
  const tasks = read.periods.flatMap((held, place) => held.tasks.map((task) => ({ task, place, value: valueOf(task) })));
  const drawn = tasks.flatMap(({ task, value }) => (value === null ? [] : [{ task, value }]));
  const most = drawn.reduce<(typeof drawn)[number] | null>((best, held) => (best === null || held.value > best.value ? held : best), null);
  const empty = tasks.length - drawn.length;
  const ended = read.periods.reduce((sum, held) => sum + held.ended, 0);
  const table: ChartTable = {
    columns: ['Task', ...(comparing ? ['Period'] : []), 'Ended', title, 'Runs', 'Runs not measured'],
    rows: tasks.map(({ task, place, value }) => [task.title, ...(comparing ? [periodLabel(place)] : []), task.endedAt, value === null ? NOT_MEASURED : fractional ? percentWords(value) : value, task.runs, task.notMeasured]),
    rowLinks: tasks.map(({ task }) => taskRowLink(task)),
  };
  return {
    strips,
    max: Math.max(0, ...drawn.map(({ value }) => value)),
    empty: drawn.length === 0,
    emptyText: tasks.length > 0 ? `No task that ended ${comparing ? 'in these periods' : periodPhrase(period)} has ${words} recorded` : undefined,
    subtitle: `${title} of each task that ended, oldest first; press a column to open its task`,
    label: most === null ? `No task ended ${periodPhrase(period)}` : `${plural(ended, 'task')} ended ${comparing ? `in the ${exactCount(read.periods.length)} periods` : periodPhrase(period)}; the most in one: ${withoutFullStop(most.task.title)}, ${exact(most.value)}.`,
    table,
    basis: read.periods.map((held, place) => `${nameOf(place)}${sampleWords(held.ended, CLOSED_TASKS, read.minSample)}`).join('; '),
    note: joined(empty > 0 ? `${plural(empty, 'task')} with no ${words} recorded, each an empty slot, not a zero` : undefined, notMeasuredNote(read.notMeasured, 'closed task')),
    remarks: read.periods.flatMap((held, place) => (held.ended > held.tasks.length ? [`${nameOf(place)}the last ${exactCount(held.tasks.length)} of ${plural(held.ended, 'closed task')} to end are shown.`] : [])),
  };
}

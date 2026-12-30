// How a chart's table orders its rows by a column. Its cells are written for a reader, so a figure is
// read back from its words: "1,204", "60%", "+12.5%", "−3 pp", "USD 4.85", "1 h 5 min".
import { HOUR_MS, MINUTE_MS, SECOND_MS } from '../time.ts';
import type { SortDirection } from '../SortIcon.tsx';
import type { Cell, ChartTable } from './csv.ts';

export interface ColumnSort {
  /** The heading of the column. */
  column: string;
  direction: SortDirection;
}

interface Figure {
  unit: string;
  value: number;
}

const NUMBER = String.raw`[\d,]*\d(?:\.\d+)?`;
const COUNT = new RegExp(`^${NUMBER}$`);
const CHANGE_OR_SHARE = new RegExp(`^([+−-]?)(${NUMBER})(%| pp)`);
const MONEY = new RegExp(`^([A-Z]{3}) (${NUMBER})(?: to ${NUMBER})?$`);
const DURATION = /^(?:\d+ (?:h|min|s|ms)(?: |$))+$/;
const DURATION_PART = /(\d+) (h|min|s|ms)/g;
const UNIT_MS: Readonly<Record<string, number>> = { h: HOUR_MS, min: MINUTE_MS, s: SECOND_MS, ms: 1 };

const numberOf = (text: string) => Number(text.replaceAll(',', ''));

function figureOf(cell: Cell): Figure | null {
  if (typeof cell === 'number') return { unit: '', value: cell };
  if (COUNT.test(cell)) return { unit: '', value: numberOf(cell) };
  const share = CHANGE_OR_SHARE.exec(cell);
  if (share) return { unit: '%', value: (share[1] === '' || share[1] === '+' ? 1 : -1) * numberOf(share[2]!) };
  const money = MONEY.exec(cell);
  if (money) return { unit: money[1]!, value: numberOf(money[2]!) };
  if (DURATION.test(cell)) return { unit: 'time', value: [...cell.matchAll(DURATION_PART)].reduce((sum, [, count, unit]) => sum + Number(count) * UNIT_MS[unit!]!, 0) };
  return null;
}

/** Whether the cell is a figure and nothing more, not "60% (too few to compare)". */
const isFigure = (cell: Cell) => figureOf(cell) !== null && (typeof cell === 'number' || (CHANGE_OR_SHARE.exec(cell)?.[0] ?? cell) === cell);

/** Which columns hold figures alone, or words for one that is missing, such as "not measured"; the first names its row. */
export const figureColumns = ({ columns, rows }: ChartTable): boolean[] =>
  columns.map((_, at) => {
    const cells = rows.map((row) => row[at] ?? '');
    return at > 0 && cells.some(isFigure) && cells.every((cell) => isFigure(cell) || !/\d/.test(String(cell)));
  });

const NAMES = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** The places of the table's rows in the sort's order: figures by their size, then words, such as "not measured", after them in both directions; rows that tie keep the chart's order. */
export function sortedPlaces({ columns, rows }: ChartTable, sort: ColumnSort | null): number[] {
  const places = rows.map((_, place) => place);
  const at = sort === null ? -1 : columns.indexOf(sort.column);
  if (sort === null || at === -1) return places;
  const cells = rows.map((row) => ({ words: String(row[at] ?? ''), figure: figureOf(row[at] ?? '') }));
  const turn = sort.direction === 'asc' ? 1 : -1;
  return places.sort((a, b) => {
    const [one, other] = [cells[a]!, cells[b]!];
    if (one.figure === null || other.figure === null) return Number(one.figure === null) - Number(other.figure === null) || turn * NAMES.compare(one.words, other.words);
    return turn * (NAMES.compare(one.figure.unit, other.figure.unit) || one.figure.value - other.figure.value);
  });
}

/** What a press of a column's heading does next: up, then down, then back to the chart's own order. */
export function nextSort(sort: ColumnSort | null, column: string): ColumnSort | null {
  if (sort?.column !== column) return { column, direction: 'asc' };
  return sort.direction === 'asc' ? { column, direction: 'desc' } : null;
}

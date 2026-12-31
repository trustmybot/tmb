// What a card names in one line in place of drawing it, for resting on too few rows to compare; its table and CSV hold every row.
import type { ChartLink } from '../../ui/index.ts';

interface FewRow {
  key: string;
  name: string;
  /** What it rests on, such as "6 runs". */
  restsOn: string;
  link?: ChartLink;
}

export interface TooFew {
  /** What there are too few of, such as "runs". */
  things: string;
  rows: FewRow[];
}

/** The rows a card draws and those it only names. With none on enough it draws them all, as it would otherwise show nothing. */
export function foldFew<T>(rows: readonly T[], hasEnough: (row: T) => boolean): { drawn: T[]; few: T[] } {
  const drawn = rows.filter(hasEnough);
  return drawn.length === 0 ? { drawn: [...rows], few: [] } : { drawn, few: rows.filter((row) => !hasEnough(row)) };
}

/** A card's line of what it names alone; none when it draws every row. */
export const tooFewOf = (things: string, rows: FewRow[]): { tooFew?: TooFew } => (rows.length === 0 ? {} : { tooFew: { things, rows } });

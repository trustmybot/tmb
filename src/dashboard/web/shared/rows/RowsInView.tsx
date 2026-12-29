// The rows of a long list in the page, of which only those near the window are drawn.
import { type ReactNode, useCallback } from 'react';
import type { Row } from '../../api/index.ts';
import { HOLDS_STILL, nothingMeasured, ROWS_NOT_DRAWN, useRowsInView } from '../useRowsInView.ts';
import { rowId } from './selection.ts';

export { drawnSpans, isPassing } from '../../ui/index.ts';
export { spanBetween } from '../useRowsInView.ts';

/** A list of at most this many rows is drawn whole. */
export const DRAWN_WHOLE = 60;
/** How many rows a longer list draws before the page is looked at. */
const DRAWN_FIRST = 20;

/** What a row says of its place when not every row is drawn, for a screen reader. */
export type RowPlace = { 'aria-posinset': number; 'aria-setsize': number };

/** The lists' heights, kept while the page is open, so that coming back to a list finds it as long as it was left. */
const listsMeasured = nothingMeasured();

const listGap = (key: string, count: number, height: number) => <li key={key} aria-hidden="true" {...{ [ROWS_NOT_DRAWN]: count }} style={{ height }} />;

/** A list's rows in the page. `renderRow` keys its row by the row's id. */
export function RowsInView({ rows, renderRow }: { rows: readonly Row[]; renderRow: (row: Row, place?: RowPlace) => ReactNode }) {
  const count = rows.length;
  const renderAt = useCallback((row: Row, index?: number) => renderRow(row, index === undefined ? undefined : { 'aria-posinset': index + 1, 'aria-setsize': count }), [renderRow, count]);
  const { list, items, isShort } = useRowsInView<Row, HTMLUListElement>({
    rows,
    idOf: rowId,
    renderRow: renderAt,
    renderGap: listGap,
    drawnWhole: DRAWN_WHOLE,
    drawnFirst: DRAWN_FIRST,
    measured: listsMeasured,
  });
  return (
    <ul ref={list} role="list" style={isShort ? undefined : HOLDS_STILL}>
      {items}
    </ul>
  );
}

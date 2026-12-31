// Where the parts of the area level stand: the area's card between the block of those that use it and the
// block of those it uses, and to the right a column for the area and for each box open in it.
import { CGAP, CHEAD, CPAD, GRAPH_MARGIN, groupHeight } from './graphStyle.ts';

/** The width of the card and the two blocks, of a column, and the room at a block's sides its links run in. */
export const BLOCK_W = 464;
export const COLUMN_W = 312;
export const RAIL = 20;
export const CARD_H = 124;
/** A box's height and the gap between two. */
export const BOX_H = 42;
export const BOX_GAP = 4;
/** The height of the heading over a column's concepts of one kind. */
export const GROUP_HEAD_H = 22;
/** The room over and under the search at a column's head, and its own height in rem, that of `--tmb-ctl-h` in skin.css. */
export const SEARCH_ABOVE = 6;
export const SEARCH_BELOW = 12;
export const SEARCH_REM = 2.25;
/** The height the search takes with its room, on a page whose rem, which grows with the window, is so many px. */
export const searchHeight = (rem: number) => SEARCH_ABOVE + SEARCH_REM * rem + SEARCH_BELOW;
/** The room kept for the line under a column's boxes. */
export const FOOT_H = 44;
const LINK_H = 32;
const SPAN = 64;
const RAIL_X = 8;
const PER_ROW = 2;
/** A column grows down from where this many of its rows would stand level with what it opens from. */
const LEVEL_ROWS = 9;

const headingsHeight = (count: number) => count * (GROUP_HEAD_H + BOX_GAP);
const rowsHeight = (rows: number) => Math.max(1, rows) * (BOX_H + BOX_GAP) - BOX_GAP;
/** The most height a column's list takes before it scrolls in its own box: half a row shows that more follow. */
export const LIST_MAX_H = headingsHeight(1) + 9.5 * (BOX_H + BOX_GAP);
const listHeight = (rows: number) => CHEAD + rowsHeight(rows) + CPAD;
/** The height of a concept's column with so many steps in each of its dotted boxes, under the column's heading. */
export const stepsHeight = (boxes: readonly number[]) => CHEAD + boxes.reduce((height, steps) => height + groupHeight(steps) + CGAP, -CGAP);
const rowMiddle = (top: number, row: number) => top + CHEAD + row * (BOX_H + BOX_GAP) + BOX_H / 2;

export type AreaLayout = {
  x: number;
  usedByY: number;
  cardY: number;
  usesY: number;
  /** Each column's place, the point its line comes from, at the edge of a list whose open box is scrolled out of view, and the height at which it arrives. */
  columns: { x: number; y: number; from: { x: number; y: number }; toY: number }[];
  width: number;
  height: number;
};

/** An area's column: of so many rows with the box open at `openAt`, -1 when none is, `head` the height above them, and `headings` between them, `headingsToOpen` of those over the open one, its list `scrolled` so far. `atMost` rows, the most it may come to show, set where it stands, so that it stays there as a search shortens it. */
export type AreaColumnSize = { rows: number; atMost: number; openAt: number; head: number; headings: number; headingsToOpen: number; scrolled: number };
/** A concept's column: how many steps each of its dotted boxes holds. Nothing opens from it to its right. */
export type StepColumnSize = { boxes: readonly number[] };
export type ColumnSize = AreaColumnSize | StepColumnSize;

/** What a column's place depends on: the height it stands level by, its own, and how far down the box open in it is, now and with its list not scrolled. */
function heightsOf(size: ColumnSize): { level: number; own: number; open: number; openAtRest: number } {
  const most = listHeight(LEVEL_ROWS);
  if ('boxes' in size) {
    const own = stepsHeight(size.boxes);
    return { level: Math.min(own, most), own, open: 0, openAtRest: 0 };
  }
  const { rows, atMost, openAt, head, headings, headingsToOpen, scrolled } = size;
  const openInList = headingsHeight(headingsToOpen) + openAt * (BOX_H + BOX_GAP) + BOX_H / 2;
  const openWhen = (gone: number) => head + CHEAD + Math.min(Math.max(0, openInList - gone), LIST_MAX_H);
  return { level: Math.min(listHeight(atMost), most), own: head + CHEAD + Math.min(headingsHeight(headings) + rowsHeight(rows), LIST_MAX_H) + CPAD, open: openWhen(scrolled), openAtRest: openWhen(0) };
}

/** The layout for so many areas on each side and for these columns. */
export function areaLayout(usedBy: number, uses: number, columns: readonly ColumnSize[]): AreaLayout {
  const usedByY = GRAPH_MARGIN;
  const cardY = usedByY + listHeight(Math.ceil(usedBy / PER_ROW)) + LINK_H;
  const usesY = cardY + CARD_H + LINK_H;
  let from = { x: GRAPH_MARGIN + BLOCK_W, y: cardY + CARD_H / 2 };
  // A column stands level with where its box is at rest, so that scrolling the list moves the line alone.
  let rest = from.y;
  let height = usesY + listHeight(Math.ceil(uses / PER_ROW)) + GRAPH_MARGIN;
  const places = columns.map((size) => {
    const { level, own, open, openAtRest } = heightsOf(size);
    const x = from.x + SPAN;
    const y = Math.max(GRAPH_MARGIN, rest - level / 2);
    const place = { x, y, from, toY: Math.max(rest, y + CHEAD / 2) };
    from = { x: x + COLUMN_W - CPAD, y: y + open };
    rest = y + openAtRest;
    height = Math.max(height, y + own + FOOT_H + GRAPH_MARGIN);
    return place;
  });
  return { x: GRAPH_MARGIN, usedByY, cardY, usesY, columns: places, width: (places.at(-1)?.x ?? 0) + COLUMN_W + GRAPH_MARGIN, height };
}

/** The line between the card and the `i`th area of a side: along the block's nearer side, its arrow at the one used. */
export function neighbourLink({ x, usedByY, cardY, usesY }: AreaLayout, side: 'usedBy' | 'uses', i: number): string {
  const isLeft = i % PER_ROW === 0;
  const boxX = x + (isLeft ? RAIL : BLOCK_W - RAIL);
  const railX = x + (isLeft ? RAIL_X : BLOCK_W - RAIL_X);
  const y = rowMiddle(side === 'usedBy' ? usedByY : usesY, Math.floor(i / PER_ROW));
  return side === 'usedBy' ? `M${boxX},${y} H${railX} V${cardY}` : `M${railX},${cardY + CARD_H} V${y} H${boxX}`;
}

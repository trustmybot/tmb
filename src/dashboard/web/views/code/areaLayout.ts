// Where the parts of the area level stand: the area's card between the block of those that use it and the
// block of those it uses, and to the right a column for the area and for each box open in it.
import { CHEAD, CPAD, GRAPH_MARGIN } from './graphStyle.ts';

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
/** The height of the link at a column's head, and the room kept for the line under its boxes. */
export const CONNECTIONS_H = 26;
export const FOOT_H = 44;
const LINK_H = 32;
const SPAN = 64;
const RAIL_X = 8;
const PER_ROW = 2;
/** A column grows down from where this many of its rows would stand level with what it opens from. */
const LEVEL_ROWS = 9;

const listHeight = (rows: number) => CHEAD + Math.max(1, rows) * (BOX_H + BOX_GAP) - BOX_GAP + CPAD;
const headingsHeight = (count: number) => count * (GROUP_HEAD_H + BOX_GAP);
const rowMiddle = (top: number, row: number) => top + CHEAD + row * (BOX_H + BOX_GAP) + BOX_H / 2;

export type AreaLayout = {
  x: number;
  usedByY: number;
  cardY: number;
  usesY: number;
  /** Each column's place, the point its line comes from and the height at which it arrives. */
  columns: { x: number; y: number; from: { x: number; y: number }; toY: number }[];
  width: number;
  height: number;
};

/** A column of so many rows with the box open at `openAt`, -1 when none is, `head` the height above them, and `headings` between them, `headingsToOpen` of those over the open one. `atMost` rows, the most it may come to show, set where it stands, so that it stays there as a search shortens it. */
export type ColumnSize = { rows: number; atMost: number; openAt: number; head: number; headings: number; headingsToOpen: number };

/** The layout for so many areas on each side and for these columns. */
export function areaLayout(usedBy: number, uses: number, columns: readonly ColumnSize[]): AreaLayout {
  const usedByY = GRAPH_MARGIN;
  const cardY = usedByY + listHeight(Math.ceil(usedBy / PER_ROW)) + LINK_H;
  const usesY = cardY + CARD_H + LINK_H;
  let from = { x: GRAPH_MARGIN + BLOCK_W, y: cardY + CARD_H / 2 };
  let height = usesY + listHeight(Math.ceil(uses / PER_ROW)) + GRAPH_MARGIN;
  const places = columns.map(({ rows, atMost, openAt, head, headings, headingsToOpen }) => {
    const x = from.x + SPAN;
    const y = Math.max(GRAPH_MARGIN, from.y - listHeight(Math.min(atMost, LEVEL_ROWS)) / 2);
    const place = { x, y, from, toY: Math.max(from.y, y + CHEAD / 2) };
    from = { x: x + COLUMN_W - CPAD, y: head + headingsHeight(headingsToOpen) + rowMiddle(y, openAt) };
    height = Math.max(height, y + head + headingsHeight(headings) + listHeight(rows) + FOOT_H + GRAPH_MARGIN);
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

// The entity-relationship diagram's layout: the size of each table's entity from its text, the
// entities packed in rows so none overlaps another, and each foreign key's line between the edges
// of its two entities. Pure, so the page draws exactly what is measured here and a test can check it.
import type { Diagram, DiagramMark, DiagramTable } from '../../api/index.ts';
import { DIAGRAM_MARKS } from './types.ts';

/** Each mark in words, as the entity shows it. */
export const MARK_TEXT: Record<DiagramMark, string> = {
  [DIAGRAM_MARKS.notDefined]: 'Not defined in this repo',
  [DIAGRAM_MARKS.reshaped]: 'Reshaped by a statement',
  [DIAGRAM_MARKS.statedDifferently]: 'Stated differently by several statements',
};

/** The width of one character of the entity's monospace text, a little over 0.6em at 12px. */
export const CHAR = 7.5;
export const HEADER_H = 28;
export const ROW_H = 20;
export const MARK_H = 22;
/** Padding inside an entity, around its rows. */
export const PAD = 8;
/** Characters of a name or a type shown before it is cut with an ellipsis; the full text stays in the table. */
export const MAX_CHARS = 40;
const CELL_PAD = 12;
const KEYS_W = 5 * CHAR + CELL_PAD;
const NULL_W = 8 * CHAR + CELL_PAD;
/** Room between entities, wide enough for a line's label. */
export const GAP_X = 96;
export const GAP_Y = 64;
/** How much wider than tall the rows may run, as a share of a square of the same area. */
const ROW_STRETCH = 1.6;

export type ColumnWidths = { keys: number; name: number; type: number; nullity: number };
export type Entity = { name: string; x: number; y: number; w: number; h: number; widths: ColumnWidths };
export type LinkLine = { from: string; to: string; columns: string[]; referred: string[]; label: string; path: string; labelX: number; labelY: number };
export type DiagramLayout = { entities: Entity[]; links: LinkLine[]; width: number; height: number };

const shown = (text: string) => Math.min(text.length, MAX_CHARS);

/** What the entity shows for a column with no type. */
export const UNTYPED = 'untyped';

/** The columns of each table that are columns of a link from it: its foreign keys. */
export function foreignKeyColumns(diagram: Diagram): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const link of diagram.links) {
    const set = out.get(link.from) ?? new Set<string>();
    for (const column of link.columns) set.add(column);
    out.set(link.from, set);
  }
  return out;
}

/** The size of a table's entity and the widths of its four cells: keys, name, type and not null. */
export function entitySize(table: DiagramTable): { w: number; h: number; widths: ColumnWidths } {
  const longestName = Math.max(0, ...table.columns.map((c) => shown(c.name)));
  const longestType = Math.max(0, ...table.columns.map((c) => shown(c.type || UNTYPED)));
  const widths: ColumnWidths = { keys: KEYS_W, name: longestName * CHAR + CELL_PAD, type: longestType * CHAR + CELL_PAD, nullity: NULL_W };
  const rows = table.columns.length === 0 ? 0 : widths.keys + widths.name + widths.type + widths.nullity;
  const header = shown(table.name) * CHAR + 2 * CELL_PAD;
  const marks = Math.max(0, ...table.marks.map((m) => MARK_TEXT[m].length * CHAR + 2 * CELL_PAD));
  const w = Math.ceil(Math.max(rows, header, marks, 120) + 2 * PAD);
  const h = HEADER_H + table.marks.length * MARK_H + table.columns.length * ROW_H + PAD;
  if (rows > 0 && rows < w - 2 * PAD) widths.name += w - 2 * PAD - rows;
  return { w, h, widths };
}

/**
 * The tables in the order they are placed: each group of linked tables together, the largest group
 * first, walked out from its most linked table so a table sits near the tables it links to.
 */
export function placementOrder(diagram: Diagram): string[] {
  const names = diagram.tables.map((t) => t.name);
  const known = new Set(names);
  const near = new Map<string, string[]>(names.map((n) => [n, []]));
  for (const link of diagram.links) {
    if (!known.has(link.from) || !known.has(link.to) || link.from === link.to) continue;
    near.get(link.from)!.push(link.to);
    near.get(link.to)!.push(link.from);
  }
  const degree = (n: string) => near.get(n)!.length;
  const seen = new Set<string>();
  const groups: string[][] = [];
  // Most linked first, then by name, so one diagram always gives one order.
  const starts = [...names].sort((a, b) => degree(b) - degree(a) || (a < b ? -1 : a > b ? 1 : 0));
  for (const start of starts) {
    if (seen.has(start)) continue;
    const group: string[] = [];
    const queue = [start];
    seen.add(start);
    while (queue.length > 0) {
      const at = queue.shift()!;
      group.push(at);
      const next = [...new Set(near.get(at)!)].filter((n) => !seen.has(n)).sort((a, b) => degree(b) - degree(a) || (a < b ? -1 : 1));
      for (const n of next) {
        seen.add(n);
        queue.push(n);
      }
    }
    groups.push(group);
  }
  return groups.sort((a, b) => b.length - a.length).flat();
}

type Point = { x: number; y: number };

/** Where the line from a box's center toward `toward` leaves the box. */
function edgePoint(box: Entity, toward: Point): Point {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const dx = toward.x - cx;
  const dy = toward.y - cy;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };
  const scale = Math.min(dx === 0 ? Infinity : box.w / 2 / Math.abs(dx), dy === 0 ? Infinity : box.h / 2 / Math.abs(dy));
  return { x: cx + dx * scale, y: cy + dy * scale };
}

const round = (n: number) => Math.round(n * 10) / 10;

/** The line of a link: straight between two entities, bowed apart when several join one pair, a loop on its right side for a table that links to itself. */
function linkLine(from: Entity, to: Entity, nth: number, of: number): { path: string; labelX: number; labelY: number } {
  if (from === to) {
    const x = from.x + from.w;
    const y1 = from.y + Math.min(HEADER_H / 2, from.h / 3);
    const y2 = from.y + Math.min(HEADER_H + ROW_H, (from.h * 2) / 3);
    const reach = 32 + nth * 18;
    return { path: `M ${round(x)} ${round(y1)} C ${round(x + reach)} ${round(y1)} ${round(x + reach)} ${round(y2)} ${round(x)} ${round(y2)}`, labelX: round(x + reach), labelY: round((y1 + y2) / 2) };
  }
  const c1 = { x: from.x + from.w / 2, y: from.y + from.h / 2 };
  const c2 = { x: to.x + to.w / 2, y: to.y + to.h / 2 };
  const a = edgePoint(from, c2);
  const b = edgePoint(to, c1);
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const normal = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
  const offset = (nth - (of - 1) / 2) * 28;
  const mid = { x: (a.x + b.x) / 2 + normal.x * offset, y: (a.y + b.y) / 2 + normal.y * offset };
  const control = { x: 2 * mid.x - (a.x + b.x) / 2, y: 2 * mid.y - (a.y + b.y) / 2 };
  const path = offset === 0 ? `M ${round(a.x)} ${round(a.y)} L ${round(b.x)} ${round(b.y)}` : `M ${round(a.x)} ${round(a.y)} Q ${round(control.x)} ${round(control.y)} ${round(b.x)} ${round(b.y)}`;
  return { path, labelX: round(mid.x), labelY: round(mid.y) };
}

/** Places every table of the diagram, in rows no two entities of which overlap, and draws each link between its two entities. */
export function layoutDiagram(diagram: Diagram): DiagramLayout {
  const tables = new Map(diagram.tables.map((t) => [t.name, t]));
  const sized = placementOrder(diagram).map((name) => ({ name, ...entitySize(tables.get(name)!) }));
  const area = sized.reduce((sum, e) => sum + (e.w + GAP_X) * (e.h + GAP_Y), 0);
  const limit = Math.max(Math.sqrt(area) * ROW_STRETCH, ...sized.map((e) => e.w), 0);
  const entities: Entity[] = [];
  let x = 0;
  let y = 0;
  let rowH = 0;
  let width = 0;
  for (const e of sized) {
    if (x > 0 && x + e.w > limit) {
      y += rowH + GAP_Y;
      x = 0;
      rowH = 0;
    }
    entities.push({ ...e, x: x + PAD, y: y + PAD });
    x += e.w + GAP_X;
    rowH = Math.max(rowH, e.h);
    width = Math.max(width, x - GAP_X);
  }
  const byName = new Map(entities.map((e) => [e.name, e]));
  const pairKey = (a: string, b: string) => (a < b ? `${a}\0${b}` : `${b}\0${a}`);
  const perPair = new Map<string, number>();
  for (const link of diagram.links) perPair.set(pairKey(link.from, link.to), (perPair.get(pairKey(link.from, link.to)) ?? 0) + 1);
  const drawn = new Map<string, number>();
  const links: LinkLine[] = [];
  for (const link of diagram.links) {
    const from = byName.get(link.from);
    const to = byName.get(link.to);
    if (from === undefined || to === undefined) continue;
    const key = pairKey(link.from, link.to);
    const nth = drawn.get(key) ?? 0;
    drawn.set(key, nth + 1);
    links.push({ ...link, label: link.columns.join(', '), ...linkLine(from, to, nth, perPair.get(key)!) });
  }
  // Room on the right for a loop's label, and padding all round.
  return { entities, links, width: Math.ceil(width + 2 * PAD + GAP_X), height: Math.ceil(y + rowH + 2 * PAD + GAP_Y / 2) };
}

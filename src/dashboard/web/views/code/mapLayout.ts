// Where the area map's cards stand: in columns from left to right, so that the heaviest links point right.
import { GRAPH_MARGIN } from './graphStyle.ts';

type Weighed = { from: string; to: string; calls: number; imports: number };

export const CARD_W = 220;
export const CARD_H = 104;
const COLUMN_GAP = 74;
const ROW_GAP = 22;
const COLUMNS_MAX = 4;

export const linkWeight = ({ calls, imports }: Pick<Weighed, 'calls' | 'imports'>) => calls + imports;

export type MapLayout = { at: Map<string, { x: number; y: number }>; width: number; height: number };

/**
 * An order of the areas that sets little of the links' weight against it, by the greedy heuristic of Eades,
 * Lin and Smyth for the feedback arc set, then by sifting: areas nothing left uses come first, areas that use nothing left
 * come last, and of the rest the one that uses the most over what uses it goes next.
 */
function orderOf(names: readonly string[], links: readonly Weighed[]): string[] {
  const left = new Set(names);
  const first: string[] = [];
  const last: string[] = [];
  const weigh = (name: string, end: 'from' | 'to') => {
    const other = end === 'from' ? 'to' : 'from';
    return links.reduce((sum, link) => (link[end] === name && left.has(link[other]) ? sum + linkWeight(link) : sum), 0);
  };
  while (left.size > 0) {
    const weighed = [...left].map((name) => ({ name, out: weigh(name, 'from'), into: weigh(name, 'to') }));
    const sink = weighed.find(({ out, into }) => out === 0 && into > 0);
    const next = sink ?? weighed.find(({ into }) => into === 0) ?? weighed.reduce((best, one) => (one.out - one.into > best.out - best.into ? one : best));
    left.delete(next.name);
    if (sink === undefined) first.push(next.name);
    else last.unshift(next.name);
  }
  return sifted([...first, ...last], links);
}

/** The order after each area is moved, one at a time, to where the least weight is set against it, until no move helps. */
function sifted(order: string[], links: readonly Weighed[]): string[] {
  const against = (names: string[]) => links.reduce((sum, link) => (names.indexOf(link.from) > names.indexOf(link.to) ? sum + linkWeight(link) : sum), 0);
  let best = order;
  let least = against(best);
  for (let isBetter = true; isBetter; ) {
    isBetter = false;
    for (const name of order) {
      const others = best.filter((other) => other !== name);
      for (let i = 0; i <= others.length; i++) {
        const moved = [...others.slice(0, i), name, ...others.slice(i)];
        const weight = against(moved);
        if (weight >= least) continue;
        best = moved;
        least = weight;
        isBetter = true;
      }
    }
  }
  return best;
}

/** Each linked area's column: one past every area before it in the order that uses it. */
function layersOf(order: readonly string[], links: readonly Weighed[]): Map<string, number> {
  const place = new Map(order.map((name, i) => [name, i]));
  const layers = new Map<string, number>();
  for (const name of order) {
    const before = links.filter(({ from, to }) => to === name && place.get(from)! < place.get(name)!);
    layers.set(name, Math.max(0, ...before.map(({ from }) => layers.get(from)! + 1)));
  }
  return layers;
}

export function layoutMap(names: readonly string[], allLinks: readonly Weighed[]): MapLayout {
  const known = new Set(names);
  const links = allLinks.filter(({ from, to }) => from !== to && known.has(from) && known.has(to));
  const isLinked = (name: string) => links.some(({ from, to }) => from === name || to === name);
  const layers = layersOf(orderOf(names.filter(isLinked), links), links);
  const depth = Math.max(0, ...layers.values()) + 1;
  const unlinked = names.filter((name) => !isLinked(name));
  const count = Math.max(1, Math.min(COLUMNS_MAX, Math.max(depth, Math.ceil(unlinked.length / 2))));
  const columns: string[][] = Array.from({ length: count }, () => []);
  for (const [name, layer] of layers) columns[depth <= count ? layer : Math.floor((layer * count) / depth)]!.push(name);
  for (const name of unlinked) columns.reduce((shortest, column) => (column.length < shortest.length ? column : shortest)).push(name);

  const rows = Math.max(...columns.map(({ length }) => length));
  const heightOf = (n: number) => n * (CARD_H + ROW_GAP) - ROW_GAP;
  const at = new Map<string, { x: number; y: number }>();
  columns.forEach((column, i) => {
    const middleOfUsers = (name: string) => {
      const users = links.flatMap(({ from, to }) => (to === name && at.has(from) ? [at.get(from)!.y] : []));
      return users.length === 0 ? null : users.reduce((sum, y) => sum + y, 0) / users.length;
    };
    const placed = column.map((name) => ({ name, middle: middleOfUsers(name) ?? Infinity })).sort((a, b) => (a.middle === b.middle ? 0 : a.middle - b.middle));
    const top = GRAPH_MARGIN + (heightOf(rows) - heightOf(column.length)) / 2;
    placed.forEach(({ name }, row) => at.set(name, { x: GRAPH_MARGIN + i * (CARD_W + COLUMN_GAP), y: top + row * (CARD_H + ROW_GAP) }));
  });
  return { at, width: 2 * GRAPH_MARGIN + count * (CARD_W + COLUMN_GAP) - COLUMN_GAP, height: 2 * GRAPH_MARGIN + heightOf(rows) };
}

type Point = { x: number; y: number };

/** The curve of a link between two cards: right to the next column, around the right side within one, and below the cards when it runs back. */
export function linkPath(from: Point, to: Point): string {
  const y1 = from.y + CARD_H / 2;
  const y2 = to.y + CARD_H / 2;
  if (to.x > from.x) {
    const x1 = from.x + CARD_W;
    const dx = (to.x - x1) * 0.5;
    return `M${x1},${y1} C${x1 + dx},${y1} ${to.x - dx},${y2} ${to.x},${y2}`;
  }
  if (to.x === from.x) {
    const x = from.x + CARD_W;
    return `M${x},${y1} C${x + COLUMN_GAP * 0.8},${y1} ${x + COLUMN_GAP * 0.8},${y2} ${x},${y2}`;
  }
  const x2 = to.x + CARD_W;
  return `M${from.x},${y1 + CARD_H / 4} C${from.x - 40},${y1 + 60} ${x2 + 40},${y2 + 60} ${x2},${y2 + CARD_H / 4}`;
}

// Where the lines between the Live page's projects run, from where their cards stand: a tree from each heading to its cards, a curve from
// the chosen card to each of its groups, and a dashed line, in a lane of its own in the gutter, between two projects that changed together.
type Side = { left: number; right: number; top: number; bottom: number };
export type Card = Side & { name: string };
export type Link = { a: string; b: string; count: number };
export type LinesIn = { sections: { headingBottom: number; cards: Card[] }[]; links: readonly Link[]; chosen: Side | null; groups: Side[] };
export type Lines = { tree: string[]; together: { paths: string[]; count: number; x: number; y: number }[] };

const TRUNK_X = 10;
const TRUNK_GAP = 4;
const BEND = 8;
/** How far down a card its tree line and its curves meet it, at most: level with its logo. */
const CARD_LINE_Y = 40;
/** How far from a card's edge a dashed line meets it, clear of the tree's line. */
const DASH_FROM_BOTTOM = 16;
const DASH_FROM_TOP = 14;
/** The half of the break in a dashed line for its count. */
const COUNT_ROOM = 10;

const lineY = ({ top, bottom }: Side) => top + Math.min((bottom - top) / 2, CARD_LINE_Y);

type Span = Link & { from: number; to: number; lane: number };

/** The links between the projects of `names`, each in the first lane, from the cards outwards, that no other link uses beside the same cards. */
export function lanesOf(names: readonly string[], links: readonly Link[]): Span[] {
  const placed: Span[] = [];
  const spans = links
    .flatMap((link) => {
      const [from, to] = [names.indexOf(link.a), names.indexOf(link.b)].sort((x, y) => x - y) as [number, number];
      return from < 0 || from === to ? [] : [{ ...link, from, to }];
    })
    .sort((x, y) => x.to - x.from - (y.to - y.from) || x.from - y.from);
  for (const span of spans) {
    const taken = new Set(placed.filter((other) => other.from < span.to && span.from < other.to).map(({ lane }) => lane));
    let lane = 0;
    while (taken.has(lane)) lane += 1;
    placed.push({ ...span, lane });
  }
  return placed;
}

export const laneCount = (spans: readonly { lane: number }[]): number => Math.max(0, ...spans.map(({ lane }) => lane + 1));

function treeOf({ headingBottom, cards }: LinesIn['sections'][number]): string[] {
  let top = headingBottom + TRUNK_GAP;
  return cards.map((card) => {
    const y = lineY(card);
    const path = `M${TRUNK_X} ${top}V${y - BEND}Q${TRUNK_X} ${y} ${TRUNK_X + BEND} ${y}H${card.left}`;
    top = y - BEND;
    return path;
  });
}

function curveTo(chosen: Side, group: Side): string {
  const [y1, y2] = [lineY(chosen), group.top + Math.min((group.bottom - group.top) / 2, CARD_LINE_Y / 2)];
  const middle = (chosen.right + group.left) / 2;
  return `M${chosen.right} ${y1}C${middle} ${y1} ${middle} ${y2} ${group.left} ${y2}`;
}

export function linesOf({ sections, links, chosen, groups }: LinesIn): Lines {
  const cards = sections.flatMap((section) => section.cards);
  const spans = lanesOf(cards.map(({ name }) => name), links);
  const lanes = laneCount(spans);
  return {
    tree: [...sections.flatMap(treeOf), ...(chosen === null ? [] : groups.map((group) => curveTo(chosen, group)))],
    together: spans.map(({ from, to, lane, count }) => {
      const [upper, lower] = [cards[from]!, cards[to]!];
      const x = upper.left - ((upper.left - TRUNK_X) * (lane + 1)) / (lanes + 1);
      const [y1, y2] = [upper.bottom - DASH_FROM_BOTTOM, lower.top + DASH_FROM_TOP];
      // Between two cards no line runs across the gutter, so the count there crosses none.
      const above = from + (lane % (to - from));
      const y = (cards[above]!.bottom + cards[above + 1]!.top) / 2;
      return {
        paths: [`M${upper.left} ${y1}H${x + BEND}Q${x} ${y1} ${x} ${y1 + BEND}V${y - COUNT_ROOM}`, `M${x} ${y + COUNT_ROOM}V${y2 - BEND}Q${x} ${y2} ${x + BEND} ${y2}H${lower.left}`],
        count,
        x,
        y,
      };
    }),
  };
}

// The Code page's graph style, from the TMB plugin's dashboard: the colour, border and hover classes
// its node boxes, folder groups, edges and side panel share, the curve an edge is drawn with, and
// the geometry of a column of nodes grouped by file.
import type { NodeRef } from './types.ts';

/**
 * The graph's palette: each entry a skin token from skin.css with a day and a night value. Anything
 * the graph tells apart by colour is told apart another way too: an edge's kind by its dash and the
 * legend, a file's language by its name in the chip, a folder from a file by its dashed outline.
 */
export const GRAPH_PALETTE = {
  node: 'var(--tmb-graph-node)',
  group: 'var(--tmb-graph-group)',
  focus: 'var(--tmb-graph-focus)',
  folder: 'var(--tmb-graph-folder)',
  file: 'var(--tmb-graph-file)',
  line: 'var(--tmb-line-strong)',
  edge: 'var(--tmb-graph-edge)',
  edgeHi: 'var(--tmb-graph-edge-hi)',
  text: 'var(--fgColor-default)',
  muted: 'var(--fgColor-muted)',
} as const;

/** The swatch classes of the languages, in the order a graph lists them; past the last, the last. */
export const LANGUAGE_SWATCHES = ['tmb-lang-0', 'tmb-lang-1', 'tmb-lang-2', 'tmb-lang-3', 'tmb-lang-4'] as const;
export const languageSwatch = (index: number) => LANGUAGE_SWATCHES[Math.min(index, LANGUAGE_SWATCHES.length - 1)]!;

/** The chip radius, for an SVG shape, which takes no CSS radius. */
export const CHIP_RADIUS = 7;

export const MUTED = 'text-fg-muted';
export const FAINT = 'text-(--fgColor-disabled)';
export const SURFACE = 'bg-(--tmb-graph-node)';
export const SURFACE2 = 'bg-(--tmb-surface-muted)';
export const BORDER = 'border-(--tmb-line)';
export const BORDER2 = 'border-(--tmb-line-strong)';
export const HOVER = 'hover:bg-(--control-transparent-bgColor-hover) hover:text-fg';
export const HOVER_BORDER = 'hover:border-(--tmb-teal)/60';
export const ACCENT_BORDER = 'border-(--tmb-teal)';
export const EDGE = 'stroke-(--tmb-graph-edge)';
export const EDGE_HI = 'stroke-(--tmb-graph-edge-hi)';
/** A surface nothing behind shows through, for a card drawn over the graph's nodes. */
export const POPOVER = 'bg-(--tmb-popover)';
/** The graph's height: the window less the floating bottom navigation's clearance. */
export const GRAPH_VIEWPORT = 'max-h-(--tmb-graph-viewport)';

/**
 * An edge's opacity at most, and at least however many edges share its end. Between the two, the
 * edges that meet at one end share the bundle's ceiling: n of them overlaid are no more opaque than
 * EDGE_BUNDLE_CEILING, so a fan of hundreds stays a soft band rather than a solid one.
 */
export const EDGE_OPACITY_CEILING = 0.85;
export const EDGE_OPACITY_FLOOR = 0.005;
export const EDGE_BUNDLE_CEILING = 0.97;
/** How much of its opacity an edge keeps while another node's edges are highlighted. */
export const EDGE_DIMMED = 0.15;

/** The opacity of each of `sharing` edges that meet at one end. */
export function edgeOpacity(sharing: number): number {
  const n = Math.max(1, sharing);
  const each = 1 - Math.pow(1 - EDGE_BUNDLE_CEILING, 1 / n);
  return Math.min(EDGE_OPACITY_CEILING, Math.max(EDGE_OPACITY_FLOOR, each));
}

/** The opacity of `sharing` edges overlaid, each drawn at edgeOpacity(sharing). */
export function bundleOpacity(sharing: number): number {
  const n = Math.max(1, sharing);
  return 1 - Math.pow(1 - edgeOpacity(n), n);
}
export const SEG = `tmb-control inline-flex overflow-hidden p-0.5 gap-0.5`;
export const SEG_BTN = `cursor-pointer rounded-inner border border-transparent bg-transparent ${MUTED} hover:text-fg aria-pressed:tmb-selected aria-pressed:font-semibold aria-pressed:text-fg`;
/** A graph's frame: a glass card, its header a band on the card, not a grey bar. */
export const GRAPH_CARD = 'tmb-card min-w-0 overflow-hidden text-[13px] leading-[1.45]';
export const GRAPH_HEADER = `border-b ${BORDER}`;

/** A node box: its shell, and the box of a node one can open. */
export const NODE_SHELL = 'absolute flex rounded-inner transition-[opacity,border-color,background-color] duration-150';
export const NODE_BOX = `${NODE_SHELL} cursor-pointer items-center gap-1.5 whitespace-nowrap border px-2 ${SURFACE} ${BORDER2} ${HOVER_BORDER}`;
/** The focused node's card. */
export const FOCUS_CARD = `${NODE_SHELL} flex-col items-stretch gap-1 overflow-hidden whitespace-normal border-[1.5px] ${ACCENT_BORDER} bg-(--tmb-graph-focus) shadow-(--tmb-hl) px-3 py-2.5`;
/** A folder or file group around its nodes, its label and count on top. */
export const GROUP_BOX = `pointer-events-none absolute rounded-control border border-dashed ${BORDER2} bg-(--tmb-graph-group)`;
export const GROUP_LABEL = `pointer-events-auto absolute left-2 right-2 top-1 truncate font-mono text-[11px] ${MUTED}`;
/** The side panel beside the graph, and one stat tile in it. */
export const PANEL = `min-w-0 border-t px-[18px] pb-[30px] pt-[18px] lg:border-l lg:border-t-0 ${BORDER} bg-(--tmb-surface-muted)`;
export const STAT_TILE = 'tmb-control px-2.5 py-2';

/** The curve from the right side of one box at (x1, y1) to the left side of another at (x2, y2). */
export function curve(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(30, Math.abs(x2 - x1) * 0.5);
  return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
}

/** A node's height and the gap below it; a group's padding, label height and the gap between groups; a column's top margin. */
export const NH = 28;
const GAP = 4;
export const CPAD = 8;
const CHEAD = 22;
const CGAP = 12;
export const TOP = 16;

/**
 * The focus card's top, level with the first group of either column, and the height on the card
 * its edges meet: near its name, so the card and its edges stay in the first screen however many
 * callers the columns hold, as the plugin's DepGraph keeps its focus card in view.
 */
export const FOCUS_TOP = TOP;
export const FOCUS_ANCHOR = TOP + CHEAD;

/** One column laid out: its file groups with their nodes, the "+N more" box, and its height. */
export type Column = {
  groups: { path: string; y: number; h: number; nodes: { ref: NodeRef; y: number }[] }[];
  more: { count: number; y: number } | null;
  height: number;
};

/** A column of refs grouped by file, in the order each file first appears, top to bottom. */
export function layoutColumn(refs: NodeRef[], more: number): Column {
  const byFile = new Map<string, NodeRef[]>();
  for (const r of refs) byFile.set(r.path, [...(byFile.get(r.path) ?? []), r]);
  let y = TOP;
  const groups: Column['groups'] = [];
  for (const [path, inFile] of byFile) {
    const h = CHEAD + inFile.length * (NH + GAP) - GAP + CPAD;
    groups.push({ path, y, h, nodes: inFile.map((ref, i) => ({ ref, y: y + CHEAD + i * (NH + GAP) })) });
    y += h + CGAP;
  }
  const moreBox = more > 0 ? { count: more, y } : null;
  if (moreBox) y += NH + CGAP;
  return { groups, more: moreBox, height: y };
}

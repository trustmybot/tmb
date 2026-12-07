// The Code page's graph style, from the TMB plugin's dashboard: the colour, border and hover classes
// its node boxes, folder groups, edges and side panel share, the curve an edge is drawn with, and
// the geometry of a column of nodes grouped by file.
import type { NodeRef } from './types.ts';

export const MUTED = 'text-fg-muted';
export const FAINT = 'text-(--fgColor-disabled)';
export const SURFACE = 'bg-canvas';
export const SURFACE2 = 'bg-(--bgColor-neutral-muted)';
export const BORDER = 'border-(--borderColor-muted)';
export const BORDER2 = 'border-(--borderColor-default)';
export const HOVER = 'hover:bg-(--control-transparent-bgColor-hover) hover:text-fg';
export const HOVER_BORDER = 'hover:border-(--borderColor-emphasis)';
export const ACCENT_BORDER = 'border-(--borderColor-accent-emphasis)';
export const EDGE = 'stroke-(--borderColor-default)';
export const EDGE_HI = 'stroke-(--borderColor-accent-emphasis)';
export const SEG = `inline-flex overflow-hidden rounded-md border ${BORDER2}`;
export const SEG_BTN = `cursor-pointer border-0 bg-transparent ${MUTED} aria-pressed:bg-(--control-transparent-bgColor-selected) aria-pressed:font-semibold aria-pressed:text-fg`;

/** A node box: its shell, and the box of a node one can open. */
export const NODE_SHELL = 'absolute flex rounded-md transition-[opacity,border-color,background-color] duration-150';
export const NODE_BOX = `${NODE_SHELL} cursor-pointer items-center gap-1.5 whitespace-nowrap border px-2 ${SURFACE} ${BORDER2} ${HOVER_BORDER}`;
/** The focused node's card. */
export const FOCUS_CARD = `${NODE_SHELL} flex-col items-stretch gap-1 overflow-hidden whitespace-normal border-[1.5px] ${ACCENT_BORDER} bg-(--bgColor-accent-muted) px-3 py-2.5`;
/** A folder or file group around its nodes, its label and count on top. */
export const GROUP_BOX = `pointer-events-none absolute rounded-lg border border-dashed ${BORDER2}`;
export const GROUP_LABEL = `pointer-events-auto absolute left-2 right-2 top-1 truncate font-mono text-[11px] ${MUTED}`;
/** The side panel beside the graph, and one stat tile in it. */
export const PANEL = `min-w-0 border-t px-[18px] pb-[30px] pt-[18px] lg:border-l lg:border-t-0 ${BORDER} ${SURFACE}`;
export const STAT_TILE = 'rounded-md bg-canvas-muted px-2.5 py-2';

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

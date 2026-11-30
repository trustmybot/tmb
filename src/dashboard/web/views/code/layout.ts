// The graph canvas's layouts and edge widths, and the packing of a file's symbols into boxes.
import type { LayoutOptions } from 'cytoscape';
import { labelSize } from './GraphCanvas.tsx';
import type { FileSymbol } from './types.ts';

export const width = (n: number) => Math.min(1 + Math.log2(n + 1), 6);

export const COSE: LayoutOptions = { name: 'cose', animate: false, nodeDimensionsIncludeLabels: true, padding: 24, componentSpacing: 60, nodeRepulsion: () => 8000, idealEdgeLength: () => 80 } as LayoutOptions;
export const PRESET: LayoutOptions = { name: 'preset', padding: 24 } as LayoutOptions;

const GAP = 16;
const HEADER = 22;

/**
 * Places a file's symbols: each container's children packed in rows inside it, so a function's
 * nested functions sit within it. Only the innermost nodes get positions; the library draws
 * each container around its children.
 */
export function packSymbols(symbols: FileSymbol[], label: (s: FileSymbol) => string): Map<number, { x: number; y: number }> {
  const kids = new Map<number | null, FileSymbol[]>();
  for (const s of symbols) kids.set(s.parent, [...(kids.get(s.parent) ?? []), s]);
  type Box = { w: number; h: number };
  const size = new Map<number, Box>();
  const offsets = new Map<number | null, { x: number; y: number }[]>();
  /** Rows no wider than a square of the same area would be, or the widest item. */
  const rows = (key: number | null, items: Box[]): Box => {
    const area = items.reduce((sum, b) => sum + (b.w + GAP) * (b.h + GAP), 0);
    const limit = Math.max(Math.sqrt(area) * 1.4, ...items.map((b) => b.w));
    const at: { x: number; y: number }[] = [];
    let x = 0;
    let y = 0;
    let rowH = 0;
    let w = 0;
    for (const b of items) {
      if (x > 0 && x + b.w > limit) {
        y += rowH + GAP;
        x = 0;
        rowH = 0;
      }
      at.push({ x, y });
      x += b.w + GAP;
      rowH = Math.max(rowH, b.h);
      w = Math.max(w, x - GAP);
    }
    offsets.set(key, at);
    return { w, h: y + rowH };
  };
  const measure = (s: FileSymbol): Box => {
    const inside = kids.get(s.id) ?? [];
    const own = labelSize(label(s));
    let out = own;
    if (inside.length > 0) {
      const box = rows(s.id, inside.map(measure));
      out = { w: Math.max(box.w, own.w) + 2 * GAP, h: box.h + HEADER + 2 * GAP };
    }
    size.set(s.id, out);
    return out;
  };
  const at = new Map<number, { x: number; y: number }>();
  const place = (key: number | null, left: number, top: number) => {
    (kids.get(key) ?? []).forEach((s, i) => {
      const o = offsets.get(key)![i]!;
      const box = size.get(s.id)!;
      if ((kids.get(s.id) ?? []).length === 0) at.set(s.id, { x: left + o.x + box.w / 2, y: top + o.y + box.h / 2 });
      else place(s.id, left + o.x + GAP, top + o.y + HEADER + GAP);
    });
  };
  rows(null, (kids.get(null) ?? []).map(measure));
  place(null, 0, 0);
  return at;
}

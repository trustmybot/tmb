// The dependency graph of one file, ported from the TMB plugin's dashboard: the files that use it
// on the left, the files it uses on the right, two hops out on demand, grouped by folder. The whole
// repo's file graph is one read and is laid out here. Clicking a file moves the address to its
// page, so the browser's back button returns to the file focused before.
import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useApi } from '../../api/index.ts';
import { Loading } from '../../shared/index.ts';
import { ExpandingSearch } from '../../ui/index.ts';
import { graphQuery, open } from './navigation.tsx';
import { AreaLink, cardLineCount, ConceptCardLines, ConceptList, ConceptTipLines } from './PassingConcepts.tsx';
import { FILE_EDGE_KINDS, type FileEdgeKind, type FileGraph, type PassingConcept } from './types.ts';
const TOP = 44;
const MAXSHOW = 4;
const DUR = 520;
const HIST_MAX = 8;
const RESIZE_DEBOUNCE = 120;
const LANE_HEAD = 36;
const TIP_W = 320;
const TIP_GAP = 6;
const FOCUS_H = 96;
/** What the focus card grows by for each line of concepts: a text-xs line and the gap above it. */
const FOCUS_CONCEPT_LINE_H = 22;

const DASH: Record<FileEdgeKind, string> = {
  calls: '',
  imports: '5 3',
  runs: '1.5 3',
  sources: '1.5 3',
  instantiates: '7 2 1.5 2',
  references: '1.5 7',
};
/** One legend entry per dash pattern, named by every kind drawn with it. */
const LEGEND = [...new Set(FILE_EDGE_KINDS.map((k) => DASH[k]))].map((dash) => ({
  dash,
  dotted: dash.startsWith('1.5 '),
  label: FILE_EDGE_KINDS.filter((k) => DASH[k] === dash).map((k) => k[0]!.toUpperCase() + k.slice(1)).join(', '),
}));
const LANG: Record<string, string> = { tsx: 'ts', mjs: 'js', cjs: 'js' };

import { ACCENT_BORDER, BORDER, BORDER2, EDGE, EDGE_DIMMED, EDGE_HI, edgeOpacity, FAINT, GRAPH_CARD, GRAPH_HEADER, GRAPH_VIEWPORT, HOVER, HOVER_BORDER, languageSwatch, MUTED, POPOVER, SEG, SEG_BTN, STAT_TILE, SURFACE, CGAP, CHEAD, CPAD, GAP, NH } from './graphStyle.ts';

interface FileNode {
  i: number;
  path: string;
  name: string;
  dirPath: string;
  lang: string;
  summary: string;
  concepts: PassingConcept[];
}

interface Link {
  id: number;
  kind: FileEdgeKind;
  w: number;
}

interface Model {
  files: FileNode[];
  out: Map<number, Map<number, Link>>;
  inc: Map<number, Map<number, Link>>;
  byPath: Map<string, number>;
  top: number;
  hue: Map<string, string>;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

type Side = -1 | 0 | 1;

type Item = Box & { side: Side } &
  (
    | { kind: 'cl'; label: string; count: number }
    | { kind: 'more'; ck: string; count: number }
    | { kind: 'n' | 'focus'; id: number }
  );

interface PairEdge {
  a: string;
  b: string;
  kind: FileEdgeKind;
  kw: number;
  w: number;
}

interface Layout {
  next: Map<string, Item>;
  edges: PairEdge[];
  H: number;
  hd: Array<{ x: number; w: number; t: string }>;
  CW: number;
  /** Where the focus column starts and ends: the "Used by" side scrolls left of it, the "Uses" side right. */
  split: { left: number; right: number };
}

interface Shown {
  item: Item;
  base: string;
  dying: boolean;
}

type Anim = Box & { a: number };

/**
 * The graph as the drawing reads it. The server answers one edge per kind between two files; the
 * drawing keeps one link per pair, weighed by them all and named by its heaviest kind.
 */
function buildModel(g: FileGraph): Model {
  const files = g.files.map((f, i) => {
    const cut = f.path.lastIndexOf('/');
    const name = f.path.slice(cut + 1);
    const ext = /\.(\w+)$/.exec(name)?.[1] ?? '';
    return { i, path: f.path, name, dirPath: cut < 0 ? '' : f.path.slice(0, cut), lang: LANG[ext] ?? ext, summary: f.purpose, concepts: f.concepts };
  });
  const out = new Map<number, Map<number, Link>>();
  const inc = new Map<number, Map<number, Link>>();
  const heaviest = new Map<string, number>();
  const total = new Array<number>(files.length).fill(0);
  const add = (m: Map<number, Map<number, Link>>, a: number, b: number, kind: FileEdgeKind, w: number, named: boolean) => {
    if (!m.has(a)) m.set(a, new Map());
    const link = m.get(a)!.get(b);
    if (link === undefined) m.get(a)!.set(b, { id: b, kind, w });
    else {
      link.w += w;
      if (named) link.kind = kind;
    }
  };
  for (const e of g.edges) {
    if (e.src === e.dst) continue;
    const pair = `${e.src}>${e.dst}`;
    const named = e.weight > (heaviest.get(pair) ?? 0);
    if (named) heaviest.set(pair, e.weight);
    add(out, e.src, e.dst, e.kind, e.weight, named);
    add(inc, e.dst, e.src, e.kind, e.weight, named);
    total[e.src]! += e.weight;
    total[e.dst]! += e.weight;
  }
  const top = total.reduce((best, w, i) => (w > total[best]! ? i : best), 0);
  const perLang = new Map<string, number>();
  for (const f of files) perLang.set(f.lang, (perLang.get(f.lang) ?? 0) + 1);
  const langs = [...perLang].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const hue = new Map(langs.map(([l], i) => [l, languageSwatch(i)]));
  return { files, out, inc, byPath: new Map(files.map((f) => [f.path, f.i])), top, hue };
}

const uses = (m: Model, i: number) => [...(m.out.get(i)?.values() ?? [])];
const usedBy = (m: Model, i: number) => [...(m.inc.get(i)?.values() ?? [])];
const dependents = (m: Model, i: number) => m.inc.get(i)?.size ?? 0;

function lanes(m: Model, f: number, depth: number): Map<number, number[]> {
  const L = new Map<number, number[]>([[0, [f]]]);
  const seen = new Set([f]);
  const d1o = uses(m, f).map((e) => e.id);
  const outSet = new Set(d1o);
  const d1i = usedBy(m, f).map((e) => e.id).filter((i) => !outSet.has(i));
  L.set(1, d1o);
  L.set(-1, d1i);
  d1o.forEach((i) => seen.add(i));
  d1i.forEach((i) => seen.add(i));
  if (depth > 1) {
    const n2o = new Set<number>();
    const n2i = new Set<number>();
    d1o.forEach((i) => uses(m, i).forEach((e) => { if (!seen.has(e.id)) n2o.add(e.id); }));
    n2o.forEach((i) => seen.add(i));
    d1i.forEach((i) => usedBy(m, i).forEach((e) => { if (!seen.has(e.id)) n2i.add(e.id); }));
    L.set(2, [...n2o]);
    L.set(-2, [...n2i]);
  }
  return L;
}

function weightTo(m: Model, focus: number, i: number, lane: number, L: Map<number, number[]>): number {
  if (lane === 1) return m.out.get(focus)?.get(i)?.w ?? 0;
  if (lane === -1) return m.inc.get(focus)?.get(i)?.w ?? 0;
  let w = 0;
  for (const p of L.get(lane > 0 ? lane - 1 : lane + 1)!) {
    const e = lane > 0 ? m.out.get(p)?.get(i) : m.inc.get(p)?.get(i);
    if (e) w += e.w;
  }
  return w;
}

function layout(m: Model, focus: number, depth: number, expanded: Set<string>, W: number, viewH: number): Layout {
  const L = lanes(m, focus, depth);
  const order = depth > 1 ? [-2, -1, 0, 1, 2] : [-1, 0, 1];
  const pad = 24;
  const gap = depth > 1 ? 44 : 72;
  const fw = depth > 1 ? 220 : 260;
  const lw = Math.max(160, Math.min(240, (W - pad * 2 - gap * (order.length - 1) - fw) / (order.length - 1)));
  const xs = new Map<number, number>();
  let x = pad;
  for (const l of order) {
    xs.set(l, x);
    x += (l === 0 ? fw : lw) + gap;
  }
  const span = x - gap - pad;
  const off = Math.max(0, (W - pad * 2 - span) / 2);
  for (const l of order) xs.set(l, xs.get(l)! + off);
  const next = new Map<string, Item>();
  const visKey = new Map<number, string>();
  const ypos = new Map<number, number>();
  let H = TOP;
  for (const l of [-1, 1, -2, 2].filter((v) => order.includes(v))) {
    const lx = xs.get(l)!;
    const side = Math.sign(l) as Side;
    const groups = new Map<string, Array<{ i: number; w: number }>>();
    for (const i of L.get(l)!) {
      const k = m.files[i]!.dirPath;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push({ i, w: weightTo(m, focus, i, l, L) });
    }
    const gs = [...groups.entries()].map(([dir, arr]) => ({
      dir,
      arr: arr.sort((a, b) => b.w - a.w || m.files[a.i]!.name.localeCompare(m.files[b.i]!.name)),
      w: arr.reduce((s, a) => s + a.w, 0),
      bc: 0,
    }));
    if (Math.abs(l) === 2) {
      const prev = L.get(l > 0 ? 1 : -1)!;
      for (const g of gs) {
        let s = 0;
        let c = 0;
        for (const a of g.arr) {
          for (const p of prev) {
            const e = l > 0 ? m.out.get(p)?.get(a.i) : m.inc.get(p)?.get(a.i);
            if (e && ypos.has(p)) {
              s += ypos.get(p)!;
              c++;
            }
          }
        }
        g.bc = c ? s / c : 1e9;
      }
      gs.sort((a, b) => a.bc - b.bc);
    } else gs.sort((a, b) => b.w - a.w);
    let y = TOP;
    for (const g of gs) {
      const ck = `${l}:${g.dir}`;
      const open = expanded.has(ck) || g.arr.length <= MAXSHOW + 1;
      const shown = open ? g.arr : g.arr.slice(0, MAXSHOW);
      const rows = shown.length + (open ? 0 : 1);
      const h = CHEAD + rows * (NH + GAP) - GAP + CPAD;
      next.set(`c:${ck}`, { kind: 'cl', side, x: lx, y, w: lw, h, label: g.dir || '(root)', count: g.arr.length });
      let ny = y + CHEAD;
      for (const a of shown) {
        next.set(`n:${a.i}`, { kind: 'n', side, id: a.i, x: lx + CPAD, y: ny, w: lw - CPAD * 2, h: NH });
        visKey.set(a.i, `n:${a.i}`);
        ypos.set(a.i, ny);
        ny += NH + GAP;
      }
      if (!open) {
        const mk = `m:${ck}`;
        next.set(mk, { kind: 'more', side, ck, x: lx + CPAD, y: ny, w: lw - CPAD * 2, h: NH, count: g.arr.length - MAXSHOW });
        for (const a of g.arr.slice(MAXSHOW)) {
          visKey.set(a.i, mk);
          ypos.set(a.i, ny);
        }
      }
      y += h + CGAP;
    }
    H = Math.max(H, y);
  }
  const fh = FOCUS_H + cardLineCount(m.files[focus]!.concepts) * FOCUS_CONCEPT_LINE_H;
  H = Math.max(H, TOP + fh + 40);
  next.set(`n:${focus}`, { kind: 'focus', side: 0, id: focus, x: xs.get(0)!, y: Math.max(TOP, Math.min(H / 2 - fh / 2, 220, viewH - fh - CGAP)), w: fw, h: fh });
  visKey.set(focus, `n:${focus}`);
  const hd = order.map((l) => {
    const n = L.get(l)!.length;
    const t = l === 0 ? 'Focus' : l === -1 ? `Used by · ${n}` : l === 1 ? `Uses · ${n}` : `2 hops · ${n}`;
    return { x: xs.get(l)!, w: l === 0 ? fw : lw, t };
  });
  const pairs = new Map<string, PairEdge>();
  const link = (s: number, t: number, e: Link | undefined) => {
    const a = visKey.get(s);
    const b = visKey.get(t);
    if (!e || !a || !b || a === b) return;
    const k = `${a}>${b}`;
    const p = pairs.get(k);
    if (p) {
      p.w += e.w;
      if (e.w > p.kw) {
        p.kind = e.kind;
        p.kw = e.w;
      }
    } else pairs.set(k, { a, b, kind: e.kind, kw: e.w, w: e.w });
  };
  const L1 = L.get(1)!;
  const Lm1 = L.get(-1)!;
  L1.forEach((i) => link(focus, i, m.out.get(focus)?.get(i)));
  Lm1.forEach((i) => link(i, focus, m.inc.get(focus)?.get(i)));
  if (depth > 1) {
    const L2 = new Set(L.get(2)!);
    const Lm2 = new Set(L.get(-2)!);
    L1.forEach((p) => uses(m, p).forEach((e) => { if (L2.has(e.id)) link(p, e.id, e); }));
    Lm1.forEach((p) => usedBy(m, p).forEach((e) => { if (Lm2.has(e.id)) link(e.id, p, e); }));
  }
  const L1set = new Set(L1);
  usedBy(m, focus).forEach((e) => { if (L1set.has(e.id)) link(e.id, focus, e); });
  return { next, edges: [...pairs.values()], H: H + 24, hd, CW: Math.max(W, x - gap + pad), split: { left: xs.get(0)!, right: xs.get(0)! + fw } };
}

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const short = (d: string) => d.split('/').slice(-2).join('/');
const composite = (key: string, item: Item) => `${key}|${item.kind}`;
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const domId = (raw: string) => raw.replace(/[^a-zA-Z0-9_-]/g, '');

function edgePath(A: Anim, B: Anim): string {
  const back = A.x > B.x;
  const y1 = A.y + A.h / 2;
  const y2 = B.y + B.h / 2;
  if (back) {
    const x1 = A.x;
    const x2 = B.x + B.w + 2;
    return `M${x1},${y1} C${x1 - 40},${y1 + 60} ${x2 + 40},${y2 + 60} ${x2},${y2}`;
  }
  const x1 = A.x + A.w;
  const x2 = B.x - 2;
  const dx = Math.max(30, Math.abs(x2 - x1) * 0.5);
  return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
}

/**
 * The dependency graph focused on `focus`, a file's path, in the repo the address names; with no
 * file focused, on the file with the most edges.
 */
export function DepGraph({ focus = '', repo }: { focus?: string; repo: string | null }) {
  const q = useApi<FileGraph>(`graph/files?${graphQuery({}, repo)}`);
  return (
    <Loading q={q}>
      {(data) => (data.files.length === 0 ? <p className="text-sm text-fg-muted">This repo's graph holds no files.</p> : <Graph data={data} focusPath={focus} />)}
    </Loading>
  );
}

/**
 * The trail of files focused before `next`: going back to one in the trail, by the browser or by a
 * click on it, cuts the trail there; any other file adds `prev` to it.
 */
export function nextTrail(trail: string[], prev: string, next: string): string[] {
  const at = trail.lastIndexOf(next);
  return at >= 0 ? trail.slice(0, at) : [...trail, prev].slice(-HIST_MAX);
}

/** Where a node of `side` sits inside its column's scroll box: the box's own left and top. */
function sideOrigin(lay: Layout, side: Side): { x: number; y: number } {
  if (side === 0) return { x: 0, y: 0 };
  return { x: side < 0 ? 0 : lay.split.right, y: LANE_HEAD };
}

function Graph({ data, focusPath }: { data: FileGraph; focusPath: string }) {
  const m = useMemo(() => buildModel(data), [data]);
  const [depth, setDepth] = useState(1);
  const [hist, setHist] = useState<string[]>([]);
  const [shownFocus, setShownFocus] = useState(focusPath);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [sort, setSort] = useState<{ in: 'w' | 'n'; out: 'w' | 'n' }>({ in: 'w', out: 'w' });
  const [hover, setHover] = useState<string | null>(null);
  const [tip, setTip] = useState<{ x: number; top?: number; bottom?: number; id: number; on: boolean } | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [settled, setSettled] = useState<Layout | null>(null);
  const [term, setTerm] = useState('');
  const stage = useRef<HTMLDivElement>(null);
  const usedByLane = useRef<HTMLDivElement>(null);
  const usesLane = useRef<HTMLDivElement>(null);
  const els = useRef(new Map<string, HTMLDivElement>());
  const paths = useRef(new Map<string, SVGPathElement>());
  const cur = useRef(new Map<string, Anim>());
  const rendered = useRef(new Map<string, Shown>());
  const hovered = useRef<string | null>(null);
  const redraw = useRef<() => void>(() => {});
  const uid = domId(useId());
  // The address moved to another file: the trail follows, and the folders opened close again.
  if (shownFocus !== focusPath) {
    setHist((h) => nextTrail(h, shownFocus, focusPath));
    setShownFocus(focusPath);
    setExpanded(new Set());
    setHover(null);
    setTip((t) => (t ? { ...t, on: false } : t));
  }
  const focus = m.byPath.get(focusPath) ?? m.top;
  const node = m.files[focus]!;

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(measure, RESIZE_DEBOUNCE);
    });
    ro.observe(el);
    return () => {
      clearTimeout(timer);
      ro.disconnect();
    };
  }, []);

  useLayoutEffect(() => {
    for (const lane of [usedByLane.current, usesLane.current]) if (lane) lane.scrollTop = 0;
  }, [focus, depth]);

  const lay = useMemo(() => (size.w ? layout(m, focus, depth, expanded, size.w, size.h) : null), [m, focus, depth, expanded, size]);

  const view = useMemo(() => {
    const next = new Map<string, Shown>();
    if (!lay) return next;
    for (const [k, o] of lay.next) next.set(composite(k, o), { item: o, base: k, dying: false });
    for (const [ck, v] of rendered.current) {
      if (!next.has(ck) && !lay.next.has(v.base)) next.set(ck, { ...v, dying: true });
    }
    return next;
  }, [lay]);

  const shown = useMemo(
    () => (settled !== null && settled === lay ? new Map([...view].filter(([, v]) => !v.dying)) : view),
    [view, settled, lay],
  );

  useLayoutEffect(() => {
    rendered.current = shown;
  }, [shown]);

  useLayoutEffect(() => {
    if (!lay) return;
    const from = new Map<string, Anim>();
    const to = new Map<string, Anim>();
    for (const [ck, v] of view) {
      const c = cur.current.get(ck);
      const box = { x: v.item.x, y: v.item.y, w: v.item.w, h: v.item.h };
      to.set(ck, v.dying ? { ...(c ?? box), a: 0 } : { ...box, a: 1 });
      from.set(ck, c ? { ...c } : { ...box, a: 0 });
    }
    for (const ck of [...cur.current.keys()]) if (!view.has(ck)) cur.current.delete(ck);
    const edgeEnds = lay.edges.map((e) => {
      const ia = lay.next.get(e.a)!;
      const ib = lay.next.get(e.b)!;
      return { e, a: composite(e.a, ia), b: composite(e.b, ib), sa: ia.side, sb: ib.side };
    });
    const viewH = stage.current?.clientHeight ?? 0;
    const scrolled = (side: Side) => (side < 0 ? usedByLane.current?.scrollTop ?? 0 : side > 0 ? usesLane.current?.scrollTop ?? 0 : 0);
    const inView = (box: Anim, side: Side) => {
      if (side === 0) return true;
      const mid = box.y + box.h / 2;
      return mid >= LANE_HEAD && mid <= viewH;
    };
    let fade = 0;
    const drawEdges = () => {
      const hi = hovered.current;
      const drawn: Array<{ key: string; p: SVGPathElement; A: Anim; B: Anim; on: boolean; a: string; b: string }> = [];
      for (const { e, a, b, sa, sb } of edgeEnds) {
        const p = paths.current.get(`${e.a}>${e.b}`);
        const A0 = cur.current.get(a);
        const B0 = cur.current.get(b);
        if (!A0 || !B0 || !p) continue;
        const A = { ...A0, y: A0.y - scrolled(sa) };
        const B = { ...B0, y: B0.y - scrolled(sb) };
        if (!inView(A, sa) || !inView(B, sb)) {
          p.style.visibility = 'hidden';
          continue;
        }
        p.style.visibility = '';
        p.setAttribute('d', edgePath(A, B));
        drawn.push({ key: `${e.a}>${e.b}`, p, A, B, on: hi !== null && (e.a === hi || e.b === hi), a: e.a, b: e.b });
      }
      const sharing = new Map<string, number>();
      const count = (k: string) => sharing.set(k, (sharing.get(k) ?? 0) + 1);
      for (const d of drawn) {
        count(`${d.on}>${d.a}`);
        count(`${d.on}<${d.b}`);
      }
      for (const d of drawn) {
        const n = Math.max(sharing.get(`${d.on}>${d.a}`)!, sharing.get(`${d.on}<${d.b}`)!);
        const dim = hi !== null && !d.on ? EDGE_DIMMED : 1;
        d.p.style.opacity = (Math.min(d.A.a, d.B.a) * fade * edgeOpacity(n) * dim).toFixed(4);
      }
    };
    redraw.current = drawEdges;
    const reduce = reducedMotion();
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const t = reduce ? 1 : Math.min(1, (now - t0) / DUR);
      const k = ease(t);
      for (const [ck, f] of from) {
        const e = to.get(ck)!;
        const c = {
          x: f.x + (e.x - f.x) * k,
          y: f.y + (e.y - f.y) * k,
          w: f.w + (e.w - f.w) * k,
          h: f.h + (e.h - f.h) * k,
          a: f.a + (e.a - f.a) * k,
        };
        cur.current.set(ck, c);
        const el = els.current.get(ck);
        if (el) {
          const o = sideOrigin(lay, view.get(ck)!.item.side);
          el.style.transform = `translate(${c.x - o.x}px,${c.y - o.y}px)`;
          el.style.width = `${c.w}px`;
          el.style.height = `${c.h}px`;
          el.style.opacity = String(c.a);
        }
      }
      fade = Math.max(0, (t - 0.35) / 0.65);
      drawEdges();
      if (t < 1) raf = requestAnimationFrame(step);
      else setSettled(lay);
    };
    step(t0);
    return () => cancelAnimationFrame(raf);
  }, [lay, view]);

  useLayoutEffect(() => {
    hovered.current = hover;
    redraw.current();
  }, [hover]);

  const hiKeys = useMemo(() => {
    const hi = new Set<string>();
    if (!hover || !lay) return hi;
    hi.add(hover);
    for (const e of lay.edges) {
      if (e.a === hover || e.b === hover) {
        hi.add(e.a);
        hi.add(e.b);
      }
    }
    return hi;
  }, [hover, lay]);

  const clearHover = () => {
    setHover(null);
    setTip((t) => (t ? { ...t, on: false } : t));
  };

  const hoverNode = (key: string, item: Item, el: HTMLElement | undefined) => {
    setHover(key);
    if (item.kind !== 'n' || !el || !stage.current) {
      setTip((t) => (t ? { ...t, on: false } : t));
      return;
    }
    const r = el.getBoundingClientRect();
    const s = stage.current.getBoundingClientRect();
    const left = Math.max(TIP_GAP, Math.min(r.left - s.left, s.width - TIP_W - TIP_GAP));
    const x = left + stage.current.scrollLeft;
    const below = r.bottom - s.top < s.height / 2;
    setTip(below ? { x, top: r.bottom - s.top + TIP_GAP, id: item.id, on: true } : { x, bottom: s.bottom - r.top + TIP_GAP, id: item.id, on: true });
  };

  const refocus = (id: number) => {
    if (id === focus) return;
    open({ file: m.files[id]!.path });
  };

  const backTo = (ix: number) => open({ file: hist[ix]! });

  const pick = () => {
    const v = term.trim().toLowerCase();
    if (!v) return;
    const hit =
      m.files.find((f) => f.path.toLowerCase() === v) ??
      m.files.find((f) => f.name.toLowerCase() === v) ??
      m.files.find((f) => f.path.toLowerCase().includes(v));
    if (hit) {
      refocus(hit.i);
      setTerm('');
    }
  };

  const hoverRow = (id: number) => {
    const key = `n:${id}`;
    const item = lay?.next.get(key);
    if (item) hoverNode(key, item, els.current.get(composite(key, item)));
  };

  const SH = Math.max(520, lay?.H ?? 0);
  const arrow = `${uid}-ah`;
  const arrowHi = `${uid}-ahh`;
  const tipNode = tip ? m.files[tip.id] : undefined;
  const onSide = (side: Side) => [...shown].filter(([, v]) => v.item.side === side);
  const nodes = (side: Side) => {
    const entries = onSide(side);
    return (
      <>
        {entries.filter(([, v]) => v.item.kind === 'cl').map(([ck, v]) => (
          <Cluster key={ck} item={v.item} bind={(el) => bindEl(els.current, ck, el)} />
        ))}
        {entries.filter(([, v]) => v.item.kind !== 'cl').map(([ck, v]) => {
          const dim = hover !== null && !hiKeys.has(v.base);
          const hi = hover !== null && !dim && v.base !== hover;
          return (
            <GraphNode
              key={ck}
              m={m}
              item={v.item}
              dim={dim}
              hi={hi}
              bind={(el) => bindEl(els.current, ck, el)}
              onEnter={() => hoverNode(v.base, v.item, els.current.get(ck))}
              onLeave={clearHover}
              onFocusFile={refocus}
              onExpand={(k) => setExpanded((s) => new Set(s).add(k))}
            />
          );
        })}
      </>
    );
  };
  const lane = (side: -1 | 1, ref: typeof usedByLane, label: string) => {
    if (!lay) return null;
    const left = side < 0 ? 0 : lay.split.right;
    const width = side < 0 ? lay.split.left : lay.CW - lay.split.right;
    return (
      <div
        ref={ref}
        role="group"
        aria-label={label}
        data-lane={side < 0 ? 'used-by' : 'uses'}
        className="absolute bottom-0 overflow-y-auto overflow-x-hidden overscroll-y-contain"
        style={{ left, width, top: LANE_HEAD }}
        onScroll={() => {
          clearHover();
          redraw.current();
        }}
      >
        <div className="relative" style={{ height: Math.max(0, lay.H - LANE_HEAD) }}>
          {nodes(side)}
        </div>
      </div>
    );
  };

  return (
    <section className={`flex flex-col ${GRAPH_VIEWPORT} ${GRAPH_CARD}`} data-graph-viewport>
      <header data-tour="dependency-graph" className={`flex shrink-0 flex-wrap items-center gap-x-5 gap-y-3 px-4 py-3 sm:px-6 ${GRAPH_HEADER}`}>
        <h2 className="m-0 text-[15px] font-semibold">Dependency graph</h2>
        <ExpandingSearch
          label="Focus a file"
          placeholder={`Focus a file: ${node.name}`}
          value={term}
          onValueChange={setTerm}
          openWidth="20rem"
          inputProps={{
            list: `${uid}-paths`,
            autoComplete: 'off',
            onChange: (e) => {
              setTerm(e.target.value);
              if ((e.nativeEvent as InputEvent).inputType === undefined || (e.nativeEvent as InputEvent).inputType === 'insertReplacementText') {
                const v = e.target.value.trim().toLowerCase();
                const hit = m.files.find((f) => f.path.toLowerCase() === v);
                if (hit) {
                  refocus(hit.i);
                  setTerm('');
                  e.target.blur();
                }
              }
            },
            onKeyDown: (e) => {
              if (e.key === 'Enter') {
                pick();
                e.currentTarget.blur();
              }
            },
          }}
        >
          <datalist id={`${uid}-paths`}>
            {m.files.map((f) => <option key={f.path} value={f.path} />)}
          </datalist>
        </ExpandingSearch>
        <span className={`text-xs ${MUTED}`}>Depth</span>
        <div className={SEG} role="group" aria-label="Depth">
          {[1, 2].map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={depth === d}
              className={`${SEG_BTN} px-[11px] py-1.5`}
              onClick={() => {
                setDepth(d);
                setExpanded(new Set());
              }}
            >
              {d === 1 ? '1 hop' : '2 hops'}
            </button>
          ))}
        </div>
        <div className={`flex items-center gap-3.5 text-xs lg:ml-auto ${MUTED}`} aria-label="Edge kinds">
          {LEGEND.map(({ label, dash, dotted }) => (
            <span key={label}>
              <svg viewBox="0 0 26 8" className="mr-[5px] inline h-2 w-[26px] align-middle">
                <path d="M0 4h26" stroke="currentColor" strokeDasharray={dash || undefined} strokeLinecap={dotted ? 'round' : undefined} />
              </svg>
              {label}
            </span>
          ))}
        </div>
        <ul className={`m-0 flex basis-full list-none flex-wrap items-center gap-x-3.5 gap-y-1 p-0 text-xs ${MUTED}`} aria-label="Languages">
          {[...m.hue].map(([lang, swatch]) => (
            <li key={lang} data-lang={lang} className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className={`tmb-lang-swatch ${swatch}`} />
              <span className="font-mono">{lang}</span>
            </li>
          ))}
        </ul>
      </header>
      <nav className={`flex min-h-[38px] shrink-0 flex-wrap items-center gap-1.5 px-4 py-2.5 text-xs sm:px-6 ${MUTED}`} aria-label="Focus history">
        {hist.map((p, ix) => {
          const i = m.byPath.get(p);
          if (i === undefined) return null;
          return (
            <span key={`${ix}:${p}`} className="contents">
              <button
                type="button"
                title={p}
                onClick={() => backTo(ix)}
                className={`cursor-pointer rounded-chip px-1 py-0.5 font-mono text-xs ${MUTED} ${HOVER}`}
              >
                {m.files[i]!.name}
              </button>
              <span>›</span>
            </span>
          );
        })}
        <span data-focus-path className="break-all font-mono text-xs font-semibold text-fg">{node.path}</span>
      </nav>
      <div className={`grid min-h-0 flex-1 grid-rows-[minmax(0,3fr)_minmax(0,2fr)] border-t lg:grid-cols-[minmax(0,1fr)_340px] lg:grid-rows-[minmax(0,1fr)] ${BORDER}`}>
        <div
          ref={stage}
          data-graph-stage
          className="relative max-h-full min-h-0 overflow-x-auto overflow-y-hidden overscroll-x-contain"
          style={{ height: SH }}
          onMouseLeave={clearHover}
        >
          <div className="relative h-full" style={{ width: lay?.CW ?? 0 }}>
            <svg className="pointer-events-none absolute left-0 top-0 h-full" style={{ width: lay?.CW ?? 0 }}>
              <defs>
                <marker id={arrow} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" markerUnits="userSpaceOnUse" orient="auto">
                  <path d="M1 1L7 4L1 7" fill="none" strokeWidth="1.3" className={EDGE} />
                </marker>
                <marker id={arrowHi} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" markerUnits="userSpaceOnUse" orient="auto">
                  <path d="M1 1L7 4L1 7" fill="none" strokeWidth="1.4" className={EDGE_HI} />
                </marker>
              </defs>
              <g>
                {lay?.edges.map((e) => {
                  const key = `${e.a}>${e.b}`;
                  const on = hover !== null && (e.a === hover || e.b === hover);
                  return (
                    <path
                      key={key}
                      data-from={e.a}
                      data-to={e.b}
                      ref={(el) => {
                        if (el) paths.current.set(key, el);
                        else paths.current.delete(key);
                      }}
                      fill="none"
                      strokeDasharray={DASH[e.kind] || undefined}
                      strokeLinecap={e.kind === 'calls' ? undefined : 'round'}
                      markerEnd={`url(#${on ? arrowHi : arrow})`}
                      style={{ strokeWidth: (1 + Math.min(1.2, Math.log10(e.w) * 0.6)).toFixed(2) }}
                      className={`transition-[stroke] duration-150 ${on ? EDGE_HI : EDGE}`}
                    />
                  );
                })}
              </g>
            </svg>
            {lay?.hd.map((h) => (
              <div
                key={`${h.x}:${h.t}`}
                className={`absolute top-3.5 text-center text-[11px] tracking-[.02em] ${FAINT}`}
                style={{ left: h.x, width: h.w }}
              >
                {h.t}
              </div>
            ))}
            {nodes(0)}
            {lane(-1, usedByLane, 'Used by')}
            {lane(1, usesLane, 'Uses')}
            {tip && tipNode && (
              <div
                role="tooltip"
                className={`pointer-events-none absolute z-20 rounded-inner border px-2.5 py-2 text-xs shadow-(--shadow-floating-small) transition-opacity duration-100 ${BORDER2} ${POPOVER}`}
                style={{ left: tip.x, top: tip.top, bottom: tip.bottom, maxWidth: TIP_W, opacity: tip.on ? 1 : 0 }}
              >
                <div className={`mb-1 break-all font-mono text-[11px] ${MUTED}`}>{tipNode.path}</div>
                {tipNode.summary && <div className="mb-1.5">Area: {tipNode.summary}</div>}
                <ConceptTipLines concepts={tipNode.concepts} />
                <div className={MUTED}>Used by {dependents(m, tip.id)} · uses {uses(m, tip.id).length}</div>
              </div>
            )}
          </div>
        </div>
        <Panel
          m={m}
          focus={focus}
          sort={sort}
          onSort={(k, s) => setSort((cur) => ({ ...cur, [k]: s }))}
          onFocusFile={refocus}
          onRowEnter={hoverRow}
          onRowLeave={clearHover}
        />
      </div>
    </section>
  );
}

function bindEl(map: Map<string, HTMLDivElement>, key: string, el: HTMLDivElement | null) {
  if (el) map.set(key, el);
  else map.delete(key);
}

function Cluster({ item, bind }: { item: Item; bind: (el: HTMLDivElement | null) => void }) {
  if (item.kind !== 'cl') return null;
  return (
    <div ref={bind} className={`pointer-events-none absolute left-0 top-0 rounded-control border border-dashed bg-(--tmb-graph-group) ${BORDER2}`}>
      <span title={item.label} className={`pointer-events-auto absolute left-2 right-2 top-1 flex gap-1 font-mono text-[11px] ${MUTED}`}>
        <span data-name className="min-w-0 truncate">{short(item.label)}</span>
        <b data-weight className={`shrink-0 font-normal ${FAINT}`}>{item.count}</b>
      </span>
    </div>
  );
}

function GraphNode({
  m,
  item,
  dim,
  hi,
  bind,
  onEnter,
  onLeave,
  onFocusFile,
  onExpand,
}: {
  m: Model;
  item: Item;
  dim: boolean;
  hi: boolean;
  bind: (el: HTMLDivElement | null) => void;
  onEnter: () => void;
  onLeave: () => void;
  onFocusFile: (id: number) => void;
  onExpand: (ck: string) => void;
}) {
  const shell = 'absolute left-0 top-0 flex rounded-inner transition-[opacity,border-color,background-color] duration-150';
  const base = `${shell} cursor-pointer items-center gap-1.5 whitespace-nowrap border px-2`;
  const state = `${dim ? 'opacity-30!' : ''} ${hi ? ACCENT_BORDER : ''}`;
  const activate = (fn: () => void) => ({
    role: 'button',
    tabIndex: 0,
    onClick: fn,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fn();
      }
    },
  });
  if (item.kind === 'cl') return null;
  if (item.kind === 'more') {
    return (
      <div
        ref={bind}
        data-node={`m:${item.ck}`}
        title="Expand this folder"
        {...activate(() => onExpand(item.ck))}
        onMouseEnter={onEnter}
        onMouseLeave={onLeave}
        className={`${base} border-dashed bg-transparent ${MUTED} ${state} ${hi ? '' : `${BORDER2} ${HOVER_BORDER}`}`}
      >
        <span className="flex-1 truncate text-xs">+{item.count} more</span>
      </div>
    );
  }
  const n = m.files[item.id]!;
  const lang = (
    <span data-lang={n.lang} className={`tmb-lang-chip ${m.hue.get(n.lang)} gap-1 px-1 font-mono text-[10px] leading-4`}>
      <span aria-hidden="true" className={`tmb-lang-swatch ${m.hue.get(n.lang)} size-2`} />
      {n.lang}
    </span>
  );
  if (item.kind === 'focus') {
    return (
      <div
        ref={bind}
        data-focus-card
        onMouseEnter={onEnter}
        onMouseLeave={onLeave}
        className={`${shell} cursor-default flex-col items-stretch justify-center gap-1 overflow-hidden whitespace-normal border-[1.5px] ${ACCENT_BORDER} bg-(--tmb-graph-focus) shadow-(--tmb-hl) px-3 py-2.5 ${dim ? 'opacity-30!' : ''}`}
      >
        <div className="flex items-center gap-1.5">
          {lang}
          <span className="flex-1 truncate font-mono text-[13px] font-semibold text-fg">{n.name}</span>
        </div>
        <div className={`truncate font-mono text-[11px] ${MUTED}`}>{n.dirPath}</div>
        {n.summary && <div className="truncate text-xs">Area: <AreaLink name={n.summary} /></div>}
        <ConceptCardLines concepts={n.concepts} />
      </div>
    );
  }
  const deps = dependents(m, item.id);
  return (
    <div
      ref={bind}
      data-node={`n:${item.id}`}
      {...activate(() => onFocusFile(item.id))}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      className={`${base} ${SURFACE} ${state} ${hi ? '' : `${BORDER2} ${HOVER_BORDER}`}`}
    >
      {item.w >= 150 && lang}
      <span data-name className="min-w-0 flex-1 truncate font-mono text-xs">{n.name}</span>
      <span data-weight title="dependents" className={`shrink-0 text-[11px] tabular-nums ${FAINT}`}>{deps || ''}</span>
    </div>
  );
}

function Panel({
  m,
  focus,
  sort,
  onSort,
  onFocusFile,
  onRowEnter,
  onRowLeave,
}: {
  m: Model;
  focus: number;
  sort: { in: 'w' | 'n'; out: 'w' | 'n' };
  onSort: (k: 'in' | 'out', s: 'w' | 'n') => void;
  onFocusFile: (id: number) => void;
  onRowEnter: (id: number) => void;
  onRowLeave: () => void;
}) {
  const n = m.files[focus]!;
  const ub = usedBy(m, focus);
  const us = uses(m, focus);
  const seg = (k: 'in' | 'out') => (
    <div className={SEG}>
      {(['w', 'n'] as const).map((s) => (
        <button key={s} type="button" aria-pressed={sort[k] === s} className={`${SEG_BTN} px-2 py-[3px] text-[11px]`} onClick={() => onSort(k, s)}>
          {s === 'w' ? 'Weight' : 'Name'}
        </button>
      ))}
    </div>
  );
  const list = (arr: Link[], k: 'in' | 'out', label: string) => {
    if (arr.length === 0) return <div className={`shrink-0 px-1 py-1.5 text-xs ${FAINT}`}>None</div>;
    const sorted = [...arr].sort((a, b) => (sort[k] === 'w' ? b.w - a.w : m.files[a.id]!.name.localeCompare(m.files[b.id]!.name)));
    return (
      <ul aria-label={label} data-list={k} className="m-0 max-h-fit min-h-0 flex-[1_1_0] list-none overflow-y-auto overscroll-y-contain p-0">
        {sorted.map((e) => (
          <li key={e.id}>
            <button
              type="button"
              onClick={() => onFocusFile(e.id)}
              onMouseEnter={() => onRowEnter(e.id)}
              onMouseLeave={onRowLeave}
              className={`flex w-full cursor-pointer items-center gap-2 border-0 border-b bg-transparent px-1 py-1.5 text-left font-mono text-xs hover:bg-(--control-transparent-bgColor-hover) ${BORDER}`}
            >
              <span data-name className="min-w-0 flex-1 truncate" title={m.files[e.id]!.path}>
                {m.files[e.id]!.name} <span className={`text-[11px] ${FAINT}`}>{m.files[e.id]!.dirPath}</span>
              </span>
              <span className={`shrink-0 font-sans text-[11px] ${MUTED}`}>{e.kind}</span>
              <span data-weight className={`min-w-[22px] shrink-0 text-right font-sans text-[11px] tabular-nums ${FAINT}`}>{e.w}</span>
            </button>
          </li>
        ))}
      </ul>
    );
  };
  return (
    <aside aria-live="polite" className={`flex min-h-0 min-w-0 flex-col border-t px-[18px] pb-[18px] pt-[18px] lg:border-l lg:border-t-0 ${BORDER} ${SURFACE}`}>
      <h2 className="m-0 mb-0.5 shrink-0 break-all font-mono text-sm font-semibold">{n.name}</h2>
      <div className={`shrink-0 break-all font-mono text-[11px] ${MUTED}`}>{n.dirPath}</div>
      {n.summary && <p className="mt-2.5 shrink-0 truncate">Area: <AreaLink name={n.summary} /></p>}
      <ConceptList concepts={n.concepts} />
      <div className="mb-[18px] mt-3.5 grid shrink-0 grid-cols-2 gap-2">
        {[
          [ub.length, 'Direct dependents'],
          [us.length, 'Direct dependencies'],
        ].map(([v, k]) => (
          <div key={k} className={STAT_TILE}>
            <div className="text-lg font-semibold tabular-nums">{v}</div>
            <div className={`text-[11px] ${MUTED}`}>{k}</div>
          </div>
        ))}
      </div>
      <div className="mb-1.5 mt-4 flex shrink-0 items-center justify-between">
        <h3 className="m-0 text-xs font-semibold">Used by</h3>
        {seg('in')}
      </div>
      {list(ub, 'in', 'Used by')}
      <div className="mb-1.5 mt-4 flex shrink-0 items-center justify-between">
        <h3 className="m-0 text-xs font-semibold">Uses</h3>
        {seg('out')}
      </div>
      {list(us, 'out', 'Uses')}
    </aside>
  );
}

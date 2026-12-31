// The frame a concept and a function are drawn in: what uses it in a column on the left and what
// it uses on the right, each in groups, around its own card, with its details in a side panel. The card
// sits level with the first groups, not centred on the tallest column, so it stays in the first screen
// however many entries there are.
import { type ReactNode, useRef } from 'react';
import type { NodeRef } from '../../api/index.ts';
import { MoreCues, useOverflow } from '../../ui/index.ts';
import { BORDER, COLUMN_HEADER, CPAD, curve, EDGE, FAINT, FOCUS_ANCHOR, FOCUS_CARD, FOCUS_TOP, GRAPH_CARD, GRAPH_HEADER, GROUP_BOX, GROUP_LABEL, layoutColumn, MUTED, NH, NODE_BOX, PANEL, STAT_TILE, SURFACE2, TOP, type Column } from './graphStyle.ts';
import { codeKind, type GraphKind, GraphLegend, GRAPHS, type Kind } from './knowledge.tsx';
import { type GraphPath, refStep, followed, pathHref } from './navigation.tsx';

const COL_W = 280;
const SPAN = 110;
const MID_W = 320;
const MIN_H = 260;
const LEFT_X = 0;
const MID_X = COL_W + SPAN;
const RIGHT_X = MID_X + MID_W + SPAN;
/** The width every level is drawn at; a narrower window scrolls it sideways. */
export const LEVEL_WIDTH = RIGHT_X + COL_W;

/** One node of a column, in the group `path` names; `note` is its short text at the right. */
export type LevelNode = { key: string; path: string; kind: Kind; name: string; note: string; title: string; href: string; isTopLevel?: boolean };
export type LevelSide = { nodes: readonly LevelNode[]; more: number; none: string };

/** `drawn` are the kinds the view's boxes show, which the legend names. */
export function GraphHeader({ graph, aside, drawn }: { graph: GraphKind; aside?: ReactNode; drawn?: readonly Kind[] }) {
  return (
    <header data-tour="code-graph" className={`flex flex-wrap items-center gap-x-5 gap-y-1 px-4 py-3 sm:px-6 ${GRAPH_HEADER}`}>
      <h2 className="m-0 text-[15px] font-semibold">{GRAPHS[graph].name}</h2>
      <GraphLegend drawn={drawn} />
      {aside}
    </header>
  );
}

/** Auto margins give way before they cut: a graph wider than its room starts at the room's left edge and scrolls. */
const CENTRE = { across: 'mx-auto', both: 'm-auto' } as const;
/** As wide as the graph in it, so that the room it leaves out of view is read again as the graph grows. */
const AT_LEFT = 'sm:w-max sm:min-w-full';

/** A graph beside its side panel, which goes under it on a narrow window. `centre` stands the graph in the middle of its room, across it or down it too; without it, the graph starts at the left. One wider than its room scrolls sideways, with a cue over each edge that hides more. */
export function GraphAndPanel({ panel, panelLabel, centre, children }: { panel: ReactNode; panelLabel: string; centre?: keyof typeof CENTRE; children: ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null);
  const overflow = useOverflow(scroller);
  return (
    <div className="grid lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="relative grid min-w-0">
        <div ref={scroller} data-graph-scroller="" className={`relative min-w-0 overflow-x-auto overscroll-x-contain ${centre === undefined ? '' : 'grid'}`}>
          <div data-centred={centre} className={centre === undefined ? AT_LEFT : CENTRE[centre]}>{children}</div>
        </div>
        <MoreCues overflow={overflow} />
      </div>
      <aside aria-label={panelLabel} className={PANEL}>{panel}</aside>
    </div>
  );
}

type LevelGraphProps = {
  graph: GraphKind;
  label: string;
  usedBy: LevelSide;
  uses: LevelSide;
  focus: ReactNode;
  /** What stands under the focus card, in its column. */
  below?: ReactNode;
  /** The kinds the focus card and what stands under it show. */
  drawn: readonly Kind[];
  panel: ReactNode;
  panelLabel: string;
};

export function LevelGraph({ graph, label, usedBy, uses, focus, below, drawn, panel, panelLabel }: LevelGraphProps) {
  const left = layoutColumn(usedBy.nodes, usedBy.more);
  const right = layoutColumn(uses.nodes, uses.more);
  const minHeight = Math.max(MIN_H, left.height, right.height);
  return (
    <section aria-label={label} className={GRAPH_CARD}>
      <GraphHeader graph={graph} drawn={[...drawn, ...[...usedBy.nodes, ...uses.nodes].map(({ kind }) => kind)]} />
      <GraphAndPanel panel={panel} panelLabel={panelLabel} centre="across">
        <div className="relative flow-root" style={{ width: LEVEL_WIDTH, minHeight }}>
          <svg aria-hidden="true" className="pointer-events-none absolute left-0 top-0" style={{ width: LEVEL_WIDTH, height: minHeight }}>
            {left.groups.flatMap((g) =>
              g.nodes.map((n) => <path key={`l:${n.ref.key}`} d={curve(LEFT_X + COL_W - CPAD, n.y + NH / 2, MID_X, FOCUS_ANCHOR)} fill="none" strokeWidth="1.3" className={EDGE} />),
            )}
            {right.groups.flatMap((g) =>
              g.nodes.map((n) => <path key={`r:${n.ref.key}`} d={curve(MID_X + MID_W, FOCUS_ANCHOR, RIGHT_X + CPAD, n.y + NH / 2)} fill="none" strokeWidth="1.3" className={EDGE} />),
            )}
          </svg>
          <ColumnView label="Used by" x={LEFT_X} column={left} side={usedBy} />
          <ColumnView label="Uses" x={RIGHT_X} column={right} side={uses} />
          <div className={COLUMN_HEADER} style={{ left: MID_X, width: MID_W }}>Focus</div>
          <div data-focus className="relative space-y-3" style={{ left: MID_X, width: MID_W, top: FOCUS_TOP, marginBottom: FOCUS_TOP + TOP / 2 }}>
            <div className={FOCUS_CARD}>{focus}</div>
            {below}
          </div>
        </div>
      </GraphAndPanel>
    </section>
  );
}

/** One column: its header, its groups with a link for each node, and a "+N more" box when some are left out. */
function ColumnView({ label, x, column, side }: { label: string; x: number; column: Column<LevelNode>; side: LevelSide }) {
  return (
    <div aria-label={label} role="group">
      <div className={COLUMN_HEADER} style={{ left: x, width: COL_W }}>{`${label} · ${side.nodes.length + side.more}`}</div>
      {column.groups.length === 0 && column.more === null && (
        <div className={`absolute text-xs ${FAINT}`} style={{ left: x + CPAD, width: COL_W - 2 * CPAD, top: TOP }}>
          {side.none}
        </div>
      )}
      {column.groups.map((g) => (
        <div key={g.path}>
          <div className={`pointer-events-none absolute ${GROUP_BOX}`} style={{ left: x, top: g.y, width: COL_W, height: g.h }}>
            <span title={g.path} className={GROUP_LABEL}>
              {g.path} <b className={`font-normal ${FAINT}`}>{g.nodes.length}</b>
            </span>
          </div>
          {g.nodes.map(({ ref, y }) => (
            <NodeBox key={ref.key} node={ref} style={{ left: x + CPAD, top: y, width: COL_W - 2 * CPAD, height: NH }} />
          ))}
        </div>
      ))}
      {column.more !== null && (
        <div className={`absolute flex items-center rounded-inner border border-dashed px-2 text-xs ${BORDER} ${MUTED}`} style={{ left: x + CPAD, top: column.more.y, width: COL_W - 2 * CPAD, height: NH }}>
          +{column.more.count} more
        </div>
      )}
    </div>
  );
}

function NodeBox({ node: { kind: { icon: NodeIcon, word }, name, note, title, href, isTopLevel }, style }: { node: LevelNode; style: { left: number; top: number; width: number; height: number } }) {
  return (
    <a href={href} title={title} className={`absolute ${NODE_BOX}`} style={style}>
      <NodeIcon size={14} aria-hidden="true" className={`shrink-0 ${MUTED}`} />
      <span className="sr-only">{`${word}: `}</span>
      <span className={`min-w-0 flex-1 truncate font-mono text-xs ${isTopLevel ? `italic ${MUTED}` : ''}`}>{name}</span>
      {note !== '' && <span className={`truncate text-[11px] tabular-nums max-w-[45%] ${FAINT}`}>{note}</span>}
    </a>
  );
}

/** A row's lines, `12, 15, 20 (+30 more)`, or '' when none is known. */
function linesText(ref: NodeRef) {
  return ref.lines.length === 0 ? '' : `${ref.lines.join(', ')}${ref.moreLines > 0 ? ` (+${ref.moreLines} more)` : ''}`;
}

/** The functions at one side as nodes by file, each with the lines of its calls, opening after `path`. */
export function refNodes(refs: readonly NodeRef[], side: 'caller' | 'callee', path: GraphPath): LevelNode[] {
  return refs.map((ref) => {
    const at = linesText(ref);
    const isTopLevel = ref.kind === 'file';
    const name = isTopLevel ? '(top level)' : ref.qualifiedName;
    const isCaller = side === 'caller';
    return {
      key: `${ref.path}#${ref.id ?? ref.qualifiedName}`,
      path: ref.path,
      kind: codeKind(ref.word),
      name,
      note: at === '' ? '' : isCaller ? `:${at}` : `called at ${at}`,
      title: `${ref.word}: ${name} · ${ref.path}${at === '' ? '' : isCaller ? `:${at}` : ` · called at ${at}`}`,
      href: pathHref(followed(path, refStep(ref))),
      isTopLevel,
    };
  });
}

/** The focus card's first line: what kind of thing it is, and its name. */
export function FocusTitle({ kind, name, title = name, isCode = false, isUnnamed = false }: { kind: ReactNode; name: string; title?: string; isCode?: boolean; isUnnamed?: boolean }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className={`inline-flex shrink-0 items-center gap-1 rounded-chip px-1 font-mono text-[10px] leading-4 ${MUTED} ${SURFACE2}`}>{kind}</span>
      <span className={`min-w-0 flex-1 text-[13px] font-semibold text-fg ${isCode ? 'truncate font-mono' : 'wrap-anywhere'} ${isUnnamed ? 'italic' : ''}`} title={title}>{name}</span>
    </div>
  );
}

export function StatTiles({ stats }: { stats: readonly (readonly [label: string, value: number])[] }) {
  return (
    <div className="mb-[18px] mt-3.5 grid grid-cols-2 gap-2">
      {stats.map(([label, value]) => (
        <div key={label} className={STAT_TILE}>
          <div className="text-lg font-semibold tabular-nums">{value.toLocaleString('en-US')}</div>
          <div className={`text-[11px] ${MUTED}`}>{label}</div>
        </div>
      ))}
    </div>
  );
}

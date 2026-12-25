// The function level of the Code page, in the dependency graph's style: its callers in a column on
// the left and what it calls on the right, each grouped by file, around the function's own card,
// with its details in a side panel. The card sits level with the first groups, not centred on the
// tallest column, so it stays in the first screen however many callers there are. Clicking a caller or a callee opens its page.
import { useMemo } from 'react';
import { BORDER, BORDER2, CPAD, GRAPH_CARD, GRAPH_HEADER, curve, EDGE, FAINT, FOCUS_ANCHOR, FOCUS_CARD, FOCUS_TOP, GROUP_BOX, GROUP_LABEL, layoutColumn, MUTED, NH, NODE_BOX, PANEL, STAT_TILE, SURFACE2, TOP, type Column } from './graphStyle.ts';
import { Breadcrumb, callsText, hasCalls, LINK, lines, placeHref, plural, refPlace, type Place } from './navigation.tsx';
import { AreaLabels, ConceptList } from './PassingConcepts.tsx';
import type { FunctionData, NodeRef, PassingConcept } from './types.ts';

const COL_W = 280;
const SPAN = 110;
const MID_W = 320;
const MIN_H = 260;
const LEFT_X = 0;
const MID_X = COL_W + SPAN;
const RIGHT_X = MID_X + MID_W + SPAN;
const WIDTH = RIGHT_X + COL_W;

/** Whether two places have the same concepts at the same steps. */
const sameConcepts = (a: PassingConcept[], b: PassingConcept[]) => JSON.stringify(a) === JSON.stringify(b);

/** A row's lines, `12, 15, 20 (+30 more)`, or '' when none is known. */
function linesText(ref: NodeRef) {
  return ref.lines.length === 0 ? '' : `${ref.lines.join(', ')}${ref.moreLines > 0 ? ` (+${ref.moreLines} more)` : ''}`;
}

export function FunctionLevel({ data }: { data: FunctionData }) {
  const s = data.card.symbol;
  const callers = useMemo(() => layoutColumn(dedupe(data.callers), data.more.callers), [data]);
  const callees = useMemo(() => layoutColumn(dedupe(data.callees), data.more.callees), [data]);
  const height = Math.max(MIN_H, callers.height, callees.height);
  const callerCount = callers.groups.reduce((n, g) => n + g.nodes.length, 0);
  const calleeCount = callees.groups.reduce((n, g) => n + g.nodes.length, 0);
  const parent: Place | null = data.parent === null ? null : data.parentName === null ? { fn: data.parent } : { file: s.path, fn: data.parentName };
  return (
    <>
      <Breadcrumb path={s.path} last={data.name} />
      <section aria-label={`Callers and callees of ${data.name}`} className={GRAPH_CARD}>
        <header className={`flex flex-wrap items-center gap-x-5 gap-y-1 px-4 py-3 sm:px-6 ${GRAPH_HEADER}`}>
          <h2 className="m-0 text-[15px] font-semibold">Callers and calls</h2>
          <span className={`text-xs ${MUTED}`}>Callers on the left, what it calls on the right, each proven and grouped by file. Click one to open it.</span>
        </header>
        <div className={`grid lg:grid-cols-[minmax(0,1fr)_340px]`}>
          <div className="relative overflow-x-auto overscroll-x-contain">
            <div className="relative" style={{ width: WIDTH, height }}>
              <svg aria-hidden="true" className="pointer-events-none absolute left-0 top-0" style={{ width: WIDTH, height }}>
                {callers.groups.flatMap((g) =>
                  g.nodes.map((n) => <path key={`l:${g.path}:${n.y}`} d={curve(LEFT_X + COL_W - CPAD, n.y + NH / 2, MID_X, FOCUS_ANCHOR)} fill="none" strokeWidth="1.3" className={EDGE} />),
                )}
                {callees.groups.flatMap((g) =>
                  g.nodes.map((n) => <path key={`r:${g.path}:${n.y}`} d={curve(MID_X + MID_W, FOCUS_ANCHOR, RIGHT_X + CPAD, n.y + NH / 2)} fill="none" strokeWidth="1.3" className={EDGE} />),
                )}
              </svg>
              <ColumnView label="Callers" x={LEFT_X} column={callers} side="caller" />
              <ColumnView label="Calls" x={RIGHT_X} column={callees} side="callee" />
              <div data-focus className={FOCUS_CARD} style={{ left: MID_X, width: MID_W, top: FOCUS_TOP }}>
                <div className="flex items-center gap-1.5">
                  <span className={`rounded-chip px-1 font-mono text-[10px] leading-4 ${MUTED} ${SURFACE2}`}>{s.kind}</span>
                  <span className={`flex-1 truncate font-mono text-[13px] font-semibold text-fg ${data.unnamed ? 'italic' : ''}`} title={s.qualifiedName}>
                    {data.name}
                  </span>
                </div>
                <div className={`truncate font-mono text-[11px] ${MUTED}`}>{lines(s.startLine, s.endLine) || s.path}</div>
                {s.signature && (
                  <div className="truncate font-mono text-[11px]" title={s.signature}>
                    {s.signature}
                  </div>
                )}
                {s.doc && <div className="line-clamp-3 text-xs">{s.doc}</div>}
                <div data-stats className={`flex gap-3 text-[11px] tabular-nums ${MUTED}`}>
                  <span title="Calls that could not be proven to mean one definition">{data.unresolved} unresolved</span>
                  <span title="Calls to code outside the repo">{data.card.calls.external} external</span>
                </div>
              </div>
            </div>
          </div>
          <aside aria-label="Function details" className={PANEL}>
            <h2 className="m-0 mb-0.5 break-all font-mono text-sm font-semibold">{data.name}</h2>
            <div className={`break-all font-mono text-[11px] ${MUTED}`}>
              {s.kind} in{' '}
              <a className={LINK} href={placeHref({ file: s.path })}>
                {s.path}
              </a>
              {lines(s.startLine, s.endLine) === '' ? '' : `, ${lines(s.startLine, s.endLine)}`}
            </div>
            {parent !== null && (
              <p className="mt-2 text-xs">
                Inside{' '}
                <a className={LINK} href={placeHref(parent)}>
                  {data.parentName ?? 'its container'}
                </a>
              </p>
            )}
            <AreaLabels areas={data.card.areas ?? []} />
            <ConceptList concepts={data.concepts} />
            {!sameConcepts(data.concepts, data.fileConcepts) && <ConceptList concepts={data.fileConcepts} label="Concepts of its file" />}
            <div className="mb-[18px] mt-3.5 grid grid-cols-2 gap-2">
              {(
                [
                  ['Callers', callerCount + data.more.callers],
                  ['Calls', calleeCount + data.more.callees],
                  ['Unresolved', data.unresolved],
                  ['External', data.card.calls.external],
                ] as const
              ).map(([k, v]) => (
                <div key={k} className={STAT_TILE}>
                  <div className="text-lg font-semibold tabular-nums">{v}</div>
                  <div className={`text-[11px] ${MUTED}`}>{k}</div>
                </div>
              ))}
            </div>
            {s.signature && <pre className="overflow-x-auto whitespace-pre-wrap rounded-inner bg-(--tmb-field) p-2 font-mono text-xs">{s.signature}</pre>}
            {s.doc && <p className="mt-2.5 whitespace-pre-wrap text-xs">{s.doc}</p>}
            {hasCalls(data.card.calls) && (
              <p className={`mt-2.5 text-xs ${MUTED}`} data-calls>
                {callsText(data.card.calls)}
                {data.card.callsNote ? `. ${data.card.callsNote}` : ''}
              </p>
            )}
            {data.unresolved > 0 && <p className={`mt-2.5 text-xs ${MUTED}`}>{plural(data.unresolved, 'call')} it makes could not be resolved to one definition: counted, not drawn.</p>}
          </aside>
        </div>
      </section>
    </>
  );
}

/** One column: its file groups, each node a link to its page, and a "+N more" box when the card left some out. */
function ColumnView({ label, x, column, side }: { label: string; x: number; column: Column; side: 'caller' | 'callee' }) {
  return (
    <div aria-label={label} role="group">
      {column.groups.length === 0 && column.more === null && (
        <div className={`absolute text-xs ${FAINT}`} style={{ left: x + CPAD, top: TOP }}>
          No {side === 'caller' ? 'callers' : 'calls'} proven.
        </div>
      )}
      {column.groups.map((g) => (
        <div key={g.path}>
          <div className={GROUP_BOX} style={{ left: x, top: g.y, width: COL_W, height: g.h }}>
            <span title={g.path} className={GROUP_LABEL}>
              {g.path} <b className={`font-normal ${FAINT}`}>{g.nodes.length}</b>
            </span>
          </div>
          {g.nodes.map((n) => {
            const at = linesText(n.ref);
            const where = at === '' ? '' : side === 'caller' ? `:${at}` : `called at ${at}`;
            const name = n.ref.kind === 'file' ? '(top level)' : n.ref.qualifiedName;
            return (
              <a
                key={`${n.ref.qualifiedName}:${n.y}`}
                href={placeHref(refPlace(n.ref))}
                title={`${name} · ${n.ref.path}${at === '' ? '' : side === 'caller' ? `:${at}` : ` · called at ${at}`}`}
                className={NODE_BOX}
                style={{ left: x + CPAD, top: n.y, width: COL_W - 2 * CPAD, height: NH }}
              >
                <span className={`flex-1 truncate font-mono text-xs ${n.ref.kind === 'file' ? `italic ${MUTED}` : ''}`}>{name}</span>
                {where && <span className={`max-w-[45%] truncate text-[11px] tabular-nums ${FAINT}`}>{where}</span>}
              </a>
            );
          })}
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

/** One node per target: a callee reached by two kinds of edge (a call and a construction, say) is drawn once, its lines merged. */
function dedupe(refs: NodeRef[]): NodeRef[] {
  const seen = new Map<string, NodeRef>();
  for (const r of refs) {
    const key = r.id === null ? `file:${r.path}` : String(r.id);
    const had = seen.get(key);
    if (had === undefined) seen.set(key, r);
    else {
      const lines = [...new Set([...had.lines, ...r.lines])].sort((a, b) => a - b);
      const shown = Math.max(had.lines.length, r.lines.length);
      seen.set(key, { ...had, lines: lines.slice(0, shown), moreLines: had.moreLines + r.moreLines + Math.max(0, lines.length - shown) });
    }
  }
  return [...seen.values()];
}

// The function level of the Code page: one function with its callers and callees.
import { useMemo } from 'react';
import type { ElementDefinition } from 'cytoscape';
import { GraphCanvas } from './GraphCanvas.tsx';
import { PRESET } from './layout.ts';
import { Breadcrumb, callsText, hasCalls, LINK, lines, open, placeHref, plural } from './navigation.tsx';
import type { FunctionData, NodeRef } from './types.ts';

/** A row's lines, `12, 15, 20 (+30 more)`, or '' when none is known. */
function linesText(ref: NodeRef) {
  return ref.lines.length === 0 ? '' : `${ref.lines.join(', ')}${ref.moreLines > 0 ? ` (+${ref.moreLines} more)` : ''}`;
}

/** A node's label: a caller's lines are in its own file; a callee's are where it is called. */
function refLabel(ref: NodeRef, side: string) {
  const name = ref.kind === 'file' ? ref.path : ref.qualifiedName;
  const file = ref.path.slice(ref.path.lastIndexOf('/') + 1);
  const at = linesText(ref);
  if (side === 'callee') return `${name}\n${file}${at === '' ? '' : `\ncalled at ${ref.lines.length + ref.moreLines > 1 ? 'lines' : 'line'} ${at}`}`;
  return `${name}\n${file}${at === '' ? '' : `:${at}`}`;
}

export function FunctionLevel({ data }: { data: FunctionData }) {
  const s = data.card.symbol;
  const callers = useMemo(() => dedupe(data.callers), [data]);
  const callees = useMemo(() => dedupe(data.callees), [data]);
  const elements = useMemo<ElementDefinition[]>(() => {
    const column = (refs: NodeRef[], x: number, side: string) =>
      refs.map((r, i) => ({
        data: { id: `${side}:${i}`, kind: r.kind === 'file' ? 'file' : 'function', label: refLabel(r, side) },
        position: { x, y: (i - (refs.length - 1) / 2) * 56 },
      }));
    return [
      {
        data: { id: 'center', kind: s.kind, center: true, unnamed: data.unnamed, label: `${data.name}${data.unresolved > 0 ? `\n${data.unresolved} unresolved` : ''}` },
        position: { x: 0, y: 0 },
      },
      ...column(callers, -340, 'caller'),
      ...column(callees, 340, 'callee'),
      ...callers.map((_, i) => ({ data: { id: `e:caller:${i}`, source: `caller:${i}`, target: 'center', kind: 'calls', width: 1.5 } })),
      ...callees.map((_, i) => ({ data: { id: `e:callee:${i}`, source: 'center', target: `callee:${i}`, kind: 'calls', width: 1.5 } })),
    ];
  }, [data, callers, callees, s.kind]);
  const goTo = (id: string) => {
    const [side, index] = id.split(':');
    const ref = (side === 'caller' ? callers : side === 'callee' ? callees : [])[Number(index)];
    if (!ref) return;
    if (ref.id !== null) open({ fn: ref.id });
    else open({ file: ref.path });
  };
  return (
    <>
      <Breadcrumb path={s.path} last={data.name} />
      <div className="space-y-1 text-sm">
        <p className="text-fg-muted">
          {s.kind} in{' '}
          <a className={LINK} href={placeHref({ file: s.path })}>
            {s.path}
          </a>
          , {lines(s.startLine, s.endLine)}
          {data.parent !== null && (
            <>
              {' · inside '}
              <a className={LINK} href={placeHref({ fn: data.parent })}>
                its container
              </a>
            </>
          )}
        </p>
        {s.signature && <pre className="overflow-x-auto whitespace-pre-wrap rounded bg-(--bgColor-muted) p-2 font-mono text-xs">{s.signature}</pre>}
        <p className="text-fg-muted">
          Callers on the left, what it calls on the right, each proven. Click one to center on it.
          {data.unresolved > 0 ? ` ${plural(data.unresolved, 'call')} it makes could not be resolved to one definition: counted, not drawn.` : ''}
        </p>
        {hasCalls(data.card.calls) && (
          <p className="text-fg-muted" data-calls>
            {callsText(data.card.calls)}
            {data.card.callsNote ? `. ${data.card.callsNote}` : ''}
          </p>
        )}
      </div>
      <GraphCanvas label={`Callers and callees of ${data.name}`} elements={elements} layout={PRESET} onTap={goTo} />
      <div className="grid gap-4 md:grid-cols-2">
        <RefList title="Callers" side="caller" refs={callers} more={data.more.callers} />
        <RefList title="Calls" side="callee" refs={callees} more={data.more.callees} />
      </div>
    </>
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

function RefList({ title, side, refs, more }: { title: string; side: 'caller' | 'callee'; refs: NodeRef[]; more: number }) {
  return (
    <section aria-label={title} className="rounded-md border border-border-default p-3 text-sm">
      <h3 className="mb-2 font-semibold">{title}</h3>
      {refs.length === 0 && <p className="text-fg-muted">None proven.</p>}
      <ul className="space-y-1">
        {refs.map((r) => (
          <li key={r.id === null ? `file:${r.path}` : r.id}>
            <a className={LINK} href={r.id === null ? placeHref({ file: r.path }) : placeHref({ fn: r.id })}>
              {r.kind === 'file' ? r.path : r.qualifiedName}
            </a>
            <span className="ml-2 text-xs text-fg-muted">
              {r.path}
              {linesText(r) === '' ? '' : side === 'caller' ? `:${linesText(r)}` : ` · called at ${linesText(r)}`}
            </span>
          </li>
        ))}
      </ul>
      {more > 0 && <p className="mt-2 text-fg-muted">…and {more} more not listed.</p>}
    </section>
  );
}

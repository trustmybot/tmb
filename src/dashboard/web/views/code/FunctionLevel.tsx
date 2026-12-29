// The function level of the Code Graph: its callers on the left and what it calls on the right, each
// grouped by file with the lines of the calls, around the function's own card. Clicking a caller or a
// callee opens it and adds the function to the path.
import { useMemo } from 'react';
import type { FunctionResult, NodeRef, PassingConcept } from '../../api/index.ts';
import { MUTED } from './graphStyle.ts';
import { codeKind } from './knowledge.tsx';
import { FocusTitle, LevelGraph, refNodes, StatTiles } from './LevelGraph.tsx';
import { callsText, currentAddress, followed, type GraphAddress, hasCalls, LINK, lines, pathHref, pathOf, placeHref, plural } from './navigation.tsx';
import { AreaLabels, ConceptList } from './PassingConcepts.tsx';

/** Whether two places have the same concepts at the same steps. */
const sameConcepts = (a: PassingConcept[], b: PassingConcept[]) => JSON.stringify(a) === JSON.stringify(b);

/** The path to a function; an unnamed one has no lasting address, so its path ends at its file. */
export function functionPath(data: FunctionResult, at: GraphAddress) {
  const { path: file, qualifiedName } = data.card.symbol;
  return pathOf(at, data.unnamed ? { file } : { file, fn: qualifiedName }, data.card.areas?.[0] ?? null);
}

export function FunctionLevel({ data, at = currentAddress() }: { data: FunctionResult; at?: GraphAddress }) {
  const s = data.card.symbol;
  const callers = useMemo(() => dedupe(data.callers), [data]);
  const callees = useMemo(() => dedupe(data.callees), [data]);
  const path = functionPath(data, at);
  const kind = codeKind(data.word);
  const placed = lines(s.startLine, s.endLine);
  const parentHref = data.parent === null ? null : data.parentName === null ? placeHref({ fn: data.parent }) : pathHref(followed(path, { file: s.path, fn: data.parentName }));
  return (
    <LevelGraph
      graph="dependency"
      label={`Callers and calls of ${data.name}`}
      usedBy={{ nodes: refNodes(callers, 'caller', path), more: data.more.callers, none: 'No callers proven.' }}
      uses={{ nodes: refNodes(callees, 'callee', path), more: data.more.callees, none: 'No calls proven.' }}
      focus={
        <>
          <FocusTitle kind={<><kind.icon size={10} aria-hidden="true" />{kind.word}</>} name={data.name} title={s.qualifiedName} isCode isUnnamed={data.unnamed} />
          <div className={`truncate font-mono text-[11px] ${MUTED}`}>{placed || s.path}</div>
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
        </>
      }
      drawn={[kind]}
      panelLabel="Function details"
      panel={
        <>
          <h2 className="m-0 mb-0.5 break-all font-mono text-sm font-semibold">{data.name}</h2>
          <div className={`break-all font-mono text-[11px] ${MUTED}`}>
            {kind.word} in{' '}
            <a className={LINK} href={pathHref(followed(path, { file: s.path }))}>
              {s.path}
            </a>
            {placed === '' ? '' : `, ${placed}`}
          </div>
          {parentHref !== null && (
            <p className="mt-2 text-xs">
              Inside{' '}
              <a className={LINK} href={parentHref}>
                {data.parentName ?? 'its container'}
              </a>
            </p>
          )}
          <AreaLabels areas={data.card.areas ?? []} />
          <ConceptList concepts={data.concepts} />
          {!sameConcepts(data.concepts, data.fileConcepts) && <ConceptList concepts={data.fileConcepts} label="Concepts of its file" />}
          <StatTiles
            stats={[
              ['Callers', callers.length + data.more.callers],
              ['Calls', callees.length + data.more.callees],
              ['Unresolved', data.unresolved],
              ['External', data.card.calls.external],
            ]}
          />
          {s.signature && <pre className="overflow-x-auto whitespace-pre-wrap rounded-inner bg-(--tmb-field) p-2 font-mono text-xs">{s.signature}</pre>}
          {s.doc && <p className="mt-2.5 whitespace-pre-wrap text-xs">{s.doc}</p>}
          {hasCalls(data.card.calls) && (
            <p className={`mt-2.5 text-xs ${MUTED}`} data-calls>
              {callsText(data.card.calls)}
              {data.card.callsNote ? `. ${data.card.callsNote}` : ''}
            </p>
          )}
          {data.unresolved > 0 && <p className={`mt-2.5 text-xs ${MUTED}`}>{plural(data.unresolved, 'call')} it makes could not be resolved to one definition: counted, not drawn.</p>}
        </>
      }
    />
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

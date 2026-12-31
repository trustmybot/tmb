// The file level of the Code Graph: the files around the file, then a table of its functions and
// types, one readable row each, with the unnamed callbacks inside a function folded into its row.
import { useMemo } from 'react';
import type { FileResult, FileSymbol } from '../../api/index.ts';
import { type ColumnOf, DataTable, REPO_PARAM, useHashParam } from '../../shared/index.ts';
import { DepGraph } from './DepGraph.tsx';
import { folderOf } from './folders.ts';
import { AreaLink, ConceptsInText } from './PassingConcepts.tsx';
import { SearchInArea } from './knowledge.tsx';
import { currentAddress, followed, type GraphAddress, LINK, lines, pathHref, pathOf, placeHref, plural } from './navigation.tsx';

/** One row of the table: a named function or type, with the unnamed callbacks folded into it. */
export type SymbolRow = { symbol: FileSymbol | null; callbacks: number; callsOut: number; unresolved: number };

/**
 * The file's named symbols in source order, each with the unnamed ones inside it, at any depth
 * below unnamed ones, counted and their calls added to its own. Unnamed ones with no named symbol
 * around them make one last row with no symbol: the top level of the file.
 */
export function symbolRows(symbols: FileSymbol[]): SymbolRow[] {
  const byId = new Map(symbols.map((s) => [s.id, s]));
  const namedOwner = (s: FileSymbol): FileSymbol | null => {
    let at = s.parent === null ? undefined : byId.get(s.parent);
    while (at !== undefined && at.unnamed) at = at.parent === null ? undefined : byId.get(at.parent);
    return at ?? null;
  };
  const rows = new Map<number | null, SymbolRow>();
  for (const s of symbols) if (!s.unnamed) rows.set(s.id, { symbol: s, callbacks: 0, callsOut: s.callsOut, unresolved: s.unresolved });
  for (const s of symbols) {
    if (!s.unnamed) continue;
    const owner = namedOwner(s)?.id ?? null;
    const row = rows.get(owner) ?? { symbol: null, callbacks: 0, callsOut: 0, unresolved: 0 };
    row.callbacks++;
    row.callsOut += s.callsOut;
    row.unresolved += s.unresolved;
    rows.set(owner, row);
  }
  const top = rows.get(null);
  rows.delete(null);
  return top === undefined ? [...rows.values()] : [...rows.values(), top];
}

type ShownSymbol = { row: SymbolRow; href: string | null; name: string; kind: string; lines: string; callsOut: number; unresolved: number };

const COLUMNS: ColumnOf<ShownSymbol>[] = [
  {
    key: 'name',
    header: 'Name',
    truncate: 'fill',
    cell: (r) => {
      const row = r['row'] as SymbolRow;
      return (
        <span data-symbol={row.symbol?.id}>
          {row.symbol === null ? (
            <span className="italic text-fg-muted">top level of the file</span>
          ) : (
            <a className={`${LINK} font-mono`} href={r['href'] as string} title={row.symbol.qualifiedName}>
              {row.symbol.name}
            </a>
          )}
          {row.callbacks > 0 && <span className="ml-2 text-xs text-fg-muted">+{plural(row.callbacks, 'callback')}</span>}
        </span>
      );
    },
  },
  { key: 'kind', header: 'Kind' },
  { key: 'lines', header: 'Lines', cell: (r) => (r['lines'] as string) || '—' },
  { key: 'callsOut', header: 'Calls out', align: 'end', title: 'Proven calls to other files, its callbacks included' },
  { key: 'unresolved', header: 'Unresolved', align: 'end', title: 'Calls that could not be proven to mean one definition, its callbacks included' },
];

export const filePath = (data: FileResult, at: GraphAddress) => pathOf(at, { file: data.path }, data.areas[0] ?? null);

export function FileLevel({ data, at = currentAddress() }: { data: FileResult; at?: GraphAddress }) {
  const repo = useHashParam(REPO_PARAM);
  const path = filePath(data, at);
  const rows: ShownSymbol[] = useMemo(() => symbolRows(data.symbols), [data.symbols]).map((row) => ({
    row,
    href: row.symbol === null ? null : pathHref(followed(path, { file: data.path, fn: row.symbol.qualifiedName })),
    name: row.symbol?.name ?? '',
    kind: row.symbol?.word ?? '',
    lines: row.symbol === null ? '' : lines(row.symbol.startLine, row.symbol.endLine),
    callsOut: row.callsOut,
    unresolved: row.unresolved,
  }));
  return (
    <>
      <p data-file-summary className="text-sm text-fg-muted">
        {plural(data.functions, 'function')} in this file{data.lang ? ` (${data.lang})` : ''}
        {data.areas.length > 0 && <>, in the area{data.areas.length > 1 && 's'} {data.areas.map((name, i) => <span key={name}>{i > 0 && ', '}<AreaLink name={name} /> (<SearchInArea name={name} />)</span>)}</>}
        {data.concepts.length > 0 && <>, in the concept{data.concepts.length > 1 && 's'} <ConceptsInText concepts={data.concepts} /></>}. <a className={LINK} href={placeHref({ dir: folderOf(data.path) })}>Show its folder in Files</a>
      </p>
      {data.notParsed !== null && <p className="tmb-tinted tmb-tone-bad rounded-inner px-3 py-2 text-sm text-fg">This file was not parsed: {data.notParsed}.</p>}
      <DepGraph focus={data.path} repo={repo} onOpen={(file) => { window.location.hash = pathHref(followed(path, { file })); }} />
      <section aria-label="Functions in this file" className="space-y-2">
        <h2 className="text-base font-semibold">Functions and types</h2>
        {rows.length === 0 ? <p className="text-sm text-fg-muted">No functions or types in this file.</p> : <DataTable rows={rows} columns={COLUMNS} />}
      </section>
    </>
  );
}

// The file level of the Code page: a file's functions, nested in their containers, and the selected one's details.
import { useMemo, useState } from 'react';
import type { ElementDefinition } from 'cytoscape';
import { GraphCanvas } from './GraphCanvas.tsx';
import { packSymbols, PRESET, width } from './layout.ts';
import { Breadcrumb, callsText, hasCalls, LINK, lines, placeHref, plural } from './navigation.tsx';
import type { FileData, FileSymbol } from './types.ts';

function SymbolDetails({ symbol, path }: { symbol: FileSymbol; path: string }) {
  return (
    <div className="space-y-1 rounded-md border border-border-default p-3 text-sm" aria-label="Selected function">
      <p className={symbol.unnamed ? 'italic' : 'font-semibold'}>{symbol.qualifiedName}</p>
      <p className="text-fg-muted">
        {symbol.kind} in {path}, {lines(symbol.startLine, symbol.endLine)}
        {symbol.unresolved > 0 ? ` · ${plural(symbol.unresolved, 'call')} not resolved` : ''}
      </p>
      {hasCalls(symbol.calls) && <p className="text-fg-muted" data-calls>{callsText(symbol.calls)}</p>}
      {symbol.signature && <pre className="overflow-x-auto whitespace-pre-wrap rounded bg-(--bgColor-muted) p-2 font-mono text-xs">{symbol.signature}</pre>}
      <a className={LINK} href={placeHref({ fn: symbol.id })}>
        Callers and callees →
      </a>
    </div>
  );
}

function SymbolTree({ symbols, parent, select }: { symbols: FileSymbol[]; parent: number | null; select: (id: number) => void }) {
  const here = symbols.filter((s) => s.parent === parent);
  if (here.length === 0) return null;
  return (
    <ul className={parent === null ? 'space-y-0.5' : 'ml-5 space-y-0.5 border-l border-(--borderColor-muted) pl-2'}>
      {here.map((s) => (
        <li key={s.id} data-symbol={s.id} data-kind={s.kind}>
          <button type="button" className={`text-left hover:underline ${s.unnamed ? 'italic text-fg-muted' : 'text-fg'}`} onClick={() => select(s.id)}>
            {s.name}
          </button>
          <span className="ml-2 text-xs text-fg-muted">
            {s.kind}, {lines(s.startLine, s.endLine)}
            {s.unresolved > 0 ? `, ${s.unresolved} unresolved` : ''}
          </span>
          <SymbolTree symbols={symbols} parent={s.id} select={select} />
        </li>
      ))}
    </ul>
  );
}

const fileLabel = (s: FileSymbol) => `${s.name}${s.unresolved > 0 ? `\n${s.unresolved} unresolved` : ''}`;

export function FileLevel({ data }: { data: FileData }) {
  const [selected, setSelected] = useState<number | null>(null);
  const elements = useMemo<ElementDefinition[]>(() => {
    const at = packSymbols(data.symbols, fileLabel);
    return [
      ...data.symbols.map((s) => ({
        data: {
          id: String(s.id),
          kind: s.kind,
          unnamed: s.unnamed,
          label: fileLabel(s),
          ...(s.parent === null ? {} : { parent: String(s.parent) }),
        },
        ...(at.has(s.id) ? { position: at.get(s.id)! } : {}),
      })),
      ...data.edges.map((l) => ({ data: { id: `${l.from}→${l.to}`, source: String(l.from), target: String(l.to), kind: 'calls', width: width(l.count) } })),
    ];
  }, [data]);
  const chosen = data.symbols.find((s) => s.id === selected) ?? null;
  return (
    <>
      <Breadcrumb path={data.path} last={undefined} />
      <p className="text-sm text-fg-muted">
        {plural(data.functions, 'function')} in this file{data.lang ? ` (${data.lang})` : ''}
        {data.areas.length > 0 ? `, in the area${data.areas.length > 1 ? 's' : ''} ${data.areas.join(', ')}` : ''}. A function drawn inside another is defined inside it; a dashed one has no name of its own. Arrows are proven calls within the file.
      </p>
      {data.notParsed !== null && <p className="text-sm text-fg-danger">This file was not parsed: {data.notParsed}.</p>}
      <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
        <GraphCanvas label={`The functions of ${data.path}`} elements={elements} layout={PRESET} onTap={(id) => setSelected(Number(id))} />
        <div className="space-y-3">
          {chosen ? <SymbolDetails symbol={chosen} path={data.path} /> : <p className="text-sm text-fg-muted">Click a function to see its lines and signature.</p>}
        </div>
      </div>
      <section aria-label="Functions in this file" className="rounded-md border border-border-default p-3 text-sm">
        <SymbolTree symbols={data.symbols} parent={null} select={setSelected} />
      </section>
    </>
  );
}

// Draws one database's entity-relationship diagram in plain HTML and SVG: each table an entity
// with its columns as a table element, so a screen reader reads it as text, and each foreign key a
// labelled line between its two entities. The drawing scrolls, and zooms by its buttons.
import { useMemo, useRef, useState } from 'react';
import type { Diagram, DiagramTable } from '../../api/index.ts';
import { Button, Label } from '../../ui/index.ts';
import { type Entity, HEADER_H, layoutDiagram, MARK_H, MARK_TEXT, MAX_CHARS, PAD, ROW_H, foreignKeyColumns, UNTYPED } from './diagramLayout.ts';
import { DIAGRAM_MARKS } from './types.ts';

const ZOOMS = [0.25, 0.4, 0.5, 0.67, 0.8, 1, 1.25, 1.5, 2];
const ARROW = 'er-diagram-arrow';
const CELL = 'overflow-hidden text-ellipsis whitespace-nowrap px-1.5 align-middle';

export function DiagramCanvas({ diagram, label }: { diagram: Diagram; label: string }) {
  const layout = useMemo(() => layoutDiagram(diagram), [diagram]);
  const keys = useMemo(() => foreignKeyColumns(diagram), [diagram]);
  const tables = useMemo(() => new Map(diagram.tables.map((t) => [t.name, t])), [diagram]);
  const box = useRef<HTMLDivElement>(null);
  // The drawing starts at its actual size, where its text is readable, and scrolls.
  const [scale, setZoom] = useState(1);
  const step = (by: number) => {
    const at = ZOOMS.findIndex((z) => z >= scale - 1e-9);
    const next = ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, (at === -1 ? ZOOMS.length - 1 : at) + by))]!;
    setZoom(next);
  };
  const fit = () => {
    const width = box.current?.clientWidth ?? layout.width;
    setZoom(Math.min(1, Math.max(0.1, width / layout.width)));
  };
  return (
    <section aria-label={label} className="space-y-2">
      <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Zoom">
        <Button size="small" onClick={() => step(-1)} disabled={scale <= ZOOMS[0]!}>
          Zoom out
        </Button>
        <Button size="small" onClick={() => step(1)} disabled={scale >= ZOOMS.at(-1)!}>
          Zoom in
        </Button>
        <Button size="small" onClick={() => setZoom(1)}>
          Actual size
        </Button>
        <Button size="small" onClick={fit}>
          Fit width
        </Button>
        <span className="text-xs text-fg-muted" aria-live="polite">
          {Math.round(scale * 100)}%
        </span>
      </div>
      <div
        ref={box}
        tabIndex={0}
        role="region"
        aria-label={`${label}, drawn; scroll to move around it`}
        className="max-h-[75vh] min-h-[200px] overflow-auto rounded-control border border-(--tmb-line) bg-(--tmb-graph-group) focus-visible:outline-(length:--focus-outline-width) focus-visible:outline-(--focus-outline-color)"
      >
        <div style={{ width: layout.width * scale, height: layout.height * scale, position: 'relative' }}>
          <div style={{ width: layout.width, height: layout.height, transform: `scale(${scale})`, transformOrigin: '0 0', position: 'absolute', left: 0, top: 0 }}>
            <svg width={layout.width} height={layout.height} aria-hidden="true" className="absolute top-0 left-0">
              <defs>
                <marker id={ARROW} viewBox="0 0 10 10" refX="10" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
                  <path d="M 0 0 L 10 5 L 0 10 z" style={{ fill: 'var(--tmb-graph-edge)' }} />
                </marker>
              </defs>
              {layout.links.map((l, i) => (
                <g key={i}>
                  <path d={l.path} fill="none" markerEnd={`url(#${ARROW})`} style={{ stroke: 'var(--tmb-graph-edge)', strokeWidth: 1.5 }} />
                  <text
                    x={l.labelX}
                    y={l.labelY}
                    textAnchor="middle"
                    dominantBaseline="middle"
                    fontSize={11}
                    className="font-mono"
                    style={{ fill: 'var(--fgColor-default)', stroke: 'var(--tmb-surface)', strokeWidth: 4, paintOrder: 'stroke', strokeLinejoin: 'round' }}
                  >
                    {l.label}
                  </text>
                </g>
              ))}
            </svg>
            {layout.entities.map((e) => (
              <EntityBox key={e.name} entity={e} table={tables.get(e.name)!} foreign={keys.get(e.name)} />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

const cut = (text: string) => (text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS - 1)}…` : text);

/** One table: its name, each mark in words, and its columns with their keys, type and not null. */
function EntityBox({ entity: e, table, foreign }: { entity: Entity; table: DiagramTable; foreign: Set<string> | undefined }) {
  const notDefined = table.marks.includes(DIAGRAM_MARKS.notDefined);
  return (
    <div
      data-entity={table.name}
      className={`absolute overflow-hidden rounded-inner border bg-(--tmb-graph-node) font-mono text-xs text-fg shadow-(--tmb-hl) ${notDefined ? 'border-dashed border-(--tmb-line-strong)' : 'border-(--tmb-teal)/60'}`}
      style={{ left: e.x, top: e.y, width: e.w, height: e.h }}
    >
      <h3
        className="truncate border-b border-(--tmb-line) bg-(--tmb-graph-focus) px-3 font-semibold"
        style={{ height: HEADER_H, lineHeight: `${HEADER_H - 1}px` }}
        title={table.name}
      >
        {cut(table.name)}
      </h3>
      {table.marks.length > 0 && (
        <ul aria-label={`Marks of ${table.name}`}>
          {table.marks.map((m) => (
            <li key={m} data-mark={m} className="flex items-center px-2" style={{ height: MARK_H }}>
              <Label variant={m === DIAGRAM_MARKS.notDefined ? 'secondary' : 'attention'}>{MARK_TEXT[m]}</Label>
            </li>
          ))}
        </ul>
      )}
      {table.columns.length > 0 && (
        <table className="table-fixed border-collapse" style={{ width: e.w - 2 * PAD, marginLeft: PAD - 1 }} aria-label={`Columns of ${table.name}`}>
          <colgroup>
            <col style={{ width: e.widths.keys }} />
            <col style={{ width: e.widths.name }} />
            <col style={{ width: e.widths.type }} />
            <col style={{ width: e.widths.nullity }} />
          </colgroup>
          <thead className="sr-only">
            <tr>
              <th scope="col">Keys</th>
              <th scope="col">Column</th>
              <th scope="col">Type</th>
              <th scope="col">Not null</th>
            </tr>
          </thead>
          <tbody>
            {table.columns.map((c, i) => {
              const isForeign = foreign?.has(c.name) ?? false;
              return (
                <tr key={`${c.name}-${i}`} style={{ height: ROW_H }}>
                  <td className={`${CELL} font-semibold text-fg`}>
                    {c.primaryKey && <abbr title="primary key">PK</abbr>}
                    {c.primaryKey && isForeign && ' '}
                    {isForeign && <abbr title="foreign key">FK</abbr>}
                  </td>
                  <th scope="row" className={`${CELL} text-left ${c.primaryKey ? 'font-semibold' : 'font-normal'}`} title={c.name}>
                    {cut(c.name)}
                  </th>
                  <td className={`${CELL} text-fg-muted`} title={c.type}>
                    {c.type === '' ? <span className="italic">{UNTYPED}</span> : cut(c.type)}
                  </td>
                  <td className={`${CELL} text-fg-muted`}>{c.notNull ? 'not null' : ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

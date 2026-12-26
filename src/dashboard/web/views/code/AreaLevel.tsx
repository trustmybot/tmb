// The area level of the Code Graph, each direction with one meaning: the areas that use it stand above its
// card and those it uses below, and to the right, column by column, what is inside it, down to the files.
import { ArrowDownIcon, ArrowRightIcon, ArrowUpIcon, ChevronRightIcon, CircleSlashIcon, FileCodeIcon, FileDirectoryFillIcon, FileDirectoryOpenFillIcon, type Icon, LinkIcon, StackIcon } from '@primer/octicons-react';
import { type CSSProperties, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useApis } from '../../api/index.ts';
import { REPO_PARAM, useHashParam } from '../../shared/index.ts';
import { areaLayout, BLOCK_W, BOX_GAP, BOX_H, CARD_H, COLUMN_W, neighbourLink, RAIL } from './areaLayout.ts';
import { InsidePanel } from './AreaPanel.tsx';
import { ArrowMarkers } from './edges.tsx';
import { ACCENT_BORDER, CHEAD, CPAD, curve, EDGE, EDGE_DIMMED, EDGE_HI, FAINT, FOCUS_CARD, GRAPH_CARD, GROUP_BOX, MUTED, NODE_BOX, NODE_BOX_STILL } from './graphStyle.ts';
import { boxesShown, type InsideBox, type InsideColumn, insideColumns, openBoxOf, SHOWN_MAX } from './inside.ts';
import { FocusTitle, GraphAndPanel, GraphHeader } from './LevelGraph.tsx';
import { areaRead, AT_MAP, currentAddress, followed, type GraphAddress, type GraphPath, pathHref, plural } from './navigation.tsx';
import type { AreaData, AreaLink } from './types.ts';

type Side = 'usedBy' | 'uses';
type Pointed = { side: Side; area: string | null };

/** On a phone the parts stand under each other; from there up each has its place on the stage. */
const PLACED = 'sm:absolute sm:left-(--x) sm:top-(--y) sm:w-(--w)';
const placed = (x: number, y: number, width: number) => ({ '--x': `${x}px`, '--y': `${y}px`, '--w': `${width}px` }) as CSSProperties;

const countsOf = (parts: readonly (readonly [n: number, one: string])[]) => parts.flatMap(([n, one]) => (n > 0 ? [plural(n, one)] : [])).join(', ');

export function AreaLevel({ data, at = currentAddress() }: { data: AreaData; at?: GraphAddress }) {
  const repo = useHashParam(REPO_PARAM);
  const names = at.open.flatMap((box) => ('area' in box ? [box.area] : []));
  const reads = useApis<AreaData>(names.map((name) => areaRead(name, repo)));
  const columns = insideColumns(data, at.open, (name) => reads[names.indexOf(name)]!);
  const path: GraphPath = { ...AT_MAP, area: data.name, open: at.open };
  return (
    <section aria-label={`What is around and inside ${data.name}`} className={GRAPH_CARD}>
      <GraphHeader>
        Above and below are other areas: those that use this one, and those it uses. <span className="hidden sm:inline">To the right</span><span className="sm:hidden">Under them</span> is what is inside it: open a box to go deeper, down to a file.
      </GraphHeader>
      <GraphAndPanel panelLabel="Area details" panel={<InsidePanel columns={columns} path={path} filter={at.filter} />}>
        <AreaStage key={data.name} data={data} columns={columns} path={path} />
      </GraphAndPanel>
    </section>
  );
}

function AreaStage({ data, columns, path }: { data: AreaData; columns: readonly InsideColumn[]; path: GraphPath }) {
  const { name, purpose, usedBy, uses } = data;
  const [pointed, setPointed] = useState<Pointed | null>(null);
  const [whole, setWhole] = useState<ReadonlySet<string>>(new Set());
  const arrow = useId().replace(/\W/g, '');
  const newest = useRef<HTMLElement>(null);
  const isOpened = useRef(false);

  const keys = columns.map(({ open }) => JSON.stringify(open));
  const lists = columns.map((column, i) => {
    if (column.state !== 'shown') return null;
    const isWhole = whole.has(keys[i]!);
    const shown = boxesShown(column.boxes, column.openKey, isWhole);
    return { shown, openAt: shown.findIndex(({ key }) => key === column.openKey), hasMore: column.boxes.length > SHOWN_MAX, isWhole };
  });
  const layout = areaLayout(usedBy.length, uses.length, lists.map((list) => (list === null ? { rows: 1, openAt: -1 } : { rows: Math.max(1, list.shown.length) + (list.hasMore ? 1 : 0), openAt: list.openAt })));

  const last = `${keys.at(-1)}:${columns.at(-1)!.state}`;
  useEffect(() => {
    // An address opened with boxes open shows the newest at once; one opened by a press is scrolled to as the page's motion has it.
    if (columns.length > 1) newest.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: isOpened.current ? 'auto' : 'instant' });
    isOpened.current = true;
  }, [last]);

  const isPointed = (side: Side, area: string | null) => pointed?.side === side && pointed.area === area;
  const linked = pointed === null ? null : new Set(data[pointed.side].find(({ area }) => area === pointed.area)?.files);
  const linkClass = (isOn: boolean) => `transition-[stroke,opacity] duration-150 ${isOn ? EDGE_HI : EDGE}`;
  const linksOf = (side: Side) =>
    data[side].map(({ area }, i) => {
      const isOn = isPointed(side, area);
      return <path key={`${side}:${area}`} data-link={side} d={neighbourLink(layout, side, i)} fill="none" strokeWidth="1.3" markerEnd={`url(#${arrow}${isOn ? '-hi' : ''})`} style={{ opacity: pointed === null || isOn ? 1 : EDGE_DIMMED }} className={linkClass(isOn)} />;
    });

  return (
    <div className="flex flex-col gap-4 p-3 sm:relative sm:block sm:h-(--h) sm:w-(--w) sm:p-0" style={{ '--w': `${layout.width}px`, '--h': `${layout.height}px` } as CSSProperties}>
      <svg aria-hidden="true" className="pointer-events-none absolute left-0 top-0 hidden sm:block" style={{ width: layout.width, height: layout.height }}>
        <ArrowMarkers id={arrow} />
        {linksOf('usedBy')}
        {linksOf('uses')}
        {layout.columns.map(({ x, from, toY }, i) => <path key={keys[i]} data-link="inside" d={curve(from.x, from.y, x, toY)} fill="none" strokeWidth="1.3" className={EDGE} />)}
      </svg>
      <Neighbours side="usedBy" area={name} links={usedBy} x={layout.x} y={layout.usedByY} isPointed={isPointed} onPoint={setPointed} />
      <div data-focus className={`sm:h-(--h) ${FOCUS_CARD} ${PLACED}`} style={{ ...placed(layout.x, layout.cardY, BLOCK_W), '--h': `${CARD_H}px` } as CSSProperties}>
        <FocusTitle kind={<><StackIcon size={10} aria-hidden="true" />Area</>} name={name} />
        <div className="line-clamp-3 text-xs">{purpose}</div>
        <div data-stats className={`mt-auto flex flex-wrap gap-x-3 text-[11px] tabular-nums ${MUTED}`}>
          <span>{plural(data.files.length, 'file')}</span>
          <span>{plural(data.concepts.length, 'concept')}</span>
        </div>
      </div>
      <Neighbours side="uses" area={name} links={uses} x={layout.x} y={layout.usesY} isPointed={isPointed} onPoint={setPointed} />
      {columns.map((column, i) => {
        const { x, y } = layout.columns[i]!;
        const list = lists[i];
        const boxes = column.state === 'shown' ? column.boxes : [];
        const count = (kind: InsideBox['kind']) => boxes.filter((box) => box.kind === kind).length;
        return (
          <section key={keys[i]} ref={i === columns.length - 1 ? newest : undefined} data-column={i} aria-label={`Inside ${column.name}`} className={`scroll-mb-24 scroll-m-3 ${GROUP_BOX} ${PLACED}`} style={{ ...placed(x, y, COLUMN_W), padding: `0 ${CPAD}px ${CPAD}px` }}>
            <Heading icon={ArrowRightIcon} text={`Inside ${column.name}`} count={countsOf([[count('area'), i === 0 ? 'smaller area' : 'area'], [count('folder'), 'folder'], [count('file'), 'file']])} />
            {list === null || list === undefined || column.state !== 'shown' ? (
              <ColumnNote column={column} />
            ) : boxes.length === 0 ? (
              <p className={`m-0 text-xs ${FAINT}`}>It holds no file.</p>
            ) : (
              <ul aria-label={`Inside ${column.name}`} className="m-0 flex list-none flex-col p-0" style={{ gap: BOX_GAP }}>
                {list.shown.map((box) => (
                  <li key={box.key}>
                    <InsideBoxLink box={box} isOpen={box.key === column.openKey} path={{ ...path, open: column.open }} mark={i > 0 || linked === null ? null : box.files.some((file) => linked.has(file)) ? 'linked' : 'apart'} />
                  </li>
                ))}
                {list.hasMore && (
                  <li>
                    <MoreButton
                      left={boxes.length - list.shown.length}
                      isWhole={list.isWhole}
                      onToggle={() => setWhole((was) => (was.has(keys[i]!) ? new Set([...was].filter((key) => key !== keys[i])) : new Set([...was, keys[i]!])))}
                    />
                  </li>
                )}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

function Heading({ icon: HeadingIcon, text, count }: { icon: Icon; text: string; count: string }) {
  return (
    <h3 title={count === '' ? text : `${text}: ${count}`} className={`m-0 flex items-center gap-1 text-[11px] font-normal ${MUTED}`} style={{ height: CHEAD }}>
      <HeadingIcon size={12} aria-hidden="true" className="shrink-0" />
      <b className="max-w-[70%] shrink-0 truncate font-semibold text-fg">{text}</b>
      {count !== '' && <span className="min-w-0 truncate tabular-nums">· {count}</span>}
    </h3>
  );
}

function ColumnNote({ column }: { column: InsideColumn }) {
  const note = 'm-0 text-xs';
  if (column.state === 'failed') return <p role="alert" className={`${note} wrap-anywhere`}>{column.message}</p>;
  if (column.state === 'gone') return <p role="status" className={`${note} ${MUTED}`}>It is not here any more.</p>;
  return <p role="status" className={`${note} ${MUTED}`}>Loading…</p>;
}

const SIDES = {
  usedBy: { icon: ArrowUpIcon, heading: 'Used by', none: 'No other area uses it.' },
  uses: { icon: ArrowDownIcon, heading: 'Uses', none: 'It uses no other area.' },
} as const;

/** The areas at one side, each a closed box that shows it in place of this one. */
function Neighbours({ side, area: name, links, x, y, isPointed, onPoint }: { side: Side; area: string; links: readonly AreaLink[]; x: number; y: number; isPointed: (side: Side, area: string | null) => boolean; onPoint: (pointed: Pointed | null) => void }) {
  const { icon, heading, none } = SIDES[side];
  return (
    <section aria-label={heading} className={`${GROUP_BOX} ${PLACED}`} style={{ ...placed(x, y, BLOCK_W), padding: `0 ${RAIL}px ${CPAD}px` }}>
      <Heading icon={icon} text={heading} count={countsOf([[links.filter(({ area }) => area !== null).length, 'area']])} />
      {links.length === 0 ? <p className={`m-0 text-xs ${FAINT}`}>{none}</p> : <ul className="m-0 grid list-none grid-cols-1 p-0 sm:grid-cols-2" style={{ gap: BOX_GAP }}>
        {links.map(({ area, calls, imports }) => {
          const counts = countsOf([[calls, 'call'], [imports, 'import']]);
          const lines = <BoxLines icon={area === null ? CircleSlashIcon : StackIcon} name={area ?? 'Files in no area'} note={counts} />;
          const point = () => onPoint({ side, area });
          return (
            <li key={area ?? ''} className="min-w-0" onMouseEnter={point} onMouseLeave={() => onPoint(null)} onFocus={point} onBlur={() => onPoint(null)}>
              {area === null ? (
                <div title={`Files in no area: ${counts}`} className={NODE_BOX_STILL} style={{ height: BOX_H }}>{lines}</div>
              ) : (
                <a href={pathHref({ ...AT_MAP, area })} title={`${side === 'uses' ? `${name} uses ${area}` : `${area} uses ${name}`}: ${counts}`} className={`${NODE_BOX} ${isPointed(side, area) ? ACCENT_BORDER : ''}`} style={{ height: BOX_H }}>{lines}</a>
              )}
            </li>
          );
        })}
      </ul>}
    </section>
  );
}

function BoxLines({ icon: BoxIcon, name, note, children }: { icon: Icon; name: string; note: string; children?: ReactNode }) {
  return (
    <>
      <BoxIcon size={14} aria-hidden="true" className={`shrink-0 ${MUTED}`} />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-xs text-fg">{name}</span>
        <span className={`block truncate text-[11px] tabular-nums ${MUTED}`}>{note}</span>
      </span>
      {children}
    </>
  );
}

const KINDS = {
  area: { icon: StackIcon, openIcon: StackIcon, word: 'Area' },
  folder: { icon: FileDirectoryFillIcon, openIcon: FileDirectoryOpenFillIcon, word: 'Folder' },
  file: { icon: FileCodeIcon, openIcon: FileCodeIcon, word: 'File' },
} as const;

/** A smaller area or a folder, which opens and closes its column, or a file, which opens as a level of its own. */
function InsideBoxLink({ box, isOpen, path, mark }: { box: InsideBox; isOpen: boolean; path: GraphPath; mark: 'linked' | 'apart' | null }) {
  const { icon, openIcon, word } = KINDS[box.kind];
  const opens = openBoxOf(box);
  const href = pathHref(opens === null ? followed(path, { file: box.key.slice('file:'.length) }) : isOpen ? path : { ...path, open: [...path.open, opens] });
  const functions = plural(box.functions, 'function');
  const counts = box.kind === 'file' ? functions : `${functions}, ${plural(box.files.length, 'file')}`;
  const chip = 'inline-flex shrink-0 items-center gap-0.5 text-[11px] font-semibold text-fg';
  return (
    <a
      href={href}
      data-box={box.kind}
      aria-expanded={opens === null ? undefined : isOpen}
      title={`${word}: ${box.key.slice(box.kind.length + 1)}, ${counts}`}
      className={`${NODE_BOX} ${isOpen || mark === 'linked' ? ACCENT_BORDER : ''} ${mark === 'apart' ? 'opacity-40' : ''}`}
      style={{ height: BOX_H }}
    >
      <BoxLines icon={isOpen ? openIcon : icon} name={box.name} note={`${word} · ${counts}`}>
        {mark === 'linked' && <span className={chip}><LinkIcon size={12} aria-hidden="true" />Linked</span>}
        {isOpen && <span className={chip}>Open</span>}
        {opens !== null && <ChevronRightIcon size={12} aria-hidden="true" className={`shrink-0 ${isOpen ? 'text-fg' : MUTED}`} />}
      </BoxLines>
    </a>
  );
}

function MoreButton({ left, isWhole, onToggle }: { left: number; isWhole: boolean; onToggle: () => void }) {
  return (
    <button type="button" data-more aria-expanded={isWhole} onClick={onToggle} className={`w-full justify-center border-dashed text-xs ${MUTED} ${NODE_BOX}`} style={{ height: BOX_H }}>
      {isWhole ? `Show only the first ${SHOWN_MAX}` : `${left.toLocaleString('en-US')} more: show all`}
    </button>
  );
}

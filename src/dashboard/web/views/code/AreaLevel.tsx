// The area level of the Code Graph, each direction with one meaning: the areas that use it stand above its
// card and those it uses below, and to the right, column by column, its concepts and their functions.
import { ArrowDownIcon, ArrowRightIcon, ArrowUpIcon, ChevronRightIcon, type Icon, LinkIcon } from '@primer/octicons-react';
import { type CSSProperties, type ReactNode, useId, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { type AreaLink, type AreaResult, type ConceptResult, type GraphRead, useApis } from '../../api/index.ts';
import { LoadMoreOnScroll, REPO_PARAM, useHashParam } from '../../shared/index.ts';
import { ExpandingSearch, useRem } from '../../ui/index.ts';
import { areaLayout, BLOCK_W, BOX_GAP, BOX_H, CARD_H, COLUMN_W, type ColumnSize, GROUP_HEAD_H, LIST_MAX_H, neighbourLink, RAIL, SEARCH_ABOVE, SEARCH_BELOW, searchHeight } from './areaLayout.ts';
import { InsidePanel } from './AreaPanel.tsx';
import { ArrowMarkers } from './edges.tsx';
import { TOP } from './folders.ts';
import { ACCENT_BORDER, CHEAD, CPAD, curve, EDGE, EDGE_DIMMED, EDGE_HI, FAINT, FOCUS_CARD, GRAPH_CARD, GROUP_BOX, MUTED, NODE_BOX, NODE_BOX_STILL } from './graphStyle.ts';
import { holdersOf } from './holders.ts';
import { type AreaColumn, boxKey, type ColumnChoice, commonFolder, type ConceptGroup, FIRST_CHOICE, type InsideBox, type InsideColumn, insideColumns, listed } from './inside.ts';
import { AREA_KIND, CONCEPT_KINDS, ConceptCount, type Kind, NO_AREA_KIND, SearchedWords } from './knowledge.tsx';
import { FocusTitle, GraphAndPanel, GraphHeader } from './LevelGraph.tsx';
import { areaRead, AT_MAP, conceptRead, currentAddress, type GraphAddress, type GraphPath, LINK, pathHref, placeHref, plural } from './navigation.tsx';
import { stepBoxKinds, StepBoxes } from './StepBoxes.tsx';

type Side = 'usedBy' | 'uses';
type Pointed = { side: Side; area: string | null };

/** On a phone the parts stand under each other; from there up each has its place on the stage. */
const PLACED = 'sm:absolute sm:left-(--x) sm:top-(--y) sm:w-(--w)';
const placed = (x: number, y: number, width: number) => ({ '--x': `${x}px`, '--y': `${y}px`, '--w': `${width}px` }) as CSSProperties;

const countsOf = (parts: readonly (readonly [n: number, one: string])[]) => parts.flatMap(([n, one]) => (n > 0 ? [plural(n, one)] : [])).join(', ');

export function AreaLevel({ data, at = currentAddress() }: { data: AreaResult; at?: GraphAddress }) {
  const repo = useHashParam(REPO_PARAM);
  const reads = useApis<GraphRead<AreaResult | ConceptResult>>(at.open.map(({ kind, name }) => (kind === 'area' ? areaRead(name, repo) : conceptRead(name, repo))));
  const columns = insideColumns(data, at.open, reads);
  const path: GraphPath = { ...AT_MAP, area: data.name, open: at.open };
  const stage = JSON.stringify([repo, data.name]);
  const choices = useColumnChoices(stage);
  return (
    <section aria-label={`What is around and inside ${data.name}`} className={GRAPH_CARD}>
      <GraphHeader graph="area" drawn={[...neighbourKinds(data), ...columns.flatMap((column) => kindsIn(column, choices.choiceOf(columnKey(column))))]} />
      <GraphAndPanel panelLabel="Area details" panel={<InsidePanel columns={columns} path={path} />}>
        <AreaStage key={stage} choices={choices} data={data} columns={columns} path={path} />
      </GraphAndPanel>
    </section>
  );
}

/** The choices made in the columns of each area since the page was loaded, so that going back to an area shows it as it was left. */
const CHOICES_LEFT = new Map<string, Readonly<Record<string, ColumnChoice>>>();

function useColumnChoices(stage: string) {
  const [, redraw] = useReducer((times: number) => times + 1, 0);
  const choices = CHOICES_LEFT.get(stage) ?? {};
  const choiceOf = (column: string) => choices[column] ?? FIRST_CHOICE;
  const choose = (column: string, change: Partial<ColumnChoice>) => {
    // Read anew, as a scroll and the next rows can both come before the page is drawn again.
    const held = CHOICES_LEFT.get(stage);
    CHOICES_LEFT.set(stage, { ...held, [column]: { ...FIRST_CHOICE, ...held?.[column], ...change } });
    redraw();
  };
  return { choiceOf, choose };
}

const columnKey = ({ open }: InsideColumn) => JSON.stringify(open);

/** The kinds the boxes above and below the area's card draw beside the areas, for the legend. */
const neighbourKinds = ({ usedBy, uses }: AreaResult): Kind[] => ([...usedBy, ...uses].some(({ area }) => area === null) ? [NO_AREA_KIND] : []);

/** The kinds a column's boxes draw beside the areas, for the legend. */
function kindsIn(column: InsideColumn, choice: ColumnChoice): Kind[] {
  if (column.state === 'concept') return stepBoxKinds(column.data.steps);
  return column.state === 'area' ? listed(column, choice).groups.map(({ kind }) => CONCEPT_KINDS[kind]) : [];
}

const NO_GROUPS = { openAt: -1, headings: 0, headingsToOpen: 0, scrolled: 0 };

function sizeOf(column: InsideColumn, choice: ColumnChoice, rem: number): ColumnSize {
  if (column.state === 'concept') return { boxes: holdersOf(column.data.steps).map(({ steps }) => steps.length) };
  if (column.state !== 'area') return { rows: 1, atMost: 1, ...NO_GROUPS, head: 0 };
  const { rows, groups, left, hasFilter } = listed(column, choice);
  const isOpen = (box: InsideBox) => boxKey(box) === column.openKey;
  return { rows: rows.length + (left > 0 ? 1 : 0), atMost: column.boxes.length, openAt: rows.findIndex(isOpen), head: hasFilter ? searchHeight(rem) : 0, headings: groups.length, headingsToOpen: groups.findIndex(({ boxes }) => boxes.some(isOpen)) + 1, scrolled: choice.scrolled };
}

function AreaStage({ choices: { choiceOf, choose }, data, columns, path }: { choices: ReturnType<typeof useColumnChoices>; data: AreaResult; columns: readonly InsideColumn[]; path: GraphPath }) {
  const { name, purpose, usedBy, uses } = data;
  const [pointed, setPointed] = useState<Pointed | null>(null);
  const rem = useRem();
  const arrow = useId().replace(/\W/g, '');
  const newest = useRef<HTMLElement>(null);

  const keys = columns.map(columnKey);
  const layout = areaLayout(usedBy.length, uses.length, columns.map((column, i) => sizeOf(column, choiceOf(keys[i]!), rem)));

  const last = `${keys.at(-1)}:${columns.at(-1)!.state}`;
  useLayoutEffect(() => {
    // A smooth scroll waits for the page's own to end before the graph's starts.
    if (columns.length > 1) newest.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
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
        <FocusTitle kind={<><AREA_KIND.icon size={10} aria-hidden="true" />{AREA_KIND.word}</>} name={name} />
        <div className="line-clamp-3 text-xs">{purpose}</div>
        <div data-stats className={`mt-auto flex flex-wrap gap-x-3 text-[11px] tabular-nums ${MUTED}`}>
          <span>{plural(data.files.length, 'file')}</span>
          <ConceptCount count={data.concepts.length} />
        </div>
      </div>
      <Neighbours side="uses" area={name} links={uses} x={layout.x} y={layout.usesY} isPointed={isPointed} onPoint={setPointed} />
      {columns.map((column, i) => {
        const { x, y } = layout.columns[i]!;
        const key = keys[i]!;
        const at = { ...path, open: column.open };
        return (
          <section key={key} ref={i === columns.length - 1 ? newest : undefined} data-column={i} aria-label={column.title} className={`scroll-mb-24 scroll-m-3 ${column.state === 'concept' ? '' : GROUP_BOX} ${PLACED}`} style={{ ...placed(x, y, COLUMN_W), padding: column.state === 'concept' ? 0 : `0 ${CPAD}px ${CPAD}px` }}>
            <Heading icon={ArrowRightIcon} text={column.title} count={holdingOf(column)} />
            {column.state === 'area' ? (
              <AreaBoxes column={column} choice={choiceOf(key)} onChoose={(change) => choose(key, change)} linked={i > 0 ? null : linked} path={at} />
            ) : column.state === 'concept' ? (
              <StepBoxes label={column.title} data={column.data} path={at} />
            ) : (
              <ColumnNote column={column} />
            )}
          </section>
        );
      })}
    </div>
  );
}

function holdingOf(column: InsideColumn): string {
  if (column.state === 'concept') return countsOf([[column.data.steps.length, column.data.kind === 'flow' ? 'step' : 'place']]);
  if (column.state !== 'area') return '';
  const areas = column.boxes.filter(({ kind }) => kind === 'area').length;
  return countsOf([[areas, 'smaller area'], [column.boxes.length - areas, 'concept']]);
}

const BoxList = ({ label, children }: { label: string; children: ReactNode }) => <ul aria-label={label} className="m-0 flex list-none flex-col p-0" style={{ gap: BOX_GAP }}>{children}</ul>;

function GroupHeading({ group: { kind, matches, count }, isSearched }: { group: ConceptGroup; isSearched: boolean }) {
  const { icon: KindIcon, many } = CONCEPT_KINDS[kind];
  return (
    <h4 className={`m-0 flex items-center gap-1 text-[11px] font-normal ${MUTED}`} style={{ height: GROUP_HEAD_H }}>
      <KindIcon size={12} aria-hidden="true" className="shrink-0" />
      <b className="font-semibold text-fg">{many}</b>
      <span className="tabular-nums">{isSearched ? `${matches} of ${count}` : count}</span>
    </h4>
  );
}

/** The list's room beyond its boxes, taken back by its margin, so that it does not cut their focus outlines. */
const LIST_BOX: CSSProperties = { maxHeight: LIST_MAX_H + 2 * BOX_GAP, padding: `${BOX_GAP}px ${CPAD}px`, margin: `-${BOX_GAP}px -${CPAD}px 0`, scrollPaddingBlock: BOX_GAP };
/** As wide as the column, not as what a scrollbar leaves of it, so that the line stays on its box. */
const LIST_ROWS: CSSProperties = { gap: BOX_GAP, width: '100cqi' };

/** Scrolls the list so far that its open box is in view, when it is not. */
function showOpenBox(list: HTMLElement) {
  const box = list.querySelector('[aria-expanded="true"]')?.getBoundingClientRect();
  const view = list.getBoundingClientRect();
  if (box && (box.top < view.top || box.bottom > view.bottom)) list.scrollTop += box.top - view.top - (view.height - box.height) / 2;
}

/** An area's smaller areas and concepts, and under them how much of its code is in no concept. */
function AreaBoxes({ column, choice, onChoose, linked, path }: { column: AreaColumn; choice: ColumnChoice; onChoose: (change: Partial<ColumnChoice>) => void; linked: ReadonlySet<number> | null; path: GraphPath }) {
  const { boxes, name, openKey } = column;
  const { rows, areas, groups, shown, left, next, hasFilter, matches } = listed(column, choice);
  const isSearched = choice.typed.trim() !== '';
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = choice.scrolled;
  }, []);
  useLayoutEffect(() => {
    if (openKey === null) return;
    // Kept, so that closing the box does not take the rows down to it away.
    if (shown > choice.shown) onChoose({ shown });
    if (scroller.current) showOpenBox(scroller.current);
  }, [openKey]);
  const search = (typed: string) => {
    if (scroller.current) scroller.current.scrollTop = 0;
    onChoose({ ...FIRST_CHOICE, typed });
  };
  const list = (label: string, listedBoxes: readonly InsideBox[]) => (
    <BoxList label={label}>
      {listedBoxes.map((box) => (
        <li key={boxKey(box)}>
          <InsideBoxLink box={box} isOpen={boxKey(box) === openKey} path={path} mark={linked === null ? null : box.files.some((file) => linked.has(file)) ? 'linked' : 'apart'} />
        </li>
      ))}
    </BoxList>
  );
  return (
    <>
      {hasFilter && (
        <div data-search-room style={{ padding: `${SEARCH_ABOVE}px 0 ${SEARCH_BELOW}px` }}>
          <ExpandingSearch label={`Search what is inside ${name}`} placeholder="Search by name or text" value={choice.typed} onValueChange={search} openWidth="100%" />
          <span role="status" className="sr-only">{isSearched ? `${matches} of ${boxes.length} match` : ''}</span>
        </div>
      )}
      {boxes.length > 0 && rows.length === 0 && <p data-no-match className={`m-0 text-xs ${MUTED}`}>Nothing here matches.</p>}
      {rows.length > 0 && (
        <div className="@container">
          <div ref={scroller} data-list className="relative overflow-x-hidden overflow-y-auto" style={LIST_BOX} onScroll={(event) => onChoose({ scrolled: event.currentTarget.scrollTop })}>
            <div className="flex flex-col" style={LIST_ROWS}>
              {areas.length > 0 && list('Smaller areas', areas)}
              {groups.map((group) => (
                <div key={group.kind} data-group={group.kind} className="flex flex-col" style={{ gap: BOX_GAP }}>
                  <GroupHeading group={group} isSearched={isSearched} />
                  {list(CONCEPT_KINDS[group.kind].many, group.boxes)}
                </div>
              ))}
              {left > 0 && <LoadMoreOnScroll key={`${choice.typed} ${shown}`} onMore={() => onChoose({ shown: shown + next })} />}
            </div>
          </div>
        </div>
      )}
      <SearchedWords query={choice.typed} />
      <Coverage data={column.data} isAlone={boxes.length === 0} />
    </>
  );
}

/** How many of the area's files no concept has a step in, with the way to them in the Files tab. */
function Coverage({ data: { files, concepts }, isAlone }: { data: AreaResult; isAlone: boolean }) {
  const covered = new Set(concepts.flatMap((concept) => concept.files));
  const outside = files.filter((_, place) => !covered.has(place));
  const held = plural(files.length, 'file');
  const told =
    files.length === 0 ? 'It holds no product file.'
    : concepts.length === 0 ? `It has no concept yet. It holds ${held}.`
    : outside.length === 0 ? `No file is left out: its ${held} ${files.length === 1 ? 'is' : 'are'} in concepts.`
    : `${outside.length} of its ${held} ${outside.length === 1 ? 'is' : 'are'} in no concept.`;
  const folder = commonFolder((outside.length === 0 ? files : outside).map(({ path }) => path)) || TOP;
  return (
    <p data-coverage className={`m-0 ${isAlone ? 'text-xs' : 'pt-2 text-[11px] leading-tight'} ${MUTED}`}>
      {told}{files.length > 0 && <> <a className="tmb-link" href={placeHref({ dir: folder })} title={folder === TOP ? 'The top folder' : folder}>Show in Files</a></>}
    </p>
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
          const lines = <BoxLines icon={(area === null ? NO_AREA_KIND : AREA_KIND).icon} name={area ?? NO_AREA_KIND.word} note={counts} />;
          const point = () => onPoint({ side, area });
          return (
            <li key={area ?? ''} className="min-w-0" onMouseEnter={point} onMouseLeave={() => onPoint(null)} onFocus={point} onBlur={() => onPoint(null)}>
              {area === null ? (
                <div title={`${NO_AREA_KIND.word}: ${counts}`} className={NODE_BOX_STILL} style={{ height: BOX_H }}>{lines}</div>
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

/** `kind` is the word for the icon, for a screen reader. */
function BoxLines({ icon: BoxIcon, kind, name, note, children }: { icon: Icon; kind?: string; name: string; note: ReactNode; children?: ReactNode }) {
  return (
    <>
      <BoxIcon size={14} aria-hidden="true" className={`shrink-0 ${MUTED}`} />
      {kind !== undefined && <span className="sr-only">{`${kind}: `}</span>}
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-xs text-fg">{name}</span>
        <span className={`block truncate text-[11px] tabular-nums ${MUTED}`}>{note}</span>
      </span>
      {children}
    </>
  );
}

/** A smaller area or a concept, which opens and closes its column. */
function InsideBoxLink({ box, isOpen, path, mark }: { box: InsideBox; isOpen: boolean; path: GraphPath; mark: 'linked' | 'apart' | null }) {
  const { icon: BoxIcon, word } = box.kind === 'area' ? AREA_KIND : CONCEPT_KINDS[box.concept];
  const { kind, name } = box;
  const state = (
    <>
      {mark === 'linked' && <span className="inline-flex items-center gap-0.5 font-semibold text-fg"><LinkIcon size={11} aria-hidden="true" />Linked</span>}
      {isOpen && <span className="font-semibold text-fg">Open</span>}
    </>
  );
  return (
    <a
      href={pathHref(isOpen ? path : { ...path, open: [...path.open, { kind, name }] })}
      data-box={kind}
      aria-expanded={isOpen}
      title={`${word}: ${name}`}
      className={`${NODE_BOX} ${isOpen || mark === 'linked' ? ACCENT_BORDER : ''} ${mark === 'apart' ? 'opacity-40' : ''}`}
      style={{ height: BOX_H }}
    >
      {box.kind === 'area' ? (
        <BoxLines kind={word} icon={BoxIcon} name={name} note={<ConceptCount count={box.concepts} />}><span className="flex shrink-0 gap-1.5 text-[11px]">{state}</span></BoxLines>
      ) : (
        <>
          <BoxIcon size={14} aria-hidden="true" className={`shrink-0 ${MUTED}`} />
          <span className="sr-only">{`${word}: `}</span>
          <span data-name className="line-clamp-2 min-w-0 flex-1 whitespace-normal text-xs leading-tight text-fg wrap-anywhere">{name}</span>
          {(isOpen || mark === 'linked') && <span className="flex shrink-0 flex-col items-end gap-px text-[11px] leading-none">{state}</span>}
        </>
      )}
      <ChevronRightIcon size={12} aria-hidden="true" className={`shrink-0 ${isOpen ? 'text-fg' : MUTED}`} />
    </a>
  );
}

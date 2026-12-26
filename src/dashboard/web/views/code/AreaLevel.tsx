// The area level of the Code Graph, each direction with one meaning: the areas that use it stand above its
// card and those it uses below, and to the right, column by column, its concepts and their functions.
import { ArrowDownIcon, ArrowRightIcon, ArrowUpIcon, ChevronRightIcon, CircleSlashIcon, CodeIcon, CodeSquareIcon, FileCodeIcon, type Icon, LinkIcon, NumberIcon, StackIcon, TypographyIcon } from '@primer/octicons-react';
import { type CSSProperties, type ReactNode, useId, useLayoutEffect, useRef, useState } from 'react';
import { useApis } from '../../api/index.ts';
import { Badge, REPO_PARAM, useHashParam } from '../../shared/index.ts';
import { ExpandingSearch, useRem } from '../../ui/index.ts';
import { areaLayout, BLOCK_W, BOX_GAP, BOX_H, CARD_H, COLUMN_W, type ColumnSize, CONNECTIONS_H, GROUP_HEAD_H, neighbourLink, RAIL, SEARCH_ABOVE, SEARCH_BELOW, searchHeight } from './areaLayout.ts';
import { ConnectionsLink, InsidePanel } from './AreaPanel.tsx';
import { ArrowMarkers } from './edges.tsx';
import { TOP } from './folders.ts';
import { ACCENT_BORDER, CHEAD, CPAD, curve, EDGE, EDGE_DIMMED, EDGE_HI, FAINT, FOCUS_CARD, GRAPH_CARD, GROUP_BOX, MUTED, NODE_BOX, NODE_BOX_STILL } from './graphStyle.ts';
import { type AreaColumn, boxKey, type ColumnChoice, commonFolder, type ConceptGroup, FIRST_CHOICE, type InsideBox, type InsideColumn, insideColumns, listed, SHOWN_FIRST } from './inside.ts';
import { CONCEPT_KINDS, SearchedWords } from './knowledge.tsx';
import { FocusTitle, GraphAndPanel, GraphHeader } from './LevelGraph.tsx';
import { areaRead, AT_MAP, baseName, conceptRead, currentAddress, followed, type GraphAddress, type GraphPath, LINK, pathHref, placeHref, plural } from './navigation.tsx';
import type { AreaData, AreaLink, ConceptData, ConceptStep } from './types.ts';

type Side = 'usedBy' | 'uses';
type Pointed = { side: Side; area: string | null };

/** On a phone the parts stand under each other; from there up each has its place on the stage. */
const PLACED = 'sm:absolute sm:left-(--x) sm:top-(--y) sm:w-(--w)';
const placed = (x: number, y: number, width: number) => ({ '--x': `${x}px`, '--y': `${y}px`, '--w': `${width}px` }) as CSSProperties;

const countsOf = (parts: readonly (readonly [n: number, one: string])[]) => parts.flatMap(([n, one]) => (n > 0 ? [plural(n, one)] : [])).join(', ');

export function AreaLevel({ data, at = currentAddress() }: { data: AreaData; at?: GraphAddress }) {
  const repo = useHashParam(REPO_PARAM);
  const reads = useApis<AreaData | ConceptData>(at.open.map(({ kind, name }) => (kind === 'area' ? areaRead(name, repo) : conceptRead(name, repo))));
  const columns = insideColumns(data, at.open, reads);
  const path: GraphPath = { ...AT_MAP, area: data.name, open: at.open };
  const stage = JSON.stringify([repo, data.name]);
  return (
    <section aria-label={`What is around and inside ${data.name}`} className={GRAPH_CARD}>
      <GraphHeader>
        Above and below are other areas: those that use this one, and those it uses. <span className="hidden sm:inline">To the right</span><span className="sm:hidden">Under them</span> are its concepts, what the code does: open one to see its functions.
      </GraphHeader>
      <GraphAndPanel panelLabel="Area details" panel={<InsidePanel columns={columns} path={path} />}>
        <AreaStage key={stage} stage={stage} data={data} columns={columns} path={path} />
      </GraphAndPanel>
    </section>
  );
}

/** The choices made in the columns of each area since the page was loaded, so that going back to an area shows it as it was left. */
const CHOICES_LEFT = new Map<string, Readonly<Record<string, ColumnChoice>>>();

function useColumnChoices(stage: string) {
  const [choices, setChoices] = useState(CHOICES_LEFT.get(stage) ?? {});
  const choiceOf = (column: string) => choices[column] ?? FIRST_CHOICE;
  const choose = (column: string, choice: ColumnChoice) => {
    const next = { ...choices, [column]: choice };
    CHOICES_LEFT.set(stage, next);
    setChoices(next);
  };
  return { choiceOf, choose };
}

const NO_GROUPS = { openAt: -1, headings: 0, headingsToOpen: 0 };

function sizeOf(column: InsideColumn, choice: ColumnChoice, rem: number): ColumnSize {
  if (column.state === 'concept') return { rows: column.data.steps.length, atMost: column.data.steps.length, ...NO_GROUPS, head: CONNECTIONS_H };
  if (column.state !== 'area') return { rows: 1, atMost: 1, ...NO_GROUPS, head: 0 };
  const { rows, groups, left, hasFilter } = listed(column, choice);
  const isOpen = (box: InsideBox) => boxKey(box) === column.openKey;
  return { rows: rows.length + (left > 0 ? 1 : 0), atMost: column.boxes.length, openAt: rows.findIndex(isOpen), head: hasFilter ? searchHeight(rem) : 0, headings: groups.length, headingsToOpen: groups.findIndex(({ boxes }) => boxes.some(isOpen)) + 1 };
}

function AreaStage({ stage, data, columns, path }: { stage: string; data: AreaData; columns: readonly InsideColumn[]; path: GraphPath }) {
  const { name, purpose, usedBy, uses } = data;
  const [pointed, setPointed] = useState<Pointed | null>(null);
  const { choiceOf, choose } = useColumnChoices(stage);
  const rem = useRem();
  const arrow = useId().replace(/\W/g, '');
  const newest = useRef<HTMLElement>(null);

  const keys = columns.map(({ open }) => JSON.stringify(open));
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
        const key = keys[i]!;
        const at = { ...path, open: column.open };
        return (
          <section key={key} ref={i === columns.length - 1 ? newest : undefined} data-column={i} aria-label={column.title} className={`scroll-mb-24 scroll-m-3 ${GROUP_BOX} ${PLACED}`} style={{ ...placed(x, y, COLUMN_W), padding: `0 ${CPAD}px ${CPAD}px` }}>
            <Heading icon={ArrowRightIcon} text={column.title} count={holdingOf(column)} />
            {column.state === 'area' ? (
              <AreaBoxes column={column} choice={choiceOf(key)} onChoose={(choice) => choose(key, choice)} linked={i > 0 ? null : linked} path={at} />
            ) : column.state === 'concept' ? (
              <StepBoxes title={column.title} data={column.data} path={at} />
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

/** Tells of the kinds that no heading stands for yet, as every one of them is still behind the button. */
const unlistedText = (unlisted: readonly ConceptGroup[]) => (unlisted.length === 0 ? '' : ` (${unlisted.map(({ kind, matches }) => plural(matches, CONCEPT_KINDS[kind].word.toLowerCase())).join(', ')})`);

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

/** An area's smaller areas and concepts, and under them how much of its code is in no concept. */
function AreaBoxes({ column, choice, onChoose, linked, path }: { column: AreaColumn; choice: ColumnChoice; onChoose: (choice: ColumnChoice) => void; linked: ReadonlySet<number> | null; path: GraphPath }) {
  const { boxes, name, openKey } = column;
  const { rows, areas, groups, unlisted, left, next, hasFilter, matches } = listed(column, choice);
  const isSearched = choice.typed.trim() !== '';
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
          <ExpandingSearch label={`Search what is inside ${name}`} placeholder="Search by name or text" value={choice.typed} onValueChange={(typed) => onChoose({ typed, shown: SHOWN_FIRST })} openWidth="100%" />
          <span role="status" className="sr-only">{isSearched ? `${matches} of ${boxes.length} match` : ''}</span>
        </div>
      )}
      {boxes.length > 0 && rows.length === 0 && <p data-no-match className={`m-0 text-xs ${MUTED}`}>Nothing here matches.</p>}
      {rows.length > 0 && (
        <div className="flex flex-col" style={{ gap: BOX_GAP }}>
          {areas.length > 0 && list('Smaller areas', areas)}
          {groups.map((group) => (
            <div key={group.kind} data-group={group.kind} className="flex flex-col" style={{ gap: BOX_GAP }}>
              <GroupHeading group={group} isSearched={isSearched} />
              {list(CONCEPT_KINDS[group.kind].many, group.boxes)}
            </div>
          ))}
          {left > 0 && (
            <button type="button" data-more onClick={() => onChoose({ ...choice, shown: choice.shown + next })} className={`w-full justify-center border-dashed text-xs ${MUTED} ${NODE_BOX}`} style={{ height: BOX_H }}>
              {`${left} more${unlistedText(unlisted)}: show ${next === left ? 'all' : next}`}
            </button>
          )}
        </div>
      )}
      <SearchedWords query={choice.typed} />
      <Coverage data={column.data} isAlone={boxes.length === 0} />
    </>
  );
}

/** How many of the area's files no concept has a step in, with the way to them in the Files tab. */
function Coverage({ data: { files, concepts }, isAlone }: { data: AreaData; isAlone: boolean }) {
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
      {told}{files.length > 0 && <> <a className="text-fg underline" href={placeHref({ dir: folder })} title={folder === TOP ? 'The top folder' : folder}>Show in Files</a></>}
    </p>
  );
}

function StepBoxes({ title, data: { name, kind, steps }, path }: { title: string; data: ConceptData; path: GraphPath }) {
  return (
    <>
      <div className="text-xs" style={{ height: CONNECTIONS_H }}><ConnectionsLink concept={name} path={path} /></div>
      <BoxList label={title}>
        {steps.map((step, i) => <li key={`${i}:${step.path}#${step.qualifiedName}`}><StepBox step={step} number={kind === 'flow' ? i + 1 : null} path={path} /></li>)}
      </BoxList>
    </>
  );
}

const FILE_KIND = { icon: FileCodeIcon, word: 'File' };
const GONE_KIND = { icon: CodeIcon, word: 'Code' };
const SYMBOL_KINDS: Readonly<Record<string, { icon: Icon; word: string }>> = {
  function: { icon: CodeIcon, word: 'Function' },
  method: { icon: CodeSquareIcon, word: 'Method' },
  type: { icon: TypographyIcon, word: 'Type' },
  global_variable: { icon: NumberIcon, word: 'Variable' },
};
const symbolKind = (kind: string) => SYMBOL_KINDS[kind] ?? { icon: CodeIcon, word: `${kind[0]!.toUpperCase()}${kind.slice(1).replaceAll('_', ' ')}` };

/** One step: a function, a variable or a whole file, which opens as a level of its own; code that is gone opens nothing. */
function StepBox({ step: { path: file, qualifiedName, present, kind }, number, path }: { step: ConceptStep; number: number | null; path: GraphPath }) {
  const isFile = qualifiedName === '';
  const { icon, word } = isFile ? FILE_KIND : kind === null ? GONE_KIND : symbolKind(kind);
  const title = `${word}: ${isFile ? file : `${qualifiedName} in ${file}`}`;
  const lines = (
    <>
      {number !== null && <span className={`w-4 shrink-0 text-right text-[11px] tabular-nums ${MUTED}`}>{number}</span>}
      <BoxLines icon={icon} name={isFile ? baseName(file) : qualifiedName} note={isFile ? word : `${word} · ${baseName(file)}`}>{!present && <Badge value="code_gone" />}</BoxLines>
    </>
  );
  return present ? (
    <a href={pathHref(followed(path, isFile ? { file } : { file, fn: qualifiedName }))} data-box="step" title={title} className={NODE_BOX} style={{ height: BOX_H }}>{lines}</a>
  ) : (
    <div data-box="step" title={title} className={NODE_BOX_STILL} style={{ height: BOX_H }}>{lines}</div>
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

/** A smaller area or a concept, which opens and closes its column. */
function InsideBoxLink({ box, isOpen, path, mark }: { box: InsideBox; isOpen: boolean; path: GraphPath; mark: 'linked' | 'apart' | null }) {
  const { icon: BoxIcon, word } = box.kind === 'area' ? { icon: StackIcon, word: 'Area' } : CONCEPT_KINDS[box.concept];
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
        <BoxLines icon={BoxIcon} name={name} note={`${word} · ${plural(box.concepts, 'concept')}`}><span className="flex shrink-0 gap-1.5 text-[11px]">{state}</span></BoxLines>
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

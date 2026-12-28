// What the graph's levels, its search and its panels share of areas and concepts: their links, a concept's
// kind and a piece of code's by icon and word, the legend of those a view draws, and the search limited to one area.
import {
  AppsIcon, CircleSlashIcon, CodeIcon, CodescanIcon, CodeSquareIcon, ColumnsIcon, CrossReferenceIcon, DatabaseIcon, DotFillIcon, FileCodeIcon, FileDirectoryIcon, GearIcon, GitMergeIcon, type Icon, KebabHorizontalIcon, KeyIcon, LawIcon,
  ListOrderedIcon, LockIcon, MentionIcon, NoteIcon, NumberIcon, PackageIcon, PaintbrushIcon, PinIcon, PlugIcon, RowsIcon, SearchIcon, StackIcon, TagIcon, TerminalIcon, ToolsIcon, TrashIcon, TypographyIcon, WorkflowIcon, ZapIcon,
} from '@primer/octicons-react';
import { Fragment } from 'react';
import { searchedWordsNote } from '../../../../topic-search.ts';
import { ApiError } from '../../api/index.ts';
import { AREA_MEANING, CONCEPT_MEANING, freshHref, hashPath, HelpToggletip, hrefWith } from '../../shared/index.ts';
import { isWholeFile } from './holders.ts';
import { GRAPH_PATH, LINK, plural } from './navigation.tsx';
import type { ConceptKind, ConceptStep } from './types.ts';

export const areaHref = (name: string) => freshHref(GRAPH_PATH, { area: name });
export const conceptHref = (name: string) => freshHref(GRAPH_PATH, { concept: name });

/** The address's parameter that names the area the search is limited to; `area` names the one shown. */
export const SEARCH_AREA_PARAM = 'in';

/** The graphs the page draws, by the name over each: the areas and their concepts, and the files and their functions. */
export const GRAPHS = { area: { name: 'Area Graph' }, dependency: { name: 'Dependency Graph' } } as const;
export type GraphKind = keyof typeof GRAPHS;

export type Kind = { icon: Icon; word: string };

export const AREA_KIND = { icon: StackIcon, word: 'Area' };
/** A concept as such, where whether it is a flow or a rule is not what is shown. */
export const CONCEPT_KIND = { icon: NoteIcon, word: 'Concept' };
export const NO_AREA_KIND = { icon: CircleSlashIcon, word: 'Files in no area' };
export const CONCEPT_KINDS: Readonly<Record<ConceptKind, Kind & { many: string; steps: string }>> = {
  flow: { icon: WorkflowIcon, word: 'Flow', many: 'Flows', steps: 'Steps in order' },
  rule: { icon: LawIcon, word: 'Rule', many: 'Rules', steps: 'Places in the code' },
};

type LegendEntry = { icon: Icon; words: readonly string[] };

/**
 * The icon of each word the server gives a piece of code (src/dashboard/graph/code-words.ts), in the legend's
 * order. Words share an icon only when no language has both.
 */
export const CODE_ICONS: readonly LegendEntry[] = [
  { icon: PackageIcon, words: ['Class'] },
  { icon: RowsIcon, words: ['Struct', 'Record'] },
  { icon: GitMergeIcon, words: ['Union'] },
  { icon: PlugIcon, words: ['Interface', 'Trait'] },
  { icon: MentionIcon, words: ['Annotation interface'] },
  { icon: ListOrderedIcon, words: ['Enum', 'Enumeration'] },
  { icon: CrossReferenceIcon, words: ['Type alias', 'Alias'] },
  { icon: TypographyIcon, words: ['Type'] },
  { icon: AppsIcon, words: ['Module', 'Namespace'] },
  { icon: CodeIcon, words: ['Function', 'Subroutine'] },
  { icon: CodescanIcon, words: ['Associated function'] },
  { icon: CodeSquareIcon, words: ['Method', 'Member function'] },
  { icon: ToolsIcon, words: ['Constructor'] },
  { icon: TrashIcon, words: ['Destructor'] },
  { icon: TerminalIcon, words: ['Procedure'] },
  { icon: ZapIcon, words: ['Trigger'] },
  { icon: TagIcon, words: ['Attribute', 'Property', 'Field', 'Member'] },
  { icon: DotFillIcon, words: ['Enum constant'] },
  { icon: ColumnsIcon, words: ['Record component'] },
  { icon: NumberIcon, words: ['Global variable', 'Variable'] },
  { icon: LockIcon, words: ['Constant'] },
  { icon: PinIcon, words: ['Static'] },
  { icon: PaintbrushIcon, words: ['Selector'] },
  { icon: KeyIcon, words: ['Key'] },
  { icon: GearIcon, words: ['Setting'] },
  { icon: DatabaseIcon, words: ['Data source'] },
  { icon: FileCodeIcon, words: ['File'] },
  { icon: FileDirectoryIcon, words: ['Folder'] },
];
const ICON_OF = new Map(CODE_ICONS.flatMap(({ icon, words }) => words.map((word) => [word, icon] as const)));

export const codeKind = (word: string): Kind => ({ icon: ICON_OF.get(word) ?? KebabHorizontalIcon, word });

/** What holds a concept's steps. */
export const HOLDER_KINDS = { file: codeKind('File'), folder: codeKind('Folder') };

/** A step's icon and word; code that is gone has neither a kind nor a language left to name it by. */
export const stepKind = (step: Pick<ConceptStep, 'qualifiedName' | 'word'>): Kind => (isWholeFile(step) ? HOLDER_KINDS.file : codeKind(step.word ?? 'Code'));

/** The kinds a view draws, each word once, those that share an icon together: that of the files in no area, a concept's, then the code's. */
export function legendEntries(drawn: readonly Kind[]): LegendEntry[] {
  const words = new Set(drawn.map(({ word }) => word));
  const order: LegendEntry[] = [...[NO_AREA_KIND, ...Object.values(CONCEPT_KINDS)].map(({ icon, word }) => ({ icon, words: [word] })), ...CODE_ICONS];
  const known = new Set(order.flatMap((entry) => entry.words));
  const others = { icon: KebabHorizontalIcon, words: [...words].filter((word) => !known.has(word)).sort() };
  return [...order.map(({ icon, words: all }) => ({ icon, words: all.filter((word) => words.has(word)) })), others].filter((entry) => entry.words.length > 0);
}

/** The word sets the baseline, so it stands on one line with the words around it and its icon is centred on it. */
function LegendKind({ kind: { icon: KindIcon, word } }: { kind: Kind }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      <KindIcon size={12} aria-hidden="true" className="shrink-0" />
      <span className="self-baseline">{word}</span>
    </span>
  );
}

export function ConceptCount({ count }: { count: number }) {
  return (
    <span className="inline-flex items-center gap-1">
      <CONCEPT_KIND.icon size={11} aria-hidden="true" className="shrink-0" />
      {plural(count, 'concept')}
    </span>
  );
}

/** The words of the graph, of which an area and a concept tell what they are on request, and those of the kinds a view draws, `drawn`, with their icons. */
export function GraphLegend({ drawn = [] }: { drawn?: readonly Kind[] }) {
  return (
    <ul role="list" aria-label="Icons" data-legend className="m-0 flex min-w-0 flex-[1_1_16rem] list-none flex-wrap items-baseline gap-x-3.5 gap-y-1 p-0 text-xs text-fg">
      <li><HelpToggletip term={AREA_KIND.word} text={AREA_MEANING}><LegendKind kind={AREA_KIND} /></HelpToggletip></li>
      <li><HelpToggletip term={CONCEPT_KIND.word} text={CONCEPT_MEANING}><LegendKind kind={CONCEPT_KIND} /></HelpToggletip></li>
      {legendEntries(drawn).map(({ icon, words }) => <li key={words[0]}><LegendKind kind={{ icon, word: words.join(', ') }} /></li>)}
    </ul>
  );
}

/** Says above a search's results that only the first words of a long query were searched, and `where` when that is not so of all of them. */
export function SearchedWords({ query, where = '' }: { query: string; where?: string }) {
  const note = searchedWordsNote(query);
  return note === null ? null : <p role="status" data-searched-words className="px-3 py-2 text-sm text-fg-muted">{`${note}${where}`}</p>;
}

/** Opens the search inside an area: over what the graph shows now, or afresh from another view. */
export function SearchInArea({ name }: { name: string }) {
  const limit = { [SEARCH_AREA_PARAM]: name };
  return (
    <a data-search-in={name} className={`${LINK} inline-flex items-center gap-1`} href={hashPath() === GRAPH_PATH ? hrefWith(limit) : freshHref(GRAPH_PATH, limit)}>
      <SearchIcon size={12} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 wrap-anywhere">{`Search in ${name}`}</span>
    </a>
  );
}

/** The closest names a graph read's answer about an unknown one holds, under `key`; null for any other answer. */
export function closestNames(error: Error | null, key: 'areas' | 'concepts'): string[] | null {
  const names = error instanceof ApiError && error.status === 404 ? error.body[key] : undefined;
  return Array.isArray(names) ? names : null;
}

/** The engine's message about an unknown name, its list of the closest names at the end as links. */
export function ClosestNames({ message, closest, hrefOf }: { message: string; closest: string[]; hrefOf: (name: string) => string }) {
  const named = closest.join(', ');
  return (
    <>
      {message.endsWith(named) ? message.slice(0, message.length - named.length) : `${message}: `}
      {closest.map((name, i) => (
        <Fragment key={name}>
          {i > 0 && ', '}
          <a data-closest className={LINK} href={hrefOf(name)}>{name}</a>
        </Fragment>
      ))}
    </>
  );
}

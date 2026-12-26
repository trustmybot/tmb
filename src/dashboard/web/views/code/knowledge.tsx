// What the graph's levels, its search and its panels share of areas and concepts: their links, a concept's
// kind and a step's by icon and word, the legend of them all, and the search limited to one area.
import { CodeIcon, CodeSquareIcon, FileCodeIcon, FileDirectoryIcon, type Icon, KebabHorizontalIcon, LawIcon, NumberIcon, SearchIcon, StackIcon, TypographyIcon, WorkflowIcon } from '@primer/octicons-react';
import { Fragment } from 'react';
import { searchedWordsNote } from '../../../../topic-search.ts';
import { ApiError } from '../../api/index.ts';
import { freshHref, hashPath, hrefWith } from '../../shared/index.ts';
import { MUTED } from './graphStyle.ts';
import { isWholeFile } from './holders.ts';
import { GRAPH_PATH, LINK } from './navigation.tsx';
import type { ConceptKind, ConceptStep } from './types.ts';

export const areaHref = (name: string) => freshHref(GRAPH_PATH, { area: name });
export const conceptHref = (name: string) => freshHref(GRAPH_PATH, { concept: name });

/** The address's parameter that names the area the search is limited to; `area` names the one shown. */
export const SEARCH_AREA_PARAM = 'in';

type Kind = { icon: Icon; word: string };

export const AREA_KIND = { icon: StackIcon, word: 'Area', meaning: 'a part of the project and its files' };
export const CONCEPT_MEANING = 'one thing the code does';
export const CONCEPT_KINDS: Readonly<Record<ConceptKind, Kind & { many: string; steps: string; meaning: string }>> = {
  flow: { icon: WorkflowIcon, word: 'Flow', many: 'Flows', steps: 'Steps in order', meaning: 'steps in order' },
  rule: { icon: LawIcon, word: 'Rule', many: 'Rules', steps: 'Places in the code', meaning: 'what always holds' },
};

/** What a concept's steps are and what holds them, by the graph's name of the kind; `other` stands for every kind not named here. */
export const CODE_KINDS = {
  function: { icon: CodeIcon, word: 'Function' },
  method: { icon: CodeSquareIcon, word: 'Method' },
  type: { icon: TypographyIcon, word: 'Type' },
  global_variable: { icon: NumberIcon, word: 'Variable' },
  file: { icon: FileCodeIcon, word: 'File' },
  folder: { icon: FileDirectoryIcon, word: 'Folder' },
  other: { icon: KebabHorizontalIcon, word: 'Other code' },
} as const satisfies Record<string, Kind>;

const isNamedKind = (kind: string): kind is keyof typeof CODE_KINDS => Object.hasOwn(CODE_KINDS, kind);

/** A step's icon and word; one of a kind with no icon of its own still says its kind. */
export function stepKind(step: Pick<ConceptStep, 'qualifiedName' | 'kind'>): Kind {
  const { kind } = step;
  if (isWholeFile(step)) return CODE_KINDS.file;
  if (kind === null) return { ...CODE_KINDS.other, word: 'Code' };
  return isNamedKind(kind) ? CODE_KINDS[kind] : { ...CODE_KINDS.other, word: `${kind[0]!.toUpperCase()}${kind.slice(1).replaceAll('_', ' ')}` };
}

function LegendKind({ kind: { icon: KindIcon, word } }: { kind: Kind }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      <KindIcon size={12} aria-hidden="true" className="shrink-0" />
      <b className="font-semibold text-fg">{word}</b>
    </span>
  );
}

/** What each icon of the graph stands for. */
export function GraphLegend() {
  return (
    <ul role="list" aria-label="Icons" data-legend className={`m-0 flex min-w-0 flex-[1_1_16rem] list-none flex-wrap items-center gap-x-3.5 gap-y-1 p-0 text-xs ${MUTED}`}>
      <li><LegendKind kind={AREA_KIND} />{`: ${AREA_KIND.meaning}`}</li>
      <li>
        <b className="font-semibold text-fg">Concept</b>
        {`: ${CONCEPT_MEANING}, as `}
        {Object.values(CONCEPT_KINDS).map((kind, i) => <Fragment key={kind.word}>{i > 0 && ' or '}a <LegendKind kind={kind} />{` (${kind.meaning})`}</Fragment>)}
      </li>
      {Object.values(CODE_KINDS).map((kind) => <li key={kind.word}><LegendKind kind={kind} /></li>)}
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

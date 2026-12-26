// What the graph's levels, its search and its panels share of areas and concepts: their links, a concept's
// kind by icon and word, and the search limited to one area.
import { type Icon, LawIcon, SearchIcon, WorkflowIcon } from '@primer/octicons-react';
import { Fragment } from 'react';
import { searchedWordsNote } from '../../../../topic-search.ts';
import { ApiError } from '../../api/index.ts';
import { freshHref, hashPath, hrefWith } from '../../shared/index.ts';
import { GRAPH_PATH, LINK } from './navigation.tsx';
import type { ConceptKind } from './types.ts';

export const areaHref = (name: string) => freshHref(GRAPH_PATH, { area: name });
export const conceptHref = (name: string) => freshHref(GRAPH_PATH, { concept: name });

/** The address's parameter that names the area the search is limited to; `area` names the one shown. */
export const SEARCH_AREA_PARAM = 'in';

export const CONCEPT_KINDS: Readonly<Record<ConceptKind, { icon: Icon; word: string; many: string; steps: string }>> = {
  flow: { icon: WorkflowIcon, word: 'Flow', many: 'Flows', steps: 'Steps in order' },
  rule: { icon: LawIcon, word: 'Rule', many: 'Rules', steps: 'Places in the code' },
};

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

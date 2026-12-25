// What the Areas and the Concepts parts share: their addresses, which entries are open, the search box
// that filters both, and a function or file the planner named, with its link.
import { CodeIcon, FileCodeIcon, type Icon, LawIcon, SearchIcon, WorkflowIcon } from '@primer/octicons-react';
import { useEffect, useRef, useState } from 'react';
import { searchedWordsNote } from '../../../../topic-search.ts';
import { Badge, freshHref, hashPath, hrefWith, replaceHash, useListParams } from '../../shared/index.ts';
import { Blankslate, ExpandingSearch } from '../../ui/index.ts';
import { LINK, placeParams, type Place } from './navigation.tsx';
import type { CodeAnchor, Concept } from './types.ts';

export const AREAS_PATH = 'code/areas';
export const CONCEPTS_PATH = 'code/concepts';
export const areaHref = (name: string) => freshHref(AREAS_PATH, { area: name });
/** The parameter of the Code graph view's address that names the area its search is limited to. */
export const SEARCH_AREA_PARAM = 'area';

export const conceptHref = (name: string) => freshHref(CONCEPTS_PATH, { concept: name });

/** The link from an area or a concept to a place in the Code graph view, without what this view has open. */
export const codeHref = (place: Place) => freshHref('code', placeParams(place));

export const CONCEPT_KINDS: Readonly<Record<Concept['kind'], { icon: Icon; word: string; group: string; about: string; unit: string }>> = {
  flow: { icon: WorkflowIcon, word: 'Flow', group: 'Flows', about: 'How something moves through the code, step by step.', unit: 'step' },
  rule: { icon: LawIcon, word: 'Rule', group: 'Rules', about: 'What must always hold, and the places in the code that keep it.', unit: 'place' },
};

/** The status of a concept that no longer holds. */
export const BROKEN = 'broken';

const SEARCH_PARAM = 'q';

/** The link to a part's list, searched by `query`. */
export const searchHref = (path: string, query: string) => freshHref(path, { [SEARCH_PARAM]: query });

export function PartSearch({ label }: { label: string }) {
  const search = useListParams().get(SEARCH_PARAM) ?? '';
  return <ExpandingSearch label={label} placeholder={label} value={search} onValueChange={(text) => replaceHash(hrefWith({ [SEARCH_PARAM]: text }))} />;
}

/** The search in the address. */
export const usePartSearch = () => (useListParams().get(SEARCH_PARAM) ?? '').trim();

/** Says above a search's results that only the first words of a long query were searched, and `where` when that is not so of all of them. */
export function SearchedWords({ query, where = '' }: { query: string; where?: string }) {
  const note = searchedWordsNote(query);
  return note === null ? null : <p role="status" data-searched-words className="px-3 py-2 text-sm text-fg-muted">{`${note}${where}`}</p>;
}

const SEARCHED_IN = {
  areas: 'The search looks in names, purposes and patterns.',
  concepts: 'The search looks in names, texts, design pages, and the code and areas each concept touches.',
};

export const NothingFound = ({ noun, search }: { noun: keyof typeof SEARCHED_IN; search: string }) => (
  <Blankslate icon={SearchIcon} heading={`No ${noun} match “${search}”`} description={SEARCHED_IN[noun]} />
);

export type EntryParam = 'area' | 'concept';

export const entryId = (param: EntryParam, name: string) => `${param}-${name}`;

/** Which entries are open: those pressed, and the one the address names in `param`, which the page scrolls to when a link opened it. */
export function useOpenEntries(param: EntryParam) {
  const named = useListParams().get(param);
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set(named === null ? [] : [named]));
  const [seen, setSeen] = useState(named);
  const pressed = useRef<string | null>(null);
  if (named !== seen) {
    setSeen(named);
    if (named !== null) setOpened(new Set([...opened, named]));
  }
  useEffect(() => {
    if (named !== null && named !== pressed.current) document.getElementById(entryId(param, named))?.scrollIntoView({ block: 'start' });
    pressed.current = null;
  }, [named, param]);
  return (name: string) => ({
    isOpen: opened.has(name),
    onToggle: () => {
      const next = new Set(opened);
      if (next.delete(name)) {
        if (named === name) replaceHash(hrefWith({ [param]: null }));
      } else {
        next.add(name);
        pressed.current = name;
        replaceHash(hrefWith({ [param]: name }));
      }
      setOpened(next);
    },
  });
}

/** Opens the Code graph view's search inside an area: over the place shown there now, or afresh from another view. */
export function SearchInArea({ name }: { name: string }) {
  const limit = { [SEARCH_AREA_PARAM]: name };
  return (
    <a data-search-in={name} className={`${LINK} inline-flex items-center gap-1`} href={hashPath() === 'code' ? hrefWith(limit) : freshHref('code', limit)}>
      <SearchIcon size={12} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 wrap-anywhere">{`Search in ${name}`}</span>
    </a>
  );
}

export const anchorIcon = ({ qualifiedName }: CodeAnchor): Icon => (qualifiedName === '' ? FileCodeIcon : CodeIcon);

/** A function or a file by its name, its path under it, linked to the Code graph view; one whose code is gone says so and has no link. */
export function AnchoredCode({ anchor: { path, qualifiedName, present } }: { anchor: CodeAnchor }) {
  const name = qualifiedName === '' ? path.slice(path.lastIndexOf('/') + 1) : qualifiedName;
  return (
    <div data-anchor className="min-w-0 text-sm">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        {present ? (
          <a className={`${LINK} min-w-0 font-mono wrap-anywhere`} href={codeHref(qualifiedName === '' ? { file: path } : { file: path, fn: qualifiedName })}>
            {name}
          </a>
        ) : (
          <>
            <span className="min-w-0 font-mono text-fg wrap-anywhere">{name}</span>
            <Badge value="code_gone" />
          </>
        )}
      </div>
      <div className="font-mono text-xs text-fg-muted wrap-anywhere">{path}</div>
    </div>
  );
}

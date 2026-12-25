// The Code Graph page's search, tmb's own: a topic finds the concepts and the areas about it first, then
// its functions and types, so a person who knows no function's name still finds the code. The address may
// limit it to one area, which the box shows as a label.
import { CodeIcon, type Icon, StackIcon, WorkflowIcon } from '@primer/octicons-react';
import { Fragment, type KeyboardEvent, type ReactNode, useEffect, useId, useState } from 'react';
import { ApiError, useApi } from '../../api/index.ts';
import { EntryKind, hrefWith, replaceHash, useHashParam } from '../../shared/index.ts';
import { ExpandingSearch } from '../../ui/index.ts';
import { areaHref, AREAS_PATH, CONCEPT_KINDS, conceptHref, CONCEPTS_PATH, SEARCH_AREA_PARAM, SearchedWords, searchHref } from './knowledge.tsx';
import { graphQuery, LINK, placeHref } from './navigation.tsx';
import type { Area, AreasData, Found, SearchData } from './types.ts';

const SHORTEST_SEARCH = 2;

type Entry = { key: string; href: string; icon: Icon; kind?: string; name: string; detail?: string };
/** A group of results; `first` is its first entry's place among all that the arrow keys move through. */
type Group = { label: string; first: number; entries: Entry[]; all?: { href: string; text: string } };

const conceptEntry = ({ name, kind }: Area['concepts'][number], detail?: string): Entry => ({ key: name, href: conceptHref(name), icon: CONCEPT_KINDS[kind].icon, kind: CONCEPT_KINDS[kind].word, name, detail });

const OUTSIDE_KINDS = {
  concept: { icon: WorkflowIcon, word: 'Concept', hrefOf: conceptHref },
  area: { icon: StackIcon, word: 'Area', hrefOf: areaHref },
};

function placed(groups: Omit<Group, 'first'>[]): Group[] {
  let first = 0;
  return groups
    .filter((group) => group.entries.length > 0)
    .map((group) => {
      const at = { ...group, first };
      first += group.entries.length + (group.all === undefined ? 0 : 1);
      return at;
    });
}

export function groupsOf({ concepts, areas, hits, outside = [] }: SearchData, query: string, area: string | null = null): Group[] {
  /** The link to the view that lists every match; the views do not limit their search to an area. */
  const allIn = (view: string, path: string, { mayHaveMore }: Found<unknown>): Group['all'] =>
    mayHaveMore && area === null ? { href: searchHref(path, query), text: `Show all in ${view}` } : undefined;
  return placed([
    { label: 'Concepts', entries: concepts.first.map((concept) => conceptEntry(concept, concept.body)), all: allIn('Concepts', CONCEPTS_PATH, concepts) },
    {
      label: 'Areas',
      entries: areas.first.map(({ name, purpose }) => ({ key: name, href: areaHref(name), icon: StackIcon, name, detail: purpose })),
      all: allIn('Areas', AREAS_PATH, areas),
    },
    {
      label: 'Functions and types',
      entries: hits.map(({ name, qualifiedName, path, line }) => {
        const at = line === null ? path : `${path}:${line}`;
        return { key: `${at} ${qualifiedName}`, href: placeHref({ file: path, fn: qualifiedName }), icon: CodeIcon, name, detail: at };
      }),
    },
    {
      label: `Outside ${area}`,
      entries: outside.map(({ kind, name }) => {
        const { icon, word, hrefOf } = OUTSIDE_KINDS[kind];
        return { key: `${kind} ${name}`, href: hrefOf(name), icon, kind: word, name };
      }),
    },
  ]);
}

/** The closest areas an answer about an unknown area names; null for any other answer. */
function closestAreas(error: Error | null): string[] | null {
  const areas = error instanceof ApiError && error.status === 404 ? error.body['areas'] : undefined;
  return Array.isArray(areas) ? areas : null;
}

export function GraphSearch({ repo }: { repo: string | null }) {
  const area = useHashParam(SEARCH_AREA_PARAM) || null;
  const [text, setText] = useState('');
  const [at, setAt] = useState(-1);
  /** Whether an empty box shows what its area holds: while the search is in use, until a result is opened. */
  const [isBrowsing, setIsBrowsing] = useState(false);
  const listId = useId();
  const query = text.trim();
  const isAsked = query.length >= SHORTEST_SEARCH;
  const listsArea = area !== null && query === '' && isBrowsing;
  const areas = useApi<AreasData>(`graph/areas?${graphQuery({}, repo)}`, { enabled: listsArea });
  const listed = listsArea ? areas.data?.areas.find(({ name }) => name === area) : undefined;
  const isUnlisted = listsArea && areas.data !== undefined && listed === undefined;
  const found = useApi<SearchData>(`graph/search?${graphQuery({ q: query, ...(area === null ? {} : { area }) }, repo)}`, { enabled: isAsked || isUnlisted, keepPrevious: true });
  const closest = isAsked || isUnlisted ? closestAreas(found.error) : null;
  const answer = isAsked ? found.data : undefined;
  const groups = answer !== undefined ? groupsOf(answer, query, area) : listed !== undefined ? placed([{ label: 'Concepts', entries: listed.concepts.map((concept) => conceptEntry(concept)) }]) : null;
  const hrefs = groups?.flatMap(({ entries, all }) => [...entries.map((entry) => entry.href), ...(all === undefined ? [] : [all.href])]) ?? [];
  const optionId = (index: number) => `${listId}-${index}`;
  const activeId = at === -1 ? undefined : optionId(at);

  useEffect(() => {
    if (activeId !== undefined) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  const search = (value: string) => {
    setText(value);
    setAt(-1);
    setIsBrowsing(true);
  };
  const leave = () => {
    setText('');
    setAt(-1);
    setIsBrowsing(false);
  };
  const browse = () => setIsBrowsing(true);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') browse();
    if (e.nativeEvent.isComposing || hrefs.length === 0) return;
    if (e.key === 'ArrowDown') setAt((at + 1) % hrefs.length);
    else if (e.key === 'ArrowUp') setAt(at <= 0 ? hrefs.length - 1 : at - 1);
    else if (e.key === 'Enter' && hrefs[at] !== undefined) {
      window.location.hash = hrefs[at];
      leave();
    } else return;
    e.preventDefault();
  };
  const optionProps = (index: number) => ({ id: optionId(index), role: 'option', 'aria-selected': index === at, href: hrefs[index]!, onClick: leave });
  const searchAllAreas = () => {
    setAt(-1);
    replaceHash(hrefWith({ [SEARCH_AREA_PARAM]: null }));
  };

  return (
    <ExpandingSearch
      label="Find a concept, area or function"
      placeholder="Find a concept, area or function"
      value={text}
      onValueChange={search}
      openWidth="34rem"
      className="relative min-w-0"
      scope={area === null ? undefined : { label: `in ${area}`, onRemove: searchAllAreas }}
      onLeave={() => setIsBrowsing(false)}
      inputProps={{ role: 'combobox', autoComplete: 'off', 'aria-autocomplete': 'list', 'aria-expanded': groups !== null && groups.length > 0, 'aria-controls': listId, 'aria-activedescendant': activeId, onKeyDown, onFocus: browse, onClick: browse }}
    >
      {groups === null && closest === null ? null : (
        <div className="absolute top-full left-0 z-10 mt-1 max-h-[min(36rem,70vh)] w-full overflow-auto rounded-control border border-(--tmb-line-strong) bg-(--tmb-popover) text-sm shadow-(--shadow-floating-small)">
          <SearchedWords query={query} where=" in concepts and areas" />
          {closest !== null ? <UnknownArea message={found.error!.message} closest={closest} /> : null}
          {answer?.note !== undefined ? <Said>{answer.note}</Said> : null}
          {groups === null ? null : groups.length > 0 ? (
            <Results id={listId} groups={groups} optionProps={optionProps} />
          ) : listed !== undefined ? (
            <Said>{`No concept has a step in ${listed.name}.`}</Said>
          ) : answer?.note === undefined ? (
            <Said>{`Nothing matches “${query}”. The search looks in concepts, areas, and functions and types.`}</Said>
          ) : null}
        </div>
      )}
    </ExpandingSearch>
  );
}

const Said = ({ children }: { children: ReactNode }) => <p role="status" className="px-3 py-2 text-fg-muted wrap-anywhere">{children}</p>;

/** The engine's message, its list of the closest areas at the end as links that search in each. */
export function UnknownArea({ message, closest }: { message: string; closest: string[] }) {
  const named = closest.join(', ');
  return (
    <Said>
      {message.endsWith(named) ? message.slice(0, message.length - named.length) : `${message}: `}
      {closest.map((name, i) => (
        <Fragment key={name}>
          {i > 0 && ', '}
          <a data-closest-area className={LINK} href={hrefWith({ [SEARCH_AREA_PARAM]: name })}>{name}</a>
        </Fragment>
      ))}
    </Said>
  );
}

const OPTION = 'block min-w-0 px-3 py-1.5 tmb-row-hover aria-selected:outline-2 aria-selected:-outline-offset-2 aria-selected:outline-(--tmb-teal)';

type OptionProps = (index: number) => { id: string; role: string; 'aria-selected': boolean; href: string; onClick: () => void };

const Results = ({ id, groups, optionProps }: { id: string; groups: Group[]; optionProps: OptionProps }) => (
  <div id={id} role="listbox" aria-label="Search results">
    {groups.map(({ label, first, entries, all }) => (
      <div key={label} role="group" aria-label={label} data-search-group={label} className="border-t border-(--tmb-line) py-1 first:border-t-0">
        <div aria-hidden="true" className="px-3 py-1 text-xs font-semibold text-fg-muted">{label}</div>
        {entries.map((entry, i) => (
          <a key={entry.key} data-search-entry className={OPTION} {...optionProps(first + i)}>
            <span className="flex min-w-0 items-center gap-2">
              <entry.icon size={16} className="shrink-0 text-fg-muted" aria-hidden="true" />
              {entry.kind === undefined ? null : <EntryKind>{entry.kind}</EntryKind>}
              <span title={entry.name} className="min-w-0 truncate font-semibold text-fg">{entry.name}</span>
            </span>
            {entry.detail === undefined ? null : <span className="block truncate pl-6 text-xs text-fg-muted">{entry.detail}</span>}
          </a>
        ))}
        {all === undefined ? null : <a className={`${OPTION} ${LINK} pl-9 text-xs`} {...optionProps(first + entries.length)}>{all.text}</a>}
      </div>
    ))}
  </div>
);

// The Code Graph page's search: a topic finds the concepts and the areas about it first, then the
// functions and types named by it, so a person who knows no function's name still finds the code.
import { CodeIcon, type Icon, StackIcon } from '@primer/octicons-react';
import { type KeyboardEvent, useEffect, useId, useState } from 'react';
import { splitAskedAs } from '../../../../topic-search.ts';
import { useApi } from '../../api/index.ts';
import { EntryKind } from '../../shared/index.ts';
import { ExpandingSearch } from '../../ui/index.ts';
import { areaHref, AREAS_PATH, CONCEPT_KINDS, conceptHref, CONCEPTS_PATH, SearchedWords, searchHref } from './knowledge.tsx';
import { functionPlace, graphQuery, LINK, placeHref } from './navigation.tsx';
import type { SearchData } from './types.ts';

const SHORTEST_SEARCH = 2;

type Entry = { key: string; href: string; icon: Icon; kind?: string; name: string; unnamed?: boolean; detail: string };
/** A group of results; `first` is its first entry's place among all that the arrow keys move through. */
type Group = { label: string; first: number; entries: Entry[]; all?: { href: string; text: string } };

/** The link to a view that holds more matches than the results list. */
const allIn = (view: string, path: string, query: string, { first, total }: { first: unknown[]; total: number }): Group['all'] =>
  total > first.length ? { href: searchHref(path, query), text: `Show all ${total} in ${view}` } : undefined;

export function groupsOf({ concepts, areas, hits }: SearchData, query: string): Group[] {
  const groups: Omit<Group, 'first'>[] = [
    {
      label: 'Concepts',
      entries: concepts.first.map(({ name, kind, body }) => ({ key: name, href: conceptHref(name), icon: CONCEPT_KINDS[kind].icon, kind: CONCEPT_KINDS[kind].word, name, detail: splitAskedAs(body).shown })),
      all: allIn('Concepts', CONCEPTS_PATH, query, concepts),
    },
    {
      label: 'Areas',
      entries: areas.first.map(({ name, purpose }) => ({ key: name, href: areaHref(name), icon: StackIcon, name, detail: purpose })),
      all: allIn('Areas', AREAS_PATH, query, areas),
    },
    {
      label: 'Functions and types',
      entries: hits.map((hit) => ({
        key: String(hit.id),
        href: placeHref(functionPlace(hit)),
        icon: CodeIcon,
        name: hit.name,
        unnamed: hit.unnamed,
        detail: hit.line === null ? hit.path : `${hit.path}:${hit.line}`,
      })),
    },
  ];
  let first = 0;
  return groups
    .filter((group) => group.entries.length > 0)
    .map((group) => {
      const placed = { ...group, first };
      first += group.entries.length + (group.all === undefined ? 0 : 1);
      return placed;
    });
}

export function GraphSearch({ repo }: { repo: string | null }) {
  const [text, setText] = useState('');
  const [at, setAt] = useState(-1);
  const listId = useId();
  const query = text.trim();
  const isAsked = query.length >= SHORTEST_SEARCH;
  const found = useApi<SearchData>(`graph/search?${graphQuery({ q: query }, repo)}`, { enabled: isAsked, keepPrevious: true });
  const groups = isAsked && found.data ? groupsOf(found.data, query) : null;
  const hrefs = groups?.flatMap(({ entries, all }) => [...entries.map((entry) => entry.href), ...(all === undefined ? [] : [all.href])]) ?? [];
  const optionId = (index: number) => `${listId}-${index}`;
  const activeId = at === -1 ? undefined : optionId(at);

  useEffect(() => {
    if (activeId !== undefined) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  const search = (value: string) => {
    setText(value);
    setAt(-1);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing || hrefs.length === 0) return;
    if (e.key === 'ArrowDown') setAt((at + 1) % hrefs.length);
    else if (e.key === 'ArrowUp') setAt(at <= 0 ? hrefs.length - 1 : at - 1);
    else if (e.key === 'Enter' && hrefs[at] !== undefined) {
      window.location.hash = hrefs[at];
      search('');
    } else return;
    e.preventDefault();
  };
  const optionProps = (index: number) => ({ id: optionId(index), role: 'option', 'aria-selected': index === at, href: hrefs[index]!, onClick: () => search('') });

  return (
    <ExpandingSearch
      label="Find a concept, area or function"
      placeholder="Find a concept, area or function"
      value={text}
      onValueChange={search}
      openWidth="34rem"
      className="relative min-w-0"
      inputProps={{ role: 'combobox', autoComplete: 'off', 'aria-autocomplete': 'list', 'aria-expanded': groups !== null && groups.length > 0, 'aria-controls': listId, 'aria-activedescendant': activeId, onKeyDown }}
    >
      {groups === null ? null : (
        <div className="absolute top-full left-0 z-10 mt-1 max-h-[min(36rem,70vh)] w-full overflow-auto rounded-control border border-(--tmb-line-strong) bg-(--tmb-popover) text-sm shadow-(--shadow-floating-small)">
          <SearchedWords query={query} />
          {groups.length === 0 ? <NothingMatches query={query} /> : <Results id={listId} groups={groups} optionProps={optionProps} />}
        </div>
      )}
    </ExpandingSearch>
  );
}

const NothingMatches = ({ query }: { query: string }) => (
  <p role="status" className="px-3 py-2 text-fg-muted wrap-anywhere">{`Nothing matches “${query}”. The search looks in concepts, areas, and functions and types.`}</p>
);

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
              <span title={entry.name} className={`min-w-0 truncate text-fg ${entry.unnamed ? 'italic' : 'font-semibold'}`}>{entry.name}</span>
            </span>
            <span className="block truncate pl-6 text-xs text-fg-muted">{entry.detail}</span>
          </a>
        ))}
        {all === undefined ? null : <a className={`${OPTION} ${LINK} pl-9 text-xs`} {...optionProps(first + entries.length)}>{all.text}</a>}
      </div>
    ))}
  </div>
);

// The Code Graph page's search, tmb's own: a topic finds the concepts and the areas about it first, then
// its code, so a person who knows no function's name still finds it. The address may limit it to one area,
// which the box shows as a label.
import { CodeIcon, StackIcon, WorkflowIcon } from '@primer/octicons-react';
import { type KeyboardEvent, useState } from 'react';
import { useApi } from '../../api/index.ts';
import { hrefWith, replaceHash, useHashParam } from '../../shared/index.ts';
import { ExpandingSearch, Flash } from '../../ui/index.ts';
import { areaHref, ClosestNames, closestNames, CONCEPT_KINDS, conceptHref, SEARCH_AREA_PARAM, SearchedWords } from './knowledge.tsx';
import { graphQuery, placeHref } from './navigation.tsx';
import { type Entry, type Group, placed, ResultPanel, Results, Said, SHORTEST_SEARCH, useResultList } from './ResultList.tsx';
import type { Area, AreasData, SearchData } from './types.ts';

const conceptEntry = ({ name, kind }: Area['concepts'][number], detail?: string): Entry => ({ key: name, href: conceptHref(name), icon: CONCEPT_KINDS[kind].icon, kind: CONCEPT_KINDS[kind].word, name, detail });

const OUTSIDE_KINDS = {
  concept: { icon: WorkflowIcon, word: 'Concept', hrefOf: conceptHref },
  area: { icon: StackIcon, word: 'Area', hrefOf: areaHref },
};

/** The engine's kinds of code in words. */
const CODE_KINDS: ReadonlyMap<string, string> = new Map([
  ['function', 'Function'],
  ['method', 'Method'],
  ['type', 'Type'],
  ['field', 'Field'],
  ['global_variable', 'Constant'],
  ['selector', 'CSS selector'],
  ['setting', 'Setting'],
  ['data_source', 'Data source'],
]);

export function groupsOf({ concepts, areas, hits, outside = [] }: SearchData, area: string | null = null): Group[] {
  const moreOf = (noun: string, { mayHaveMore }: { mayHaveMore: boolean }) => (mayHaveMore ? `More ${noun} may match. Add a word to narrow the search.` : undefined);
  return placed([
    { label: 'Concepts', entries: concepts.first.map((concept) => conceptEntry(concept, concept.body)), more: moreOf('concepts', concepts) },
    {
      label: 'Areas',
      entries: areas.first.map(({ name, purpose }) => ({ key: name, href: areaHref(name), icon: StackIcon, name, detail: purpose })),
      more: moreOf('areas', areas),
    },
    {
      label: 'Code',
      entries: hits.map(({ id, name, qualifiedName, kind, path, line }) => {
        const at = line === null ? path : `${path}:${line}`;
        return { key: String(id), href: placeHref({ file: path, fn: qualifiedName }), icon: CodeIcon, kind: CODE_KINDS.get(kind) ?? kind, name, detail: at };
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

/** An answer with the search it answers. */
type Answered = { answer: SearchData; query: string; area: string | null; repo: string | null };

/** What an earlier search found where this one looks, and nothing it said of its own words. */
const earlierGroups = (earlier: Answered | null, area: string | null, repo: string | null): Group[] =>
  earlier === null || earlier.area !== area || earlier.repo !== repo ? [] : groupsOf({ ...earlier.answer, outside: [] }, area);

export function GraphSearch({ repo }: { repo: string | null }) {
  const area = useHashParam(SEARCH_AREA_PARAM) || null;
  const [text, setText] = useState('');
  const [earlier, setEarlier] = useState<Answered | null>(null);
  /** Whether an empty box shows what its area holds: while the search is in use, until a result is opened or the search is closed. */
  const [isBrowsing, setIsBrowsing] = useState(false);
  const query = text.trim();
  const isAsked = query.length >= SHORTEST_SEARCH;
  const listsArea = area !== null && query === '' && isBrowsing;
  const areas = useApi<AreasData>(`graph/areas?${graphQuery({}, repo)}`, { enabled: listsArea });
  const listed = listsArea ? areas.data?.areas.find(({ name }) => name === area) : undefined;
  const isUnlisted = listsArea && areas.data !== undefined && listed === undefined;
  const found = useApi<SearchData>(`graph/search?${graphQuery({ q: query, ...(area === null ? {} : { area }) }, repo)}`, { enabled: isAsked || isUnlisted });
  const answer = isAsked ? found.data : undefined;
  if (answer !== undefined && answer !== earlier?.answer) setEarlier({ answer, query, area, repo });
  const read = isAsked || isUnlisted ? found : listsArea ? areas : null;
  const isSearching = read !== null && read.data === undefined && read.error === null;
  const closest = isAsked || isUnlisted ? closestNames(found.error, 'areas') : null;
  const failure = closest === null && read?.data === undefined ? (read?.error ?? null) : null;
  const groups =
    answer !== undefined
      ? groupsOf(answer, area)
      : listed !== undefined
        ? placed([{ label: 'Concepts', entries: listed.concepts.map((concept) => conceptEntry(concept)) }])
        : isAsked && isSearching
          ? earlierGroups(earlier, area, repo)
          : null;
  const isEarlier = isSearching && groups !== null && groups.length > 0;
  const list = useResultList({ groups, within: JSON.stringify([repo, area]), onOpen: () => leave() });

  const search = (value: string) => {
    setText(value);
    list.forget();
    setIsBrowsing(true);
  };
  const leave = () => {
    setText('');
    setEarlier(null);
    list.forget();
    setIsBrowsing(false);
  };
  const browse = () => setIsBrowsing(true);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') browse();
    list.inputProps.onKeyDown(e);
  };
  const searchAllAreas = () => replaceHash(hrefWith({ [SEARCH_AREA_PARAM]: null }));

  return (
    <ExpandingSearch
      label="Search for an area, concept, or function"
      placeholder="Search for an area, concept, or function"
      value={text}
      onValueChange={search}
      openWidth="34rem"
      className="relative min-w-0"
      scope={area === null ? undefined : { label: `in ${area}`, onRemove: searchAllAreas }}
      onLeave={() => setIsBrowsing(false)}
      onClose={leave}
      inputProps={{ ...list.inputProps, onKeyDown, onFocus: browse, onClick: browse }}
    >
      {groups === null && closest === null && failure === null && !isSearching ? null : (
        <ResultPanel>
          {isSearching ? <Said>Searching…</Said> : null}
          {isEarlier ? <p className="px-3 pb-2 text-xs text-fg-muted wrap-anywhere">{`Below are the results for “${earlier!.query}”.`}</p> : null}
          {failure !== null ? <Flash variant="danger">{`The search failed: ${failure.message}`}</Flash> : null}
          {answer !== undefined ? <SearchedWords query={query} where=" in concepts and areas" /> : null}
          {closest !== null ? <Said><ClosestNames message={found.error!.message} closest={closest} hrefOf={(name) => hrefWith({ [SEARCH_AREA_PARAM]: name })} /></Said> : null}
          {answer?.note !== undefined ? <Said>{answer.note}</Said> : null}
          {groups === null ? null : groups.length > 0 ? (
            <Results {...list.listProps} groups={groups} isEarlier={isEarlier} />
          ) : listed !== undefined ? (
            <Said>{`No concept has a step in ${listed.name}.`}</Said>
          ) : answer !== undefined && answer.note === undefined ? (
            <Said>{`Nothing matches “${query}”. The search looks in concepts, areas and code.`}</Said>
          ) : null}
        </ResultPanel>
      )}
    </ExpandingSearch>
  );
}

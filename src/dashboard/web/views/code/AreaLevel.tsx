// The area level of the Code Graph: the areas that use it and that it uses around its own card, and in the
// side panel what it holds, narrowed by one filter.
import { type ReactNode, useMemo } from 'react';
import { rankByTopic, splitAskedAs } from '../../../../topic-search.ts';
import { Badge, FIELD, hrefWith, replaceHash } from '../../shared/index.ts';
import { FILTER_PARAM } from './address.ts';
import { MUTED } from './graphStyle.ts';
import { CONCEPT_KINDS, SearchedWords, SearchInArea } from './knowledge.tsx';
import { FocusTitle, LevelGraph, type LevelNode, StatTiles } from './LevelGraph.tsx';
import { currentAddress, followed, type GraphAddress, type GraphPath, LINK, pathHref, plural } from './navigation.tsx';
import { KindIcon } from './PassingConcepts.tsx';
import type { AreaData, AreaLink } from './types.ts';

const areaPath = (area: string): GraphPath => ({ area, concept: null, walk: [], here: null });

function areaNodes(links: readonly AreaLink[], textOf: (name: string) => string): LevelNode[] {
  return [...links]
    .sort((a, b) => Number(a.area === null) - Number(b.area === null))
    .map(({ area, calls, imports }) => {
      const note = [calls > 0 ? plural(calls, 'call') : null, imports > 0 ? plural(imports, 'import') : null].filter((part) => part !== null).join(', ');
      return area === null
        ? { key: 'none', path: 'No area', name: 'Files in no area', note, keepsNote: true, title: `Files in no area: ${note}`, href: null }
        : { key: `area:${area}`, path: 'Areas', name: area, note, keepsNote: true, title: `${textOf(area)}: ${note}`, href: pathHref(areaPath(area)) };
    });
}

/** The entries that match `filter` by topic, then those whose name holds it as typed, such as a part of a file name. */
function narrowed<T>(filter: string, entries: readonly T[], topicOf: (entry: T) => { name: string; about: string[]; code: string[] }): T[] {
  const ranked = rankByTopic(filter, entries, topicOf);
  const typed = filter.trim().toLowerCase();
  if (typed === '') return ranked;
  const found = new Set(ranked);
  return [...ranked, ...entries.filter((entry) => !found.has(entry) && topicOf(entry).name.toLowerCase().includes(typed))];
}

export function AreaLevel({ data, at = currentAddress() }: { data: AreaData; at?: GraphAddress }) {
  const { name, purpose } = data;
  return (
    <LevelGraph
      label={`Areas around ${name}`}
      hint="The areas that use it are on the left, and those it uses on the right. The panel lists what it holds: open a concept or a file to go deeper."
      usedBy={{ nodes: areaNodes(data.usedBy, (area) => `${area} uses ${name}`), more: 0, none: 'No other area uses it.' }}
      uses={{ nodes: areaNodes(data.uses, (area) => `${name} uses ${area}`), more: 0, none: 'It uses no other area.' }}
      focus={
        <>
          <FocusTitle kind="Area" name={name} />
          <div className="line-clamp-4 text-xs">{purpose}</div>
          <div data-stats className={`flex flex-wrap gap-x-3 text-[11px] tabular-nums ${MUTED}`}>
            <span>{plural(data.files.length, 'file')}</span>
            <span>{plural(data.concepts.length, 'concept')}</span>
          </div>
        </>
      }
      panelLabel="Area details"
      panel={<AreaPanel data={data} filter={at.filter} />}
    />
  );
}

function AreaPanel({ data, filter }: { data: AreaData; filter: string }) {
  const { name, purpose, parent, status, statusReason, concepts, areas, files } = data;
  const path = areaPath(name);
  const shown = useMemo(
    () => ({
      concepts: narrowed(filter, concepts, (concept) => ({ name: concept.name, about: [concept.body], code: [] })),
      areas: narrowed(filter, areas, (area) => ({ name: area.name, about: [area.purpose], code: [] })),
      files: narrowed(filter, files, (file) => ({ name: file.path, about: [], code: [] })),
    }),
    [filter, concepts, areas, files],
  );
  const counts = [
    `${shown.concepts.length} of ${plural(concepts.length, 'concept')}`,
    areas.length > 0 ? `${shown.areas.length} of ${plural(areas.length, 'smaller area')}` : null,
    `${shown.files.length} of ${plural(files.length, 'file')}`,
  ].filter((part) => part !== null);
  return (
    <>
      <h2 className="m-0 mb-1 text-sm font-semibold wrap-anywhere">{name}</h2>
      <Badge value={`graph_${status}`} />
      {statusReason !== null && <p data-status-reason className="mt-1.5 text-xs">{statusReason}</p>}
      {parent !== null && <p className="mt-2 text-xs">Part of <a className={LINK} href={pathHref(areaPath(parent))}>{parent}</a></p>}
      <p className="mt-2 text-xs">{purpose}</p>
      <p className="mt-2 text-xs"><SearchInArea name={name} /></p>
      <StatTiles
        stats={[
          ['Concepts', concepts.length],
          ['Files', files.length],
        ]}
      />
      <input
        type="search"
        className={FIELD}
        aria-label={`Filter what ${name} holds`}
        placeholder="Filter by name or text"
        value={filter}
        onChange={(e) => replaceHash(hrefWith({ [FILTER_PARAM]: e.target.value }))}
      />
      <p role="status" data-filter-count className={`mt-1.5 text-xs ${MUTED}`}>{filter.trim() === '' ? '' : `Shows ${counts.join(', ')}.`}</p>
      <SearchedWords query={filter} />
      <PanelList label="Concepts" count={shown.concepts.length} none={concepts.length === 0 ? 'No concept has a step here.' : 'No concept matches.'}>
        {shown.concepts.map((concept) => (
          <li key={concept.name} className="flex min-w-0 items-center gap-1.5 py-1">
            <KindIcon kind={concept.kind} />
            <span className={`shrink-0 text-xs ${MUTED}`}>{CONCEPT_KINDS[concept.kind].word}</span>
            <a className={`${LINK} min-w-0 truncate`} href={pathHref({ ...path, concept: concept.name })} title={`${concept.name}: ${splitAskedAs(concept.body).shown}`}>{concept.name}</a>
          </li>
        ))}
      </PanelList>
      {areas.length > 0 && (
        <PanelList label="Smaller areas" count={shown.areas.length} none="No smaller area matches.">
          {shown.areas.map((area) => (
            <li key={area.name} className="py-1">
              <a className={`${LINK} wrap-anywhere`} href={pathHref(areaPath(area.name))} title={area.purpose}>{area.name}</a>
              <span className={`ml-2 text-[11px] tabular-nums ${MUTED}`}>{plural(area.files, 'file')}</span>
            </li>
          ))}
        </PanelList>
      )}
      <PanelList label="Files" count={shown.files.length} none={files.length === 0 ? 'It holds no file.' : 'No file matches.'}>
        {shown.files.map((file) => (
          <li key={file.path} className="py-1">
            <a className={`${LINK} block truncate font-mono text-xs`} href={pathHref(followed(path, { file: file.path }))} title={`${file.path}, ${plural(file.functions, 'function')}`}>{file.path.split('/').slice(-2).join('/')}</a>
          </li>
        ))}
      </PanelList>
    </>
  );
}

function PanelList({ label, count, none, children }: { label: string; count: number; none: string; children: ReactNode }) {
  return (
    <section className="mt-3">
      <h3 className="m-0 text-[13px] font-semibold">{label} <span className={`font-normal tabular-nums ${MUTED}`}>{count}</span></h3>
      {count === 0 ? <p className={`m-0 py-1 text-xs ${MUTED}`}>{none}</p> : <ul aria-label={label} className="m-0 max-h-72 list-none overflow-y-auto overscroll-y-contain p-0">{children}</ul>}
    </section>
  );
}

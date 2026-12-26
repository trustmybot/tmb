// The side panel of the area level: what is told of the area or of the box opened last in it. An area's
// concepts, smaller areas and files are narrowed by one filter; its files are listed only by it.
import { type ReactNode, useMemo } from 'react';
import { rankByTopic, splitAskedAs } from '../../../../topic-search.ts';
import { Badge, FIELD, hrefWith, replaceHash } from '../../shared/index.ts';
import { FILTER_PARAM } from './address.ts';
import { MUTED } from './graphStyle.ts';
import type { InsideColumn } from './inside.ts';
import { CONCEPT_KINDS, SearchedWords, SearchInArea } from './knowledge.tsx';
import { StatTiles } from './LevelGraph.tsx';
import { AT_MAP, followed, type GraphPath, LINK, pathHref, plural } from './navigation.tsx';
import { KindIcon } from './PassingConcepts.tsx';
import type { AreaData } from './types.ts';

/** The panel of the last of the columns that is there, `path` being the area's with the boxes open in it. */
export function InsidePanel({ columns, path, filter }: { columns: readonly InsideColumn[]; path: GraphPath; filter: string }) {
  const last = columns.at(-1)!;
  const shown = columns.filter((column) => column.state === 'shown').at(-1)!;
  if (last.state === 'loading') return <p role="status" className={`m-0 text-xs ${MUTED}`}>{`Loading ${last.name}…`}</p>;
  const at = { ...path, open: shown.open };
  return shown.holder.kind === 'area' ? <AreaPanel data={shown.holder.data} path={at} filter={filter} /> : <FolderPanel holder={shown.holder} path={at} />;
}

function ConceptItems({ concepts, path }: { concepts: AreaData['concepts']; path: GraphPath }) {
  return concepts.map((concept) => (
    <li key={concept.name} className="flex min-w-0 items-center gap-1.5 py-1">
      <KindIcon kind={concept.kind} />
      <span className={`shrink-0 text-xs ${MUTED}`}>{CONCEPT_KINDS[concept.kind].word}</span>
      <a className={`${LINK} min-w-0 truncate`} href={pathHref({ ...path, concept: concept.name })} title={`${concept.name}: ${splitAskedAs(concept.body).shown}`}>{concept.name}</a>
    </li>
  ));
}

function FolderPanel({ holder: { path: folder, of, files }, path }: { holder: Extract<Extract<InsideColumn, { state: 'shown' }>['holder'], { kind: 'folder' }>; path: GraphPath }) {
  const held = new Set(files);
  const concepts = of.concepts.filter((concept) => concept.files.some((file) => held.has(file)));
  return (
    <>
      <h2 className="m-0 mb-1 text-sm font-semibold wrap-anywhere">{folder}</h2>
      <p className={`m-0 text-xs ${MUTED}`}>{`A folder in the area ${of.name}`}</p>
      <StatTiles
        stats={[
          ['Files', files.length],
          ['Functions', files.reduce((sum, file) => sum + of.files[file]!.functions, 0)],
        ]}
      />
      <PanelList label="Concepts" count={concepts.length} none="No concept has a step here.">
        <ConceptItems concepts={concepts} path={path} />
      </PanelList>
    </>
  );
}

/** The entries that match `filter` by topic, then those whose name holds it as typed, such as a part of a file name. */
function narrowed<T>(filter: string, entries: readonly T[], topicOf: (entry: T) => { name: string; about: string[]; code: string[] }): T[] {
  const ranked = rankByTopic(filter, entries, topicOf);
  const typed = filter.trim().toLowerCase();
  if (typed === '') return ranked;
  const found = new Set(ranked);
  return [...ranked, ...entries.filter((entry) => !found.has(entry) && topicOf(entry).name.toLowerCase().includes(typed))];
}

function AreaPanel({ data, path, filter }: { data: AreaData; path: GraphPath; filter: string }) {
  const { name, purpose, parent, status, statusReason, concepts, areas, files } = data;
  const isFiltered = filter.trim() !== '';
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
      {parent !== null && <p className="mt-2 text-xs">Part of <a className={LINK} href={pathHref({ ...AT_MAP, area: parent })}>{parent}</a></p>}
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
      <p role="status" data-filter-count className={`mt-1.5 text-xs ${MUTED}`}>{isFiltered ? `Shows ${counts.join(', ')}.` : ''}</p>
      <SearchedWords query={filter} />
      <PanelList label="Concepts" count={shown.concepts.length} none={concepts.length === 0 ? 'No concept has a step here.' : 'No concept matches.'}>
        <ConceptItems concepts={shown.concepts} path={path} />
      </PanelList>
      {areas.length > 0 && (
        <PanelList label="Smaller areas" count={shown.areas.length} none="No smaller area matches.">
          {shown.areas.map((area) => (
            <li key={area.name} className="py-1">
              <a className={`${LINK} wrap-anywhere`} href={pathHref({ ...path, open: [...path.open, { area: area.name }] })} title={area.purpose}>{area.name}</a>
              <span className={`ml-2 text-[11px] tabular-nums ${MUTED}`}>{plural(area.files, 'file')}</span>
            </li>
          ))}
        </PanelList>
      )}
      {isFiltered ? (
        <PanelList label="Files" count={shown.files.length} none="No file matches.">
          {shown.files.map((file) => (
            <li key={file.path} className="py-1">
              <a className={`${LINK} block truncate font-mono text-xs`} href={pathHref(followed(path, { file: file.path }))} title={`${file.path}, ${plural(file.functions, 'function')}`}>{file.path.split('/').slice(-2).join('/')}</a>
            </li>
          ))}
        </PanelList>
      ) : (
        <p className={`mt-3 text-xs ${MUTED}`}>{files.length === 0 ? 'It holds no file.' : 'To reach a file, open the boxes in the graph or type a part of its name in the filter.'}</p>
      )}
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

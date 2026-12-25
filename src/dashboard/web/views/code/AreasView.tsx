// The Code page's Areas part: the named parts of the code as a nested list, each with its purpose, its
// share of the files and whether its patterns still match, opening to what it holds. The page only
// reads: writing an area is the planner's tool call.
import { StackIcon } from '@primer/octicons-react';
import type { ReactNode } from 'react';
import { areaTopic, rankByTopic } from '../../../../topic-search.ts';
import { useApi } from '../../api/index.ts';
import { Badge, FoldCard, TITLE_LINE } from '../../shared/index.ts';
import { Blankslate, ProgressBar } from '../../ui/index.ts';
import { GraphLoading } from './GraphBuild.tsx';
import { AnchoredCode, areaHref, codeHref, CONCEPT_KINDS, conceptHref, entryId, NothingFound, SearchedWords, SearchInArea, useOpenEntries, usePartSearch } from './knowledge.tsx';
import { GraphFooter, graphQuery, LINK, plural } from './navigation.tsx';
import type { Area, AreasData } from './types.ts';

export type AreaNode = { area: Area; children: AreaNode[] };

/** The areas nested under their parents, in the order given, keeping those that `keeps` and every area around one; a parent not in the list leaves its area at the top. */
export function areaTree(areas: readonly Area[], keeps: (area: Area) => boolean): AreaNode[] {
  const names = new Set(areas.map((area) => area.name));
  const under = (parent: string | null): AreaNode[] =>
    areas
      .filter((area) => (area.parent !== null && names.has(area.parent) ? area.parent : null) === parent)
      .map((area) => ({ area, children: under(area.name) }))
      .filter((node) => node.children.length > 0 || keeps(node.area));
  return under(null);
}

/** A part of a whole in percent, where a part above none never reads as 0%. */
export function percentOf(part: number, whole: number): string {
  if (part === 0 || whole === 0) return '0%';
  const percent = Math.round((part / whole) * 100);
  return percent === 0 ? '<1%' : `${percent}%`;
}

export function AreasView({ repo }: { repo: string | null }) {
  const q = useApi<AreasData>(`graph/areas?${graphQuery({}, repo)}`);
  return <GraphLoading q={q}>{(data) => <Areas data={data} />}</GraphLoading>;
}

export function Areas({ data }: { data: AreasData }) {
  const search = usePartSearch();
  const foldOf = useOpenEntries('area');
  const found = new Set(rankByTopic(search, data.areas, areaTopic));
  const tree = areaTree(data.areas, (area) => found.has(area));
  return (
    <>
      <SearchedWords query={search} />
      {data.areas.every((area) => area.builtin) ? (
        <Blankslate
          icon={StackIcon}
          heading="No areas yet"
          description="An area is a named part of the code, such as login or billing, with its purpose and the files it holds. The planner writes the areas, and they show here once it has."
        />
      ) : null}
      {data.unplaced > 0 ? <p className="text-sm text-fg-muted">{`${plural(data.unplaced, 'file')} ${data.unplaced === 1 ? 'is' : 'are'} in no area.`}</p> : null}
      {tree.length > 0 ? <AreaList label="Areas" nodes={tree} data={data} foldOf={foldOf} /> : search !== '' ? <NothingFound noun="areas" search={search} /> : null}
      <GraphFooter data={data} />
    </>
  );
}

type ListProps = { data: AreasData; foldOf: ReturnType<typeof useOpenEntries> };

const AreaList = ({ label, nodes, nested = false, ...list }: { label: string; nodes: AreaNode[]; nested?: boolean } & ListProps) => (
  <ul aria-label={label} className={`space-y-2 ${nested ? 'mt-2 ml-4 border-l-2 border-(--tmb-line) pl-4' : ''}`}>
    {nodes.map(({ area, children }) => (
      <li key={area.name} id={entryId('area', area.name)} data-area={area.name} className="scroll-mt-4">
        <FoldCard label={`What ${area.name} holds`} fold={list.foldOf(area.name)} header={<AreaHeader area={area} total={list.data.files} />}>
          <AreaContents area={area} areas={list.data.areas} />
        </FoldCard>
        {children.length > 0 ? <AreaList label={`Areas in ${area.name}`} nodes={children} nested {...list} /> : null}
      </li>
    ))}
  </ul>
);

function AreaHeader({ area, total }: { area: Area; total: number }) {
  const share = `${plural(area.files, 'file')}, ${percentOf(area.files, total)}`;
  return (
    <div data-area-header className="min-w-0 flex-1 space-y-1">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <h3 className={`${TITLE_LINE} text-sm text-fg`}>
          <StackIcon size={16} className="shrink-0 text-fg-muted" aria-hidden="true" />
          <span className="min-w-0 font-semibold wrap-anywhere">{area.name}</span>
          <Badge value={`graph_${area.status}`} />
        </h3>
        <span className="flex shrink-0 items-center gap-3 text-xs text-fg-muted tabular-nums">
          <ProgressBar value={area.files} max={total} label={`${area.name}: ${area.files} of ${plural(total, 'file')}`} fill="tmb-tone-neutral bg-(--tone)" className="h-2! w-24" />
          <span className="min-w-28">{share}</span>
        </span>
      </div>
      <p className="text-sm text-fg-muted">{area.purpose}</p>
      {area.statusReason !== null ? <p data-status-reason className="text-sm text-fg">{area.statusReason}</p> : null}
    </div>
  );
}

const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="min-w-0 space-y-1">
    <h4 className="text-xs font-semibold text-fg-muted">{title}</h4>
    {children}
  </section>
);

const LIST = 'space-y-1 text-sm';

function AreaContents({ area, areas }: { area: Area; areas: readonly Area[] }) {
  const children = areas.filter((other) => other.parent === area.name);
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <p className="text-sm sm:col-span-2"><SearchInArea name={area.name} /></p>
      <Part title="Includes">
        {area.include.length === 0 ? <p className="text-sm text-fg-muted">{area.builtin ? 'Every file the built-in test rule matches.' : 'No pattern.'}</p> : null}
        <ul className={`${LIST} font-mono`}>
          {area.include.map(({ pattern, place }) => (
            <li key={pattern} data-pattern className="wrap-anywhere">
              {place === null ? pattern : <a className={LINK} href={codeHref(place)}>{pattern}</a>}
            </li>
          ))}
        </ul>
      </Part>
      {area.exclude.length > 0 ? (
        <Part title="Excludes">
          <ul className={`${LIST} font-mono`}>
            {area.exclude.map((pattern) => <li key={pattern} className="wrap-anywhere">{pattern}</li>)}
          </ul>
        </Part>
      ) : null}
      {area.placements.length > 0 ? (
        <Part title="Functions and classes">
          <ul className={LIST}>
            {area.placements.map((anchor) => <li key={`${anchor.path}#${anchor.qualifiedName}`}><AnchoredCode anchor={anchor} /></li>)}
          </ul>
        </Part>
      ) : null}
      {children.length > 0 ? (
        <Part title="Areas in it">
          <ul className={LIST}>
            {children.map(({ name }) => <li key={name}><a className={LINK} href={areaHref(name)}>{name}</a></li>)}
          </ul>
        </Part>
      ) : null}
      <Part title="Concepts with a step in it">
        {area.concepts.length === 0 ? <p className="text-sm text-fg-muted">None.</p> : null}
        <ul className={LIST}>
          {area.concepts.map(({ name, kind }) => {
            const { icon: KindIcon, word } = CONCEPT_KINDS[kind];
            return (
              <li key={name} className="flex min-w-0 items-baseline gap-2">
                <span className="inline-flex shrink-0 items-center gap-1 text-xs text-fg-muted">
                  <KindIcon size={12} aria-hidden="true" />
                  {word}
                </span>
                <a className={`${LINK} min-w-0`} href={conceptHref(name)}>{name}</a>
              </li>
            );
          })}
        </ul>
      </Part>
    </div>
  );
}

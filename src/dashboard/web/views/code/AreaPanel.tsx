// The side panel of the area level: what is told of the box opened last in the area, or of the area itself.
// What a box holds is listed in the graph alone.
import { ArrowSwitchIcon } from '@primer/octicons-react';
import type { AreaResult } from '../../api/index.ts';
import { splitAskedAs } from '../../../../topic-search.ts';
import { Badge } from '../../shared/index.ts';
import { ConceptPanel } from './ConceptLevel.tsx';
import { MUTED } from './graphStyle.ts';
import type { InsideColumn } from './inside.ts';
import { SearchInArea } from './knowledge.tsx';
import { StatTiles } from './LevelGraph.tsx';
import { AT_MAP, type GraphPath, LINK, pathHref } from './navigation.tsx';

/** The panel of the last of the columns that is there, `path` being the area's with the boxes open in it. */
export function InsidePanel({ columns, path }: { columns: readonly InsideColumn[]; path: GraphPath }) {
  const last = columns.at(-1)!;
  if (last.state === 'loading') return <p role="status" className={`m-0 text-xs ${MUTED}`}>{`Loading ${last.name}…`}</p>;
  if (last.state === 'concept') {
    return (
      <ConceptPanel data={last.data}>
        <p data-concept-text className="mt-2 whitespace-pre-line text-xs">{splitAskedAs(last.data.body).shown}</p>
        <p className="mt-2 text-xs"><ConnectionsLink concept={last.name} path={path} /></p>
      </ConceptPanel>
    );
  }
  return <AreaPanel data={columns.filter((column) => column.state === 'area').at(-1)!.data} />;
}

/** Opens the concept's own graph: the code that uses its steps, and what they use. */
export function ConnectionsLink({ concept, path }: { concept: string; path: GraphPath }) {
  return (
    <a data-connections className={`${LINK} inline-flex items-center gap-1`} href={pathHref({ ...path, concept })} title={`What uses the code of ${concept}, and what it uses`}>
      <ArrowSwitchIcon size={12} className="shrink-0" aria-hidden="true" />
      Show connections
    </a>
  );
}

function AreaPanel({ data: { name, purpose, parent, status, statusReason, concepts, areas, files } }: { data: AreaResult }) {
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
          ...(areas.length > 0 ? [['Smaller areas', areas.length] as const] : []),
        ]}
      />
    </>
  );
}

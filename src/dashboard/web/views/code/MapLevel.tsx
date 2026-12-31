// The first level of the Code Graph: the top areas as cards from left to right, with the links between
// them. A card opens its area.
import { StackIcon } from '@primer/octicons-react';
import { type RefObject, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AreaMapResult, AreaNode } from '../../api/index.ts';
import { Blankslate, Button } from '../../ui/index.ts';
import { DASH } from './DepGraph.tsx';
import { ArrowMarkers, EdgeLegend, edgeWidth } from './edges.tsx';
import { TOP } from './folders.ts';
import { ACCENT_BORDER, EDGE, EDGE_DIMMED, EDGE_HI, edgeOpacity, GRAPH_CARD, MUTED, NODE_CARD } from './graphStyle.ts';
import { ConceptCount } from './knowledge.tsx';
import { GraphAndPanel, GraphHeader, StatTiles } from './LevelGraph.tsx';
import { CARD_H, layoutMap, linkPath, linkWeight } from './mapLayout.ts';
import { AT_MAP, LINK, pathHref, placeHref, plural } from './navigation.tsx';

type MapLink = AreaMapResult['links'][number];

const LEGEND = [
  { dash: DASH.calls, label: 'Calls and imports' },
  { dash: DASH.imports, label: 'Imports only' },
];

const LIST = new Intl.ListFormat('en-GB');
const areaPathHref = (area: string) => pathHref({ ...AT_MAP, area });

const keyOf = ({ from, to }: MapLink) => `${from}>${to}`;

/** What the map leaves out. */
function Quiet({ data: { testFiles, unplaced } }: { data: AreaMapResult }) {
  return (
    <p data-map-note className={`m-0 flex flex-wrap items-center gap-x-2 gap-y-1 px-4 pt-2.5 text-xs sm:px-6 ${MUTED}`}>
      <span>{`${plural(testFiles, 'test file')} ${testFiles === 1 ? 'is' : 'are'} left out.`}</span>
      {unplaced > 0 && <span>{`${plural(unplaced, 'file')} ${unplaced === 1 ? 'is' : 'are'} in no area.`}</span>}
    </p>
  );
}

export function MapLevel({ data }: { data: AreaMapResult }) {
  return (
    <section aria-label="Areas and their links" className={GRAPH_CARD}>
      <GraphHeader graph="area" aside={data.links.length > 0 && <EdgeLegend entries={LEGEND} />} />
      {data.areas.length === 0 ? (
        <Blankslate
          icon={StackIcon}
          heading="No areas yet"
          description="An area is a named part of the code, such as login or billing, with its purpose and the files it holds. The planner writes the areas, and they show here once it has."
          action={<Button href={placeHref({ dir: TOP })}>Browse the files</Button>}
        />
      ) : (
        <>
          <Quiet data={data} />
          <GraphAndPanel panelLabel="Areas" centre="both" panel={<MapPanel data={data} />}>
            <MapStage data={data} />
          </GraphAndPanel>
        </>
      )}
    </section>
  );
}

/** The width the map has in the box it scrolls in, its own margins left out; endless until it is measured. */
function useRoom(stage: RefObject<HTMLElement | null>): number {
  const [room, setRoom] = useState(Infinity);
  useLayoutEffect(() => {
    const map = stage.current;
    const box = map?.closest('[data-graph-scroller]');
    if (!map || !box) return;
    const read = () => {
      const { marginLeft, marginRight } = getComputedStyle(map);
      if (box.clientWidth > 0) setRoom(box.clientWidth - (parseFloat(marginLeft) || 0) - (parseFloat(marginRight) || 0));
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const resize = new ResizeObserver(read);
    resize.observe(box);
    return () => resize.disconnect();
  }, [stage]);
  return room;
}

function MapStage({ data: { areas, links } }: { data: AreaMapResult }) {
  const stage = useRef<HTMLDivElement>(null);
  const room = useRoom(stage);
  const layout = useMemo(() => layoutMap(areas.map(({ name }) => name), links, room), [areas, links, room]);
  const [hovered, setHovered] = useState<string | null>(null);
  const arrow = useId().replace(/\W/g, '');
  const isOn = ({ from, to }: MapLink) => hovered !== null && (from === hovered || to === hovered);
  const near = new Set(links.filter(isOn).flatMap(({ from, to }) => [from, to]));
  const sharing = (link: MapLink) => Math.max(links.filter(({ from }) => from === link.from).length, links.filter(({ to }) => to === link.to).length);
  return (
    <div ref={stage} data-area-map className="relative m-3" style={{ width: layout.width, height: layout.height }}>
      <svg aria-hidden="true" className="pointer-events-none absolute left-0 top-0" style={{ width: layout.width, height: layout.height }}>
        <ArrowMarkers id={arrow} />
        {links.map((link) => {
          const from = layout.at.get(link.from);
          const to = layout.at.get(link.to);
          if (from === undefined || to === undefined) return null;
          const on = isOn(link);
          return (
            <path
              key={keyOf(link)}
              data-from={link.from}
              data-to={link.to}
              d={linkPath(from, to, layout)}
              fill="none"
              strokeDasharray={(link.calls === 0 ? DASH.imports : DASH.calls) || undefined}
              markerEnd={`url(#${arrow}${on ? '-hi' : ''})`}
              style={{ strokeWidth: edgeWidth(linkWeight(link)), opacity: on ? 1 : edgeOpacity(sharing(link)) * (hovered === null ? 1 : EDGE_DIMMED) }}
              className={`transition-[stroke,opacity] duration-150 ${on ? EDGE_HI : EDGE}`}
            />
          );
        })}
      </svg>
      {areas.map((area) => {
        const at = layout.at.get(area.name)!;
        return (
          <AreaCard
            key={area.name}
            area={area}
            style={{ left: at.x, top: at.y, width: layout.cardWidth, height: CARD_H }}
            state={hovered === null || hovered === area.name ? '' : near.has(area.name) ? ACCENT_BORDER : 'opacity-30!'}
            onHover={setHovered}
          />
        );
      })}
    </div>
  );
}

function AreaCard({ area: { name, purpose, files, concepts }, style, state, onHover }: { area: AreaNode; style: { left: number; top: number; width: number; height: number }; state: string; onHover: (name: string | null) => void }) {
  return (
    <a
      href={areaPathHref(name)}
      data-area-card={name}
      title={`${name}: ${purpose}`}
      style={style}
      className={`absolute ${NODE_CARD} ${state}`}
      onMouseEnter={() => onHover(name)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(name)}
      onBlur={() => onHover(null)}
    >
      <span className="truncate text-[13px] font-semibold text-fg">{name}</span>
      <span className={`line-clamp-2 text-xs ${MUTED}`}>{purpose}</span>
      <span className={`mt-auto flex gap-3 text-[11px] tabular-nums ${MUTED}`}>
        <span>{plural(files, 'file')}</span>
        <ConceptCount count={concepts} />
      </span>
    </a>
  );
}

/** The same map in words: each area with those it uses, the most used first. */
function MapPanel({ data: { areas, links } }: { data: AreaMapResult }) {
  return (
    <>
      <h2 className="m-0 text-sm font-semibold">Top areas</h2>
      <StatTiles
        stats={[
          ['Areas', areas.length],
          ['Links between them', links.length],
        ]}
      />
      <ul aria-label="Top areas" className="m-0 list-none space-y-2 p-0">
        {areas.map(({ name }) => {
          const used = links.filter(({ from }) => from === name).sort((a, b) => linkWeight(b) - linkWeight(a));
          return (
            <li key={name}>
              <a className={`${LINK} wrap-anywhere`} href={areaPathHref(name)}>{name}</a>
              <div className={`text-xs wrap-anywhere ${MUTED}`}>{used.length === 0 ? 'Uses no other area' : `Uses ${LIST.format(used.map(({ to }) => to))}`}</div>
            </li>
          );
        })}
      </ul>
    </>
  );
}

// The concept level of the Code Graph: the concept's text and its steps in the middle, each step opening its
// function, with what uses them on the left and what they use on the right, grouped by file.
import type { ReactNode } from 'react';
import type { ConceptResult } from '../../api/index.ts';
import { splitAskedAs } from '../../../../topic-search.ts';
import { Badge } from '../../shared/index.ts';
import { CHEAD, MUTED } from './graphStyle.ts';
import { CONCEPT_KINDS } from './knowledge.tsx';
import { FocusTitle, LevelGraph, refNodes, StatTiles } from './LevelGraph.tsx';
import { AT_MAP, currentAddress, type GraphAddress, type GraphPath, LINK, pathHref, pathOf } from './navigation.tsx';
import { AreaLabels } from './PassingConcepts.tsx';
import { stepBoxKinds, StepBoxes } from './StepBoxes.tsx';

export const conceptPath = (data: ConceptResult, at: GraphAddress) => pathOf(at, null, data.areas[0] ?? null);

export function ConceptLevel({ data, at = currentAddress() }: { data: ConceptResult; at?: GraphAddress }) {
  const path = conceptPath(data, at);
  const { icon: Icon, word } = CONCEPT_KINDS[data.kind];
  return (
    <LevelGraph
      graph="area"
      label={`Steps of ${data.name} and the code around them`}
      usedBy={{ nodes: refNodes(data.usedBy, 'caller', path), more: data.more.usedBy, none: 'Nothing outside it is proven to use it.' }}
      uses={{ nodes: refNodes(data.uses, 'callee', path), more: data.more.uses, none: 'It is proven to use nothing outside it.' }}
      focus={
        <>
          <FocusTitle kind={<><Icon size={10} aria-hidden="true" />{word}</>} name={data.name} />
          <div data-concept-text className="whitespace-pre-line text-xs">{splitAskedAs(data.body).shown}</div>
        </>
      }
      below={<Steps data={data} path={path} />}
      drawn={[CONCEPT_KINDS[data.kind], ...stepBoxKinds(data.steps)]}
      panelLabel="Concept details"
      panel={<ConceptPanel data={data} />}
    />
  );
}

function Steps({ data, path }: { data: ConceptResult; path: GraphPath }) {
  const label = CONCEPT_KINDS[data.kind].steps;
  return (
    <div data-steps>
      <h3 className={`m-0 text-[11px] font-normal ${MUTED}`} style={{ height: CHEAD }}>
        <b className="font-semibold text-fg">{label}</b> <span className="tabular-nums">{data.steps.length}</span>
      </h3>
      <StepBoxes label={label} data={data} path={path} />
    </div>
  );
}

/** What is told of a concept beside the graph; `children` stand under its state. */
export function ConceptPanel({ data, children }: { data: ConceptResult; children?: ReactNode }) {
  const { others, designPage } = data;
  const count = others.uses + others.usedBy;
  const sides = [others.uses > 0 ? `${others.uses.toLocaleString('en-US')} it uses` : null, others.usedBy > 0 ? `${others.usedBy.toLocaleString('en-US')} that ${others.usedBy === 1 ? 'uses' : 'use'} it` : null].filter((part) => part !== null);
  return (
    <>
      <h2 className="m-0 mb-1 text-sm font-semibold wrap-anywhere">{data.name}</h2>
      <Badge value={data.status === 'verified' ? 'graph_ok' : `graph_${data.status}`} />
      {data.statusReason !== null && <p data-status-reason className="mt-1.5 text-xs">{data.statusReason}</p>}
      {children}
      <AreaLabels areas={data.areas} />
      {designPage !== null && <DesignPage page={designPage} />}
      <StatTiles
        stats={[
          [data.kind === 'flow' ? 'Steps' : 'Places', data.steps.length],
          ['Used by', data.usedBy.length + data.more.usedBy],
          ['Uses', data.uses.length + data.more.uses],
          ['Test callers', data.testCallers],
        ]}
      />
      {count > 0 && <p data-others className={`text-xs ${MUTED}`}>{`Functions, methods and types are shown. Left out: ${count.toLocaleString('en-US')} other ${count === 1 ? 'entry' : 'entries'}, such as CSS selectors and variables (${sides.join(', ')}).`}</p>}
    </>
  );
}

function DesignPage({ page: { path, heading, present } }: { page: NonNullable<ConceptResult['designPage']> }) {
  const name = heading === null ? path : `${path}#${heading}`;
  return (
    <p data-design-page className="mt-2 text-xs">
      Design page: <span className="font-mono wrap-anywhere">{present ? <a className={LINK} href={pathHref({ ...AT_MAP, here: { file: path } })}>{name}</a> : name}</span>
    </p>
  );
}

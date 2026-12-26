// The concept level of the Code Graph: the concept's text and its steps in the middle, each step opening its
// function, with what uses them on the left and what they use on the right, grouped by file.
import type { ReactNode } from 'react';
import { splitAskedAs } from '../../../../topic-search.ts';
import { Badge } from '../../shared/index.ts';
import { CHEAD, CPAD, FAINT, GAP, GROUP_BOX, GROUP_LABEL, MUTED, NH, NODE_BOX, NODE_BOX_STILL } from './graphStyle.ts';
import { CONCEPT_KINDS } from './knowledge.tsx';
import { FocusTitle, LevelGraph, refNodes, StatTiles } from './LevelGraph.tsx';
import { AT_MAP, baseName, currentAddress, followed, type GraphAddress, type GraphPath, LINK, pathHref, pathOf, type Step } from './navigation.tsx';
import { AreaLabels, KindIcon } from './PassingConcepts.tsx';
import type { ConceptData, ConceptStep } from './types.ts';

export const conceptPath = (data: ConceptData, at: GraphAddress) => pathOf(at, null, data.areas[0] ?? null);

export function ConceptLevel({ data, at = currentAddress() }: { data: ConceptData; at?: GraphAddress }) {
  const path = conceptPath(data, at);
  const { icon: Icon, word } = CONCEPT_KINDS[data.kind];
  return (
    <LevelGraph
      label={`Steps of ${data.name} and the code around them`}
      hint="Its steps are in the middle, what uses them on the left, and what they use on the right. Click one to open it."
      usedBy={{ nodes: refNodes(data.usedBy, 'caller', path), more: data.more.usedBy, none: 'Nothing outside it is proven to use it.' }}
      uses={{ nodes: refNodes(data.uses, 'callee', path), more: data.more.uses, none: 'It is proven to use nothing outside it.' }}
      focus={
        <>
          <FocusTitle kind={<><Icon size={10} aria-hidden="true" />{word}</>} name={data.name} />
          <div data-concept-text className="whitespace-pre-line text-xs">{splitAskedAs(data.body).shown}</div>
        </>
      }
      below={<Steps data={data} path={path} />}
      panelLabel="Concept details"
      panel={<ConceptPanel data={data} />}
    />
  );
}

function Steps({ data: { kind, steps }, path }: { data: ConceptData; path: GraphPath }) {
  const label = CONCEPT_KINDS[kind].steps;
  return (
    <div className={`relative ${GROUP_BOX}`} style={{ padding: `${CHEAD}px ${CPAD}px ${CPAD}px` }}>
      <span className={GROUP_LABEL}>
        {label} <b className={`font-normal ${FAINT}`}>{steps.length}</b>
      </span>
      <ol aria-label={label} className="m-0 flex list-none flex-col p-0" style={{ gap: GAP }}>
        {steps.map((step, i) => (
          <li key={`${step.path}#${step.qualifiedName}`} data-step>
            <StepRow step={step} path={path} marker={kind === 'flow' ? <span className={`w-4 shrink-0 text-right text-[11px] tabular-nums ${MUTED}`}>{i + 1}</span> : <KindIcon kind={kind} />} />
          </li>
        ))}
      </ol>
    </div>
  );
}

function StepRow({ step: { path: file, qualifiedName, present }, path, marker }: { step: ConceptStep; path: GraphPath; marker: ReactNode }) {
  const isFile = qualifiedName === '';
  const target: Step = isFile ? { file } : { file, fn: qualifiedName };
  const title = isFile ? file : `${qualifiedName} · ${file}`;
  const inside = (
    <>
      {marker}
      <span className="min-w-0 flex-1 truncate font-mono text-xs">{isFile ? baseName(file) : qualifiedName}</span>
      {present ? !isFile && <span className={`max-w-[40%] truncate text-[11px] ${FAINT}`}>{baseName(file)}</span> : <Badge value="code_gone" />}
    </>
  );
  return present ? (
    <a href={pathHref(followed(path, target))} title={title} className={NODE_BOX} style={{ height: NH }}>{inside}</a>
  ) : (
    <div title={title} className={NODE_BOX_STILL} style={{ height: NH }}>{inside}</div>
  );
}

/** What is told of a concept beside the graph; `children` stand under its state. */
export function ConceptPanel({ data, children }: { data: ConceptData; children?: ReactNode }) {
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

function DesignPage({ page: { path, heading, present } }: { page: NonNullable<ConceptData['designPage']> }) {
  const name = heading === null ? path : `${path}#${heading}`;
  return (
    <p data-design-page className="mt-2 text-xs">
      Design page: <span className="font-mono wrap-anywhere">{present ? <a className={LINK} href={pathHref({ ...AT_MAP, here: { file: path } })}>{name}</a> : name}</span>
    </p>
  );
}

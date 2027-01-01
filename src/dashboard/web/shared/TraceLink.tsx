import { CrossReferenceIcon } from '@primer/octicons-react';
import type { TraceKind } from '../api/index.ts';
import { pageHref } from './route.ts';

export const traceHref = (kind: TraceKind, id: string): string => pageHref(`trace/${kind}/${encodeURIComponent(id)}`);

const START_WORDS: Readonly<Record<TraceKind, string>> = { issue: 'issue', task: 'task', pull_request: 'pull request', decision: 'decision', note: 'note' };

/** The way from a record to its trace. */
export const TraceLink = ({ kind, id }: { kind: TraceKind; id: string }) => (
  <a href={traceHref(kind, id)} title={`Trace this ${START_WORDS[kind]}: its goal, decisions, work and what still waits`} className="inline-flex items-center gap-1 tmb-link" onClick={(e) => e.stopPropagation()}>
    <CrossReferenceIcon size={16} aria-hidden="true" />
    Trace
  </a>
);

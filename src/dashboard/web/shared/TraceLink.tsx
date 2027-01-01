import type { MouseEvent } from 'react';
import { CrossReferenceIcon } from '@primer/octicons-react';
import type { TraceKind } from '../api/index.ts';
import { Button } from '../ui/index.ts';
import { pageHref } from './route.ts';

export const traceHref = (kind: TraceKind, id: string): string => pageHref(`trace/${kind}/${encodeURIComponent(id)}`);

const START_WORDS: Readonly<Record<TraceKind, string>> = { issue: 'issue', task: 'task', pull_request: 'pull request', decision: 'decision', note: 'note' };

/** The way from a record to its trace: a button to the eye, and a link that opens in a new tab too. */
export const TraceLink = ({ kind, id }: { kind: TraceKind; id: string }) => (
  <Button href={traceHref(kind, id)} size="small" leadingVisual={CrossReferenceIcon} title={`Trace this ${START_WORDS[kind]}: its goal, decisions, work and what still waits`} className="no-underline" onClick={(e: MouseEvent) => e.stopPropagation()}>
    Trace
  </Button>
);

import type { ReactNode } from 'react';
import type { ModelTokens, Row } from '../api/index.ts';
import type { Column } from './DataTable.tsx';
import { RelativeTime } from '../ui/index.ts';
import { AppName } from './AppLogo.tsx';
import { AuthorCell, authorOf, runAuthor } from './Author.tsx';
import { Badge } from './Badge.tsx';
import { exactCount } from './counts.ts';
import { MUTED_DASH } from './mutedDash.tsx';
import { PlannerFact, PlannerTerm } from './Planner.tsx';
import { pageHref } from './route.ts';
import { MissingRequests, runTokenTotal, runUsage, TokenFigure } from './usage.tsx';

export const SHA_LENGTH = 7;

export const badge = (key: string) => (r: Row) => <Badge value={r[key]} />;
export const time = (key: string) => (r: Row) => <span className="text-fg-muted"><RelativeTime value={r[key]} /></span>;

export const ENTITY_LINK =
  'tmb-plain-link rounded-sm text-inherit hover:text-accent focus-visible:text-accent focus-visible:outline-(length:--focus-outline-width) focus-visible:outline-(--focus-outline-color) focus-visible:outline-offset-1';

export type EntityKind = 'task' | 'issue' | 'pull_request';

export function hrefFor(kind: EntityKind, id: unknown): string {
  const value = String(id);
  switch (kind) {
    case 'task': return pageHref(`tasks/${encodeURIComponent(value)}`);
    case 'issue': return pageHref(`issues/${encodeURIComponent(value)}`);
    case 'pull_request': return pageHref(`pulls/${encodeURIComponent(value)}`);
  }
}

/** A row's author. */
export const authorCell = (r: Row) => <AuthorCell author={authorOf(r)} />;

export function Sha({ sha }: { sha: unknown }) {
  const full = sha === null || sha === undefined ? '' : String(sha);
  if (!full) return <span className="text-fg-muted">—</span>;
  return (
    <span title={full}>
      <code className="font-mono">{full.slice(0, SHA_LENGTH)}</code>
    </span>
  );
}

export const shaCell = (key: string) => (r: Row) => <span className="text-xs"><Sha sha={r[key]} /></span>;

/** A run or a check has a start and, once it is over, an end; with no end it is still running. */
export const endedBadge = (resultKey: string, done: string) => (r: Row) =>
  <Badge value={r['ended_at'] ? (r[resultKey] ?? done) : 'running'} />;

const count = (n: number) => n.toLocaleString();

const cacheText = (t: ModelTokens) => `cache read ${count(t.cacheRead)}, cache write ${count(t.cacheWrite)}`;

/** How long something took, from milliseconds: seconds under a minute, minutes under an hour, else hours. */
export function durationText(ms: number): string {
  const digits = { maximumFractionDigits: 1 };
  if (ms < 60_000) return `${(ms / 1000).toLocaleString(undefined, digits)} s`;
  if (ms < 3_600_000) return `${(ms / 60_000).toLocaleString(undefined, digits)} min`;
  return `${(ms / 3_600_000).toLocaleString(undefined, digits)} h`;
}

/** A run's total over every kind of token, with each kind in the title, or "not measured". */
export const RunTokens = ({ run }: { run: Row }) => (
  <>
    <TokenFigure total={runTokenTotal(run)} note={runUsage(run)?.kinds.map(({ kind, tokens }) => `${kind} ${exactCount(tokens)}`).join(', ')} />
    <MissingRequests run={run} />
  </>
);

export const runTokensCell = (r: Row) => <RunTokens run={r} />;

const perModelIn = (r: Row, key: string) => (Array.isArray(r[key]) ? (r[key] as ModelTokens[]) : []);

/** The input + output total of tokens per model, null when none was measured. */
export const modelTokenTotal = (key: string) => (r: Row): number | null => {
  const perModel = perModelIn(r, key);
  return perModel.length === 0 ? null : perModel.reduce((sum, t) => sum + t.input + t.output, 0);
};

/** Tokens per model as one input + output total, with each model's split in the title, or "not measured". */
export const modelTokensCell = (key: string) => (r: Row) => {
  const perModel = perModelIn(r, key);
  const total = modelTokenTotal(key)(r);
  if (total === null) return <TokenFigure total={null} />;
  const split = perModel.map((t) => `${t.model}: input ${count(t.input)}, output ${count(t.output)}, ${cacheText(t)}`).join('\n');
  return <span title={split}>{count(total)}</span>;
};

const textCell = (key: string) => (r: Row) => (r[key] === null || r[key] === undefined || r[key] === '' ? MUTED_DASH : String(r[key]));

const nameOf = (model: unknown): string | null => (typeof model === 'string' && model !== '' ? model : null);

type RunModels = { model: string | null; requested_model: string | null; ran_another_model: boolean };

/** The model a run ran on, else the one requested until its host reports one; both, as "claude-sonnet-5-6, opus requested", when the record's read says they clearly differ; null when neither is known. */
export function runModelText({ model, requested_model, ran_another_model }: Row | RunModels): string | null {
  const ran = nameOf(model);
  const wanted = nameOf(requested_model);
  return ran_another_model === true ? `${ran}, ${wanted} requested` : (ran ?? wanted);
}

const MODEL_NOT_RECORDED = 'The model was not recorded for this run';

/** The empty Model cell of an agent run, which had a model the record does not hold. */
export const NO_MODEL_CELL = (
  <span className="text-fg-muted" title={MODEL_NOT_RECORDED}>
    <span aria-hidden="true">—</span>
    <span className="sr-only">{MODEL_NOT_RECORDED}</span>
  </span>
);

export const runModelCell = (r: Row) => runModelText(r) ?? NO_MODEL_CELL;

export const runDurationCell = (r: Row) => {
  const started = Date.parse(String(r['started_at'] ?? ''));
  const ended = Date.parse(String(r['ended_at'] ?? ''));
  return Number.isNaN(started) || Number.isNaN(ended) ? MUTED_DASH : durationText(ended - started);
};

/** The app a run ran on. */
const hostCell = (r: Row) => {
  const host = runAuthor(r).agent!.host;
  return host ? <AppName host={host} /> : MUTED_DASH;
};

/** A fact's name, which may explain itself, and its value. */
type RunFact = Pick<Column, 'key' | 'cell'> & { header: ReactNode };

/** An agent run's facts, as a task's timeline lists them. */
export const RUN_COLUMNS: RunFact[] = [
  { key: 'role', header: 'Role', cell: (r) => <AuthorCell author={runAuthor(r)} /> },
  { key: 'outcome', header: 'Status', cell: endedBadge('outcome', 'ended') },
  { key: 'planner', header: <PlannerTerm isAtRightEdge={false} />, cell: (r) => <PlannerFact row={r} /> },
  { key: 'host', header: 'Host', cell: hostCell },
  { key: 'started_at', header: 'Started', cell: time('started_at') },
  { key: 'ended_at', header: 'Ended', cell: time('ended_at') },
  { key: 'model', header: 'Model', cell: runModelCell },
  { key: 'runner', header: 'Runner', cell: textCell('runner') },
  { key: 'tokens', header: 'Tokens', cell: runTokensCell },
  { key: 'duration', header: 'Duration', cell: runDurationCell },
  { key: 'tool_calls', header: 'Tool calls', cell: (r) => (typeof r['tool_calls'] === 'number' ? count(r['tool_calls']) : MUTED_DASH) },
  { key: 'stop_cause', header: 'Stop cause', cell: textCell('stop_cause') },
];

import type { Actor, Row } from '../api/index.ts';
import type { Column } from './DataTable.tsx';
import { RelativeTime } from '../ui/index.ts';
import { Avatar } from './Avatar.tsx';
import { Badge } from './Badge.tsx';
import { pageHref } from './route.ts';

export const SHA_LENGTH = 7;

export const badge = (key: string) => (r: Row) => <Badge value={r[key]} />;
export const time = (key: string) => (r: Row) => <span className="text-fg-muted"><RelativeTime value={r[key]} /></span>;

export const ENTITY_LINK =
  'rounded-sm text-inherit hover:text-accent hover:underline focus-visible:text-accent focus-visible:underline focus-visible:outline-(length:--focus-outline-width) focus-visible:outline-(--focus-outline-color) focus-visible:outline-offset-1';

export type EntityKind = 'task' | 'issue' | 'feature';

export function hrefFor(kind: EntityKind, id: unknown): string {
  const value = String(id);
  switch (kind) {
    case 'task': return pageHref(`tasks/${encodeURIComponent(value)}`);
    case 'issue': return pageHref(`issues/${encodeURIComponent(value)}`);
    case 'feature': return pageHref('tasks', { feature: value });
  }
}

/** Who made a record, as the pages name it: the Human, or the agent's role on its host. */
export function actorText(actor: unknown): string {
  const a = actor as Actor | null | undefined;
  if (!a) return '—';
  if (a.kind === 'tmb') return `tmb's ${a.source}`;
  return a.kind === 'human' ? 'Human' : `${a.role} on ${a.host}`;
}

export const authorCell = (r: Row) => {
  const name = String(r['author'] ?? '');
  return name ? (
    <span className="inline-flex items-center gap-1.5" title={actorText(r['created_by'])}>
      <Avatar author={name} size="small" />
      {name}
    </span>
  ) : (
    <span className="text-fg-muted">—</span>
  );
};

export const entityLink = (kind: EntityKind, idKey: string, labelKey: string = idKey) => (r: Row) =>
  r[idKey] === null || r[idKey] === undefined || r[idKey] === '' ? (
    <span className="text-fg-muted">—</span>
  ) : (
    <a href={hrefFor(kind, r[idKey])} className={ENTITY_LINK} onClick={(e) => e.stopPropagation()}>
      {String(r[labelKey] ?? '')}
    </a>
  );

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

const MUTED_DASH = <span className="text-fg-muted">—</span>;
const count = (n: number) => n.toLocaleString();

/** A run's tokens as the record's reads give them; never money (trustmybot/tmb#133). */
type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number };
/** One model's tokens in a session or a day. */
type ModelTokens = Tokens & { model: string };

const isTokens = (value: unknown): value is Tokens => typeof value === 'object' && value !== null && typeof (value as Tokens).input === 'number';
const cacheText = (t: Tokens) => `cache read ${count(t.cacheRead)}, cache write ${count(t.cacheWrite)}`;

/** How long something took, from milliseconds: seconds under a minute, minutes under an hour, else hours. */
export function durationText(ms: number): string {
  const digits = { maximumFractionDigits: 1 };
  if (ms < 60_000) return `${(ms / 1000).toLocaleString(undefined, digits)} s`;
  if (ms < 3_600_000) return `${(ms / 60_000).toLocaleString(undefined, digits)} min`;
  return `${(ms / 3_600_000).toLocaleString(undefined, digits)} h`;
}

/** A run's input and output tokens, with its cache counts in the title; a dash when it was not measured. */
export const runTokensCell = (r: Row) => {
  const t = r['tokens'];
  if (!isTokens(t)) return MUTED_DASH;
  return <span title={`input ${count(t.input)}, output ${count(t.output)}, ${cacheText(t)}`}>{count(t.input + t.output)}</span>;
};

/** Tokens per model as one input + output total, with each model's split in the title; a dash when none was measured. */
export const modelTokensCell = (key: string) => (r: Row) => {
  const perModel = Array.isArray(r[key]) ? (r[key] as ModelTokens[]) : [];
  if (perModel.length === 0) return MUTED_DASH;
  const total = perModel.reduce((sum, t) => sum + t.input + t.output, 0);
  const split = perModel.map((t) => `${t.model}: input ${count(t.input)}, output ${count(t.output)}, ${cacheText(t)}`).join('\n');
  return <span title={split}>{count(total)}</span>;
};

const textCell = (key: string) => (r: Row) => (r[key] === null || r[key] === undefined || r[key] === '' ? MUTED_DASH : String(r[key]));

/** The model a run ran on, with the requested one when it differs: "claude-sonnet-5-5 (asked: sonnet)"; "asked: sonnet" until its host reports one; null when neither is known. */
export function runModelText(model: unknown, requested: unknown): string | null {
  const ran = typeof model === 'string' && model !== '' ? model : null;
  const asked = typeof requested === 'string' && requested !== '' && requested !== ran ? `asked: ${requested}` : null;
  return ran !== null && asked !== null ? `${ran} (${asked})` : (ran ?? asked);
}

export const runModelCell = (r: Row) => runModelText(r['model'], r['requested_model']) ?? MUTED_DASH;

export const runDurationCell = (r: Row) => {
  const started = Date.parse(String(r['started_at'] ?? ''));
  const ended = Date.parse(String(r['ended_at'] ?? ''));
  return Number.isNaN(started) || Number.isNaN(ended) ? MUTED_DASH : durationText(ended - started);
};

export const TASK_TITLE_COLUMN: Column = { key: 'task_title', header: 'Task', cell: entityLink('task', 'task_id', 'task_title'), truncate: true };

export const RUN_COLUMNS: Column[] = [
  { key: 'role', header: 'Role', cell: (r) => <span className="inline-flex items-center gap-1.5"><Avatar author={String(r['role'])} size="small" />{String(r['role'])}</span> },
  { key: 'outcome', header: 'Outcome', cell: endedBadge('outcome', 'ended') },
  TASK_TITLE_COLUMN,
  { key: 'feature_name', header: 'Feature', cell: entityLink('feature', 'feature_id', 'feature_name'), truncate: true, hideBelow: 'sm' },
  { key: 'host', header: 'Host', cell: (r) => actorText(r['created_by']), hideBelow: 'md' },
  { key: 'started_at', header: 'Started', cell: time('started_at') },
  { key: 'ended_at', header: 'Ended', cell: time('ended_at'), hideBelow: 'sm' },
  { key: 'model', header: 'Model', cell: runModelCell, truncate: true, hideBelow: 'sm' },
  { key: 'runner', header: 'Runner', cell: textCell('runner'), truncate: true, hideBelow: 'md' },
  { key: 'tokens', header: 'Tokens', cell: runTokensCell },
  { key: 'duration', header: 'Duration', cell: runDurationCell, hideBelow: 'sm' },
  { key: 'tool_calls', header: 'Tool calls', cell: (r) => (typeof r['tool_calls'] === 'number' ? count(r['tool_calls']) : MUTED_DASH), hideBelow: 'md' },
  { key: 'stop_cause', header: 'Stop cause', cell: textCell('stop_cause'), hideBelow: 'md' },
];

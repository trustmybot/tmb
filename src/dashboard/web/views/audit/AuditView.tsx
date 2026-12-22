import { LogIcon, PersonIcon, ServerIcon } from '@primer/octicons-react';
import type { Actor, Row } from '../../api/index.ts';
import {
  actorText,
  applyFilters,
  DataTable,
  type Column,
  authorCell,
  FilterBar,
  FilteredEmpty,
  type FilterField,
  matchesSearch,
  type TableSort,
  time,
  Loading,
  Subhead,
  unpinned,
  useListPins,
  type PinShape,
  type TablePins,
  useListQuery,
  useRepoRead,
} from '../../shared/index.ts';
import { Label } from '../../ui/index.ts';
import { ValueFields } from './fields.tsx';

/** An entry's detail: a setting change's new value as labelled fields, then how it was set or the entry's own text. */
function detailCell(row: Row) {
  const detail = typeof row['detail'] === 'string' && row['detail'] !== '' ? row['detail'] : null;
  if (!('value' in row) || row['value'] === null) return detail ?? '—';
  return (
    <div className="space-y-1">
      <ValueFields value={row['value']} />
      {detail !== null && <div className="text-fg-muted">{detail}</div>}
    </div>
  );
}

const ENTRY_KIND_NAME: Record<string, string> = {
  setting: 'Setting change',
  waiver: 'Waiver',
  review_mark: 'Review mark',
  freeze: 'Freeze',
  feedback: 'Feedback report',
  import: 'Import',
};

/** The kind of entry an audit row is, from its `what`: a setting change's is "setting:<key>". */
export const entryKind = (r: Row) => String(r['what'] ?? '').split(':')[0]!;

const actorOf = (r: Row) => (r['created_by'] ?? null) as Actor | null;

export const AUDIT_FILTERS: readonly FilterField[] = [
  { key: 'kind', label: 'Kind', icon: LogIcon, values: (r) => (entryKind(r) ? [entryKind(r)] : []), name: (v) => ENTRY_KIND_NAME[v] ?? v },
  {
    key: 'role',
    label: 'Actor',
    icon: PersonIcon,
    values: (r) => {
      const actor = actorOf(r);
      return actor === null ? [] : [actor.kind === 'agent' ? actor.role : actor.kind];
    },
    name: (v) => (v === 'human' ? 'Human' : v),
    noneLabel: 'No actor',
  },
  {
    key: 'host',
    label: 'Host',
    icon: ServerIcon,
    values: (r) => {
      const actor = actorOf(r);
      return actor?.kind === 'agent' ? [actor.host] : [];
    },
    noneLabel: 'No host',
  },
];

export const AUDIT_DEFAULT_SORT: TableSort = { key: 'created_at', desc: true };

const detailText = (r: Row) => [typeof r['value'] === 'string' ? r['value'] : r['value'] ? JSON.stringify(r['value']) : '', r['detail'] ?? ''].join(' ').trim() || undefined;

export const AUDIT_COLUMNS: Column[] = [
  { key: 'created_at', header: 'At', cell: time('created_at') },
  { key: 'author', header: 'By', cell: authorCell, hideBelow: 'sm' },
  { key: 'what', header: 'What', cell: (r) => <span className="block max-w-64 truncate" title={String(r['what'] ?? '')}><Label variant="secondary">{String(r['what'] ?? '—')}</Label></span> },
  { key: 'detail', header: 'Detail', main: true, sortValue: detailText, cell: detailCell },
];

const matches = (r: Row, needle: string) => matchesSearch(needle, [r['what'], r['detail'], r['author'], actorText(r['created_by']), detailText(r)]);

const AUDIT_PINS: PinShape = {
  refOf: (r) => ({ kind: 'audit', id: String(r['id']) }),
  nameOf: (r) => `${String(r['what'] ?? 'entry')} at ${String(r['created_at'] ?? 'no time')}`,
};

export function AuditList({ rows, pins }: { rows: Row[]; pins?: TablePins }) {
  const query = useListQuery(AUDIT_FILTERS, AUDIT_DEFAULT_SORT);
  const searched = rows.filter((r) => matches(r, query.needle));
  const shown = applyFilters(searched, AUDIT_FILTERS, query.choice);
  const counted = unpinned(shown, pins).length;
  return (
    <div className="space-y-4">
      <FilterBar list={query} rows={searched} searchLabel="Search the audit feed" searchPlaceholder="Search by what, detail or who" />
      <p className="sr-only" aria-live="polite">
        {counted} {counted === 1 ? 'entry' : 'entries'}
      </p>
      <DataTable rows={shown} columns={AUDIT_COLUMNS} filter={false} sort={query.sort} onSort={query.setSort} pins={pins} empty={<FilteredEmpty list={query} noun="entries" />} />
    </div>
  );
}

export function AuditView() {
  const q = useRepoRead<Row[]>('audit?limit=300');
  const pins = useListPins('audit', AUDIT_PINS);
  return (
    <section>
      <Subhead>Audit Feed</Subhead>
      <Loading q={q}>{(rows) => <AuditList rows={rows} pins={pins} />}</Loading>
    </section>
  );
}

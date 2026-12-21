import type { Row } from '../../api/index.ts';
import { DataTable, type Column, authorCell, time, Loading, Subhead, useRepoRead } from '../../shared/index.ts';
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

export const AUDIT_COLUMNS: Column[] = [
  { key: 'created_at', header: 'At', cell: time('created_at') },
  { key: 'author', header: 'By', cell: authorCell, hideBelow: 'sm' },
  { key: 'what', header: 'What', cell: (r) => <Label variant="secondary">{String(r['what'] ?? '—')}</Label> },
  { key: 'detail', header: 'Detail', cell: detailCell },
];

export function AuditView() {
  const q = useRepoRead<Row[]>('audit?limit=300');
  return (
    <section>
      <Subhead>Audit Feed</Subhead>
      <Loading q={q}>{(rows) => <DataTable rows={rows} columns={AUDIT_COLUMNS} />}</Loading>
    </section>
  );
}

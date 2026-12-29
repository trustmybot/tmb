import type { Row } from '../../api/index.ts';
import { capitalized, checksStatus, MUTED_DASH, statusLook, toneClass } from '../../shared/index.ts';
import { remoteName } from '../issues/index.ts';

export const NOT_READ = 'Not read yet';

export const pullRequestName = (row: Row) => remoteName(String(row['url']));
/** Its title, else its repo and number while the record holds none. */
export const pullRequestTitle = (row: Row) => (row['title'] ? String(row['title']) : pullRequestName(row));

/** A status's icon alone, for beside its word. */
export function StatusIcon({ value }: { value: string }) {
  const { icon: Icon, tone } = statusLook(value);
  return <Icon size={16} aria-hidden="true" className={`${toneClass(tone)} text-(--tone-text)`} />;
}

/** A status as its icon and its word. */
export const StatusWord = ({ value }: { value: string }) => (
  <span className="inline-flex items-center gap-1.5">
    <StatusIcon value={value} />
    {capitalized(statusLook(value).word)}
  </span>
);

/**
 * How a pull request's checks stand as a whole, with how many failed ones the record holds: beside Failed as a
 * count, and beside any other status in words, as they failed on it too, such as on an earlier commit.
 */
export function ChecksCell({ row }: { row: Row }) {
  const status = checksStatus(row['checks']);
  const failed = Number(row['failed_checks'] ?? 0);
  if (status === null && failed === 0) return MUTED_DASH;
  return (
    <span className={`inline-flex items-center gap-x-1.5 ${status === 'failed' ? 'whitespace-nowrap' : 'flex-wrap'}`}>
      {status !== null && <StatusWord value={status} />}
      {failed > 0 && <span className="text-fg-muted tabular-nums">{status === 'failed' ? `(${failed})` : `${failed} failed ${failed === 1 ? 'check' : 'checks'} recorded`}</span>}
    </span>
  );
}

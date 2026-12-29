import { HistoryIcon } from '@primer/octicons-react';
import type { Row } from '../../api/index.ts';
import { capitalized, checksStatus, MUTED_DASH, StatusCircle, statusLook } from '../../shared/index.ts';
import { remoteName } from '../issues/index.ts';

export const NOT_READ = 'Not read yet';

export const pullRequestName = (row: Row) => remoteName(String(row['url']));
/** Its title, else its repo and number while the record holds none. */
export const pullRequestTitle = (row: Row) => (row['title'] ? String(row['title']) : pullRequestName(row));

/** A status as its icon and its word. */
export const StatusWord = ({ value }: { value: string }) => (
  <span className="inline-flex items-center gap-1.5">
    <StatusCircle status={value} />
    {capitalized(statusLook(value).word)}
  </span>
);

const failedEarlier = (count: number) => `${count} ${count === 1 ? 'check' : 'checks'} failed on it before now, such as on an earlier commit or in the merge queue`;

/**
 * How a pull request's checks stand now, and how many failed ones the record holds, on any of its commits and in the
 * merge queue: beside Failed as a count, which the present failures may be part of, and else as earlier failures.
 */
export function ChecksCell({ row }: { row: Row }) {
  const status = checksStatus(row['checks']);
  const failed = Number(row['failed_checks'] ?? 0);
  if (status === null && failed === 0) return MUTED_DASH;
  if (status === 'failed') {
    return (
      <span title="How its checks on GitHub stand now, and how many failed ones the record holds" className="inline-flex items-center gap-x-1.5 whitespace-nowrap">
        <StatusWord value={status} />
        {failed > 0 && <span className="text-fg-muted tabular-nums">{`(${failed})`}</span>}
      </span>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3">
      {status !== null && (
        <span title="How its checks on GitHub stand now" className="inline-flex">
          <StatusWord value={status} />
        </span>
      )}
      {failed > 0 && (
        <span data-failed-earlier="" title={failedEarlier(failed)} className="inline-flex items-center gap-1 whitespace-nowrap text-fg-muted tabular-nums">
          <HistoryIcon size={14} aria-hidden="true" className="shrink-0" />
          {`${failed} failed earlier`}
        </span>
      )}
    </span>
  );
}

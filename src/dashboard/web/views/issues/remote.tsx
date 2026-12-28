import { AlertIcon, ClockIcon, DeviceDesktopIcon, SyncIcon } from '@primer/octicons-react';
import type { Row } from '../../api/index.ts';
import { RemoteLink } from '../../shared/index.ts';
import { Named } from './NamedIcon.tsx';

/** When it was opened: the remote's own time for a mirrored row, the record's for a local one. */
export const openedAt = (row: Row): unknown => row['remote_created_at'] ?? row['created_at'];

/** `owner/name#12` from a mirrored issue's address, or the address itself when it is not one. */
export function remoteName(url: string): string {
  const found = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)$/.exec(url);
  return found ? `${found[1]}#${found[2]}` : url;
}

export const remoteUrl = (row: Row): string | null => (typeof row['remote_url'] === 'string' && row['remote_url'] !== '' ? row['remote_url'] : null);

/** The number the issue has on its remote, from its address there; undefined for a local one. */
export function remoteNumber(row: Row): number | undefined {
  const digits = /\/(\d+)$/.exec(remoteUrl(row) ?? '')?.[1];
  return digits === undefined ? undefined : Number(digits);
}

const SYNC_LOOK = { local: { name: 'Local', icon: DeviceDesktopIcon }, synced: { name: 'Synced', icon: SyncIcon }, pending: { name: 'Pending', icon: ClockIcon }, conflict: { name: 'Conflict', icon: AlertIcon } } as const;

type SyncStatusName = keyof typeof SYNC_LOOK;

export const SYNC_STATUS_ORDER = Object.keys(SYNC_LOOK) as SyncStatusName[];

/** An issue's sync status: `local` while only the record holds it, `synced` once the record holds its address on the remote, but `conflict` while a change to it waits for the person's answer, and else `pending` while one waits for the remote. */
export function syncStatus(row: Row): SyncStatusName {
  if (row['pending_change'] === 'conflict') return 'conflict';
  if (row['pending_change']) return 'pending';
  return remoteUrl(row) === null ? 'local' : 'synced';
}

export const isSyncStatus = (status: string): status is SyncStatusName => Object.hasOwn(SYNC_LOOK, status);

export const syncStatusName = (status: string): string => (isSyncStatus(status) ? SYNC_LOOK[status].name : status);

/** A sync status's icon alone, for beside its word. */
export function SyncShape({ status }: { status: SyncStatusName }) {
  const StatusIcon = SYNC_LOOK[status].icon;
  return <StatusIcon size={14} aria-hidden="true" />;
}

/** The issue's sync status as a word with its icon. */
export const SyncStatus = ({ row }: { row: Row }) => <SyncStatusLook status={syncStatus(row)} />;

/** A sync status, of an issue or of one change to it, as a word with its icon. */
export function SyncStatusLook({ status }: { status: SyncStatusName }) {
  return (
    <span data-sync-status={status} className="inline-flex items-center gap-1 whitespace-nowrap">
      <SyncShape status={status} />
      {SYNC_LOOK[status].name}
    </span>
  );
}

/** The issue's sync status where space is short: Synced is its icon alone, beside the number, and any other keeps its word. */
export function SyncMark({ row }: { row: Row }) {
  const status = syncStatus(row);
  if (status !== 'synced') return <SyncStatusLook status={status} />;
  return (
    <Named name={SYNC_LOOK[status].name} data-sync-status={status}>
      <SyncShape status={status} />
    </Named>
  );
}

/** The issue's number on its remote, `#12`, linked to it there and naming the repo in its tooltip. Nothing for a local one. */
export function RemoteIssue({ row }: { row: Row }) {
  const url = remoteUrl(row);
  if (url === null) return null;
  const number = remoteNumber(row);
  return (
    <RemoteLink href={url} title={remoteName(url)}>
      {number === undefined ? remoteName(url) : `#${number}`}
    </RemoteLink>
  );
}

function OnRemote({ url }: { url: string }) {
  return (
    <a href={url} target="_blank" rel="noreferrer noopener" className="tmb-link">
      {remoteName(url)}
    </a>
  );
}

/** Says where a field that is not changed here is changed instead, with the issue's link there. */
export function ChangedOnGitHub({ row }: { row: Row }) {
  return (
    <p data-changed-on-remote data-tour="changed-on-remote" className="mt-2 text-fg-muted">
      <RemoteLink href={remoteUrl(row)}>Change it on GitHub</RemoteLink>
    </p>
  );
}

/** Says plainly that the issue is mirrored from the remote, and links to it there. Nothing for a local one. */
export function MirroredFrom({ row }: { row: Row }) {
  const url = remoteUrl(row);
  if (url === null) return null;
  return (
    <span data-mirrored>
      mirrored from <OnRemote url={url} />
    </span>
  );
}

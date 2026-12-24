import { DeviceDesktopIcon, SyncIcon } from '@primer/octicons-react';
import type { Row } from '../../api/index.ts';
import { RemoteLink } from '../../shared/index.ts';

/** When it was opened: the remote's own time for a mirrored row, the record's for a local one. */
export const openedAt = (row: Row): unknown => row['remote_created_at'] ?? row['created_at'];

/** `owner/name#12` from a mirrored issue's address, or the address itself when it is not one. */
export function remoteName(url: string): string {
  const found = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)$/.exec(url);
  return found ? `${found[1]}#${found[2]}` : url;
}

const remoteUrl = (row: Row): string | null => (typeof row['remote_url'] === 'string' && row['remote_url'] !== '' ? row['remote_url'] : null);

/** The number the issue has on its remote, from its address there; undefined for a local one. */
export function remoteNumber(row: Row): number | undefined {
  const digits = /\/(\d+)$/.exec(remoteUrl(row) ?? '')?.[1];
  return digits === undefined ? undefined : Number(digits);
}

const SYNC_LOOK = { local: { name: 'Local', icon: DeviceDesktopIcon }, synced: { name: 'Synced', icon: SyncIcon } } as const;

type SyncStatusName = keyof typeof SYNC_LOOK;

// The record's ISSUE_SYNC_STATUSES, which the web code may not import (a test keeps the two equal).
export const SYNC_STATUS_ORDER = Object.keys(SYNC_LOOK) as SyncStatusName[];

/** An issue's sync status: `local` while only the record holds it, `synced` once the record holds its address on the remote. */
export const syncStatus = (row: Row): SyncStatusName => (remoteUrl(row) === null ? 'local' : 'synced');

export const syncStatusName = (status: string): string => (status in SYNC_LOOK ? SYNC_LOOK[status as SyncStatusName].name : status);

/** The issue's sync status as a word with its icon. */
export function SyncStatus({ row }: { row: Row }) {
  const status = syncStatus(row);
  const { name, icon: StatusIcon } = SYNC_LOOK[status];
  return (
    <span data-sync-status={status} className="inline-flex items-center gap-1 whitespace-nowrap">
      <StatusIcon size={14} aria-hidden="true" />
      {name}
    </span>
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

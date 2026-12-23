import { LinkExternalIcon } from '@primer/octicons-react';
import { ENTITY_LINK } from './columns.tsx';
import { statusLook } from './status.ts';

const NOT_KNOWN = 'not_known';

/** The status a failed remote check's ending is shown under in the status map; null is one not known yet. */
export const endingStatus = (ending: unknown): string => `check_${typeof ending === 'string' ? ending : NOT_KNOWN}`;

export const endingWord = (ending: unknown): string => statusLook(endingStatus(ending)).word;

/** `#12` from a pull request's address, or the address itself when it names no number. */
export function pullRequestName(url: string): string {
  const number = /\/(\d+)$/.exec(url)?.[1];
  return number === undefined ? url : `#${number}`;
}

/** A page on the remote, marked by an icon as leaving the dashboard; plain text when the remote gives no page. */
export function RemoteLink({ href, title, children }: { href: string | null; title?: string; children: string }) {
  if (href === null) return <span title={title}>{children}</span>;
  return (
    <a href={href} title={title} target="_blank" rel="noreferrer noopener" className={`${ENTITY_LINK} wrap-anywhere`} onClick={(e) => e.stopPropagation()}>
      {children}
      <LinkExternalIcon size={12} className="ml-1 inline text-fg-muted" aria-label="opens on the remote" />
    </a>
  );
}

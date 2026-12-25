// One entry of a list of work: a marker tile, then a disclosure whose summary names the entry and whose body
// holds its details. A timeline joins its entries by a rail.
import type { Icon } from '@primer/octicons-react';
import type { ComponentProps, ReactNode } from 'react';
import type { Actor } from '../api/index.ts';
import { Disclosure } from '../ui/index.ts';
import { runModelText } from './columns.tsx';

/** Every entry's marker size: `tile` and `icon` repeat the medium Avatar's, for the marker that is not a role's. */
export const MARKER = { avatar: 'medium', tile: 'size-10 rounded-control', icon: 20 } as const;

export const MarkerTile = ({ icon: MarkerIcon }: { icon: Icon }) => (
  <span className={`grid shrink-0 place-items-center tmb-control text-fg-muted ${MARKER.tile}`}>
    <MarkerIcon size={MARKER.icon} aria-hidden="true" />
  </span>
);

/** An entry's kind, title and state on one line of a wrapping row: it keeps half the row and takes what is free, so what follows it wraps under it instead of squeezing the title. */
export const TITLE_LINE = 'flex min-w-0 grow basis-1/2 items-center gap-2';

/** The host and the model an agent ran on, each null when the record names none; `hostName` writes the host. */
export function hostAndModel(run: { host?: unknown; model?: unknown; requested_model?: unknown; created_by?: unknown }, hostName: (host: string) => string = String): (string | null)[] {
  const actor = run.created_by as Actor | null | undefined;
  const host = run.host ?? (actor?.kind === 'agent' ? actor.host : null);
  return [host ? hostName(String(host)) : null, runModelText(run.model, run.requested_model)];
}

type RailEntryProps = {
  marker: ReactNode;
  /** Draws the line to the next entry and leaves room for it. */
  rail?: boolean;
  children: ReactNode;
} & Omit<ComponentProps<'li'>, 'children' | 'className'>;

/** An entry's place on the rail: its marker, the line to the next entry, and beside them whatever the entry holds. */
export function RailEntry({ marker, rail = false, children, ...item }: RailEntryProps) {
  return (
    <li className="flex gap-3" {...item}>
      <div className="flex w-10 shrink-0 flex-col items-center">
        {marker}
        {rail ? <span aria-hidden="true" className="w-0.5 flex-1 bg-(--tmb-line)" /> : null}
      </div>
      <div className={`min-w-0 flex-1 ${rail ? 'pb-3' : ''}`}>{children}</div>
    </li>
  );
}

type EntryRowProps = {
  summary: ReactNode;
  /** Keeps the summary on one line; what does not fit is cut by the parts that truncate. */
  oneLine?: boolean;
} & RailEntryProps;

export function EntryRow({ summary, oneLine = false, children, ...entry }: EntryRowProps) {
  return (
    <RailEntry {...entry}>
      <Disclosure summary={summary} oneLine={oneLine}>
        {children}
      </Disclosure>
    </RailEntry>
  );
}

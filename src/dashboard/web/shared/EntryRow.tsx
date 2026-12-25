// One entry of a list of work: a marker tile, then a disclosure whose summary names the entry and whose body
// holds its details. The Task page's Timeline joins its entries by a rail; a list of tasks draws none.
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

/** The host and the model an agent ran on, each null when the record names none; `hostName` writes the host. */
export function hostAndModel(run: { host?: unknown; model?: unknown; requested_model?: unknown; created_by?: unknown }, hostName: (host: string) => string = String): (string | null)[] {
  const actor = run.created_by as Actor | null | undefined;
  const host = run.host ?? (actor?.kind === 'agent' ? actor.host : null);
  return [host ? hostName(String(host)) : null, runModelText(run.model, run.requested_model)];
}

type EntryRowProps = {
  marker: ReactNode;
  summary: ReactNode;
  /** Draws the line to the next entry and leaves room for it. */
  rail?: boolean;
  /** Keeps the summary on one line; what does not fit is cut by the parts that truncate. */
  oneLine?: boolean;
  children: ReactNode;
} & Omit<ComponentProps<'li'>, 'children' | 'className'>;

export function EntryRow({ marker, summary, rail = false, oneLine = false, children, ...item }: EntryRowProps) {
  return (
    <li className="flex gap-3" {...item}>
      <div className="flex w-10 shrink-0 flex-col items-center">
        {marker}
        {rail ? <span aria-hidden="true" className="w-0.5 flex-1 bg-(--tmb-line)" /> : null}
      </div>
      <div className={`min-w-0 flex-1 ${rail ? 'pb-3' : ''}`}>
        <Disclosure summary={summary} oneLine={oneLine}>
          {children}
        </Disclosure>
      </div>
    </li>
  );
}

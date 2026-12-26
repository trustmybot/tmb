// One entry of a list of work: a marker tile, then a disclosure whose summary names the entry and whose body
// holds its details. A timeline joins its entries by a rail.
import type { Icon } from '@primer/octicons-react';
import { type ComponentProps, type ReactNode, useId } from 'react';
import type { Actor } from '../api/index.ts';
import { Disclosure } from '../ui/index.ts';
import { runModelText } from './columns.tsx';
import { OwnFolds, useFold, useScrollWhenLinked } from './folds.tsx';

/** Every entry's marker size: `tile` and `icon` repeat the medium Avatar's, for the marker that is not a role's. */
export const MARKER = { avatar: 'medium', tile: 'size-10 rounded-control', icon: 20 } as const;

export const MarkerTile = ({ icon: MarkerIcon }: { icon: Icon }) => (
  <span className={`grid shrink-0 place-items-center tmb-control text-fg-muted ${MARKER.tile}`}>
    <MarkerIcon size={MARKER.icon} aria-hidden="true" />
  </span>
);

export const ENTRY_INSET = 'px-4 py-2';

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
    <li className="flex scroll-mt-4 gap-3" {...item}>
      <div className="flex w-10 shrink-0 flex-col items-center">
        {marker}
        {rail ? <span aria-hidden="true" className="w-0.5 flex-1 bg-(--tmb-line)" /> : null}
      </div>
      <div className={`min-w-0 flex-1 ${rail ? 'pb-3' : ''}`}>{children}</div>
    </li>
  );
}

type EntryRowProps = {
  /** What the address names to open this entry and scroll to it, when a page links to its entries. */
  entryId?: string;
  summary: ReactNode;
  /** Keeps the summary on one line; what does not fit is cut by the parts that truncate. */
  oneLine?: boolean;
  /** What it opens to, or a function that draws it by whether it is open; an entry of none is its summary alone, with no fold. */
  children?: ReactNode | ((isOpen: boolean) => ReactNode);
} & Omit<RailEntryProps, 'children'>;

export function EntryRow({ entryId, summary, oneLine = false, children = null, ...entry }: EntryRowProps) {
  const ownId = useId();
  const id = entryId ?? ownId;
  const folds = children !== null;
  const fold = useFold(id, { exists: folds });
  const item = useScrollWhenLinked<HTMLLIElement>(id);
  return (
    <RailEntry ref={item} {...entry}>
      {folds ? (
        <Disclosure summary={summary} oneLine={oneLine} fold={fold}>
          <OwnFolds>{typeof children === 'function' ? children(fold.isOpen) : children}</OwnFolds>
        </Disclosure>
      ) : (
        <div className={`tmb-card flex min-w-0 items-center gap-2 text-sm ${ENTRY_INSET}`}>{summary}</div>
      )}
    </RailEntry>
  );
}

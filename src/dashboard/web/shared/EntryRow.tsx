// One entry of a list of work: a marker tile, then a disclosure whose summary names the entry and whose body
// holds its details. A timeline joins its entries by a rail.
import type { Icon } from '@primer/octicons-react';
import { type ComponentProps, type ReactNode, useId } from 'react';
import type { Row } from '../api/index.ts';
import { Disclosure } from '../ui/index.ts';
import { billedWords } from './billing.ts';
import { runModelText } from './columns.tsx';
import { joinedFacts } from './Facts.tsx';
import { OwnFolds, useFold, useScrollWhenLinked } from './folds.tsx';

/** Every entry's marker size: `tile` and `icon` repeat the medium Avatar's, for the marker that is not a role's. */
export const MARKER = { avatar: 'medium', tile: 'size-10 rounded-control', icon: 20 } as const;

export const MarkerTile = ({ icon: MarkerIcon }: { icon: Icon }) => (
  <span className={`grid shrink-0 place-items-center tmb-control text-fg-muted ${MARKER.tile}`}>
    <MarkerIcon size={MARKER.icon} aria-hidden="true" />
  </span>
);

export const ENTRY_INSET = 'px-4 py-2';

/** What an agent ran on, as one fact: its model, then the API that billed it or that it is local; null when the record names neither. */
export const modelAndApi = (run: Row): string | null => joinedFacts([runModelText(run), billedWords(run)]) || null;

/** The effort a run ran at, as a fact; null when the record names none. */
export const effortWords = (effort: unknown): string | null => (typeof effort === 'string' && effort !== '' ? `${effort} effort` : null);

/** Where an agent run's row has its status, then its time: a column at the row's right end, or a line under its words on a narrow page. */
export const RUN_STATUS = 'col-start-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted sm:col-start-auto sm:flex-col sm:items-end';

type RailEntryProps = {
  marker: ReactNode;
  /** Draws the line to the next entry and leaves room for it. */
  rail?: boolean;
  children: ReactNode;
} & Omit<ComponentProps<'li'>, 'children' | 'className'>;

/** An entry's place on the rail: its marker, the line to the next entry, and beside them whatever the entry holds. */
function RailEntry({ marker, rail = false, children, ...item }: RailEntryProps) {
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
  /** Stands under the entry, whether it is folded or open. */
  below?: ReactNode;
} & Omit<RailEntryProps, 'children'>;

export function EntryRow({ entryId, summary, oneLine = false, children = null, below, ...entry }: EntryRowProps) {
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
      {below ? <div className="mt-1.5 space-y-1.5 px-4 empty:hidden">{below}</div> : null}
    </RailEntry>
  );
}

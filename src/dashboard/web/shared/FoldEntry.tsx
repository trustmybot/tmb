// An entry of a timeline that folds: its marker on the rail, a header that names it and unfolds it, and beneath,
// what it holds.
import { ChevronRightIcon } from '@primer/octicons-react';
import { type ComponentProps, type ReactNode, useId, useState } from 'react';
import { ENTRY_INSET, RailEntry, TITLE_LINE } from './EntryRow.tsx';

const ENTRY_FACT = 'text-xs font-normal text-fg-muted';

/** The word for an entry's kind. */
export const EntryKind = ({ children }: { children: string }) => (
  <span data-entry-kind className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-fg-muted">
    {children}
  </span>
);

type Fold = { isOpen: boolean; onToggle: () => void };

type FoldCardProps = {
  /** What the fold button is named by. */
  label: string;
  /** What the header shows beside the fold button. */
  header: ReactNode;
  /** What it unfolds to; a card of none has neither fold control nor body. */
  children?: ReactNode;
  /** Whether it is open, for a page that keeps that itself; without it, the card starts folded and forgets. */
  fold?: Fold;
};

/** A card whose header folds and unfolds what it holds. */
export function FoldCard({ label, header, children = null, fold }: FoldCardProps) {
  const [isOwnOpen, setIsOwnOpen] = useState(false);
  const { isOpen, onToggle } = fold ?? { isOpen: isOwnOpen, onToggle: () => setIsOwnOpen(!isOwnOpen) };
  const bodyId = useId();
  const folds = children !== null;
  return (
    <div className="tmb-card">
      <div
        data-group-header
        className={`flex min-w-0 items-center gap-2 rounded-card text-sm ${ENTRY_INSET} ${folds ? `cursor-pointer hover:bg-(--tmb-surface-hover) ${isOpen ? 'rounded-b-none' : ''}` : ''}`}
        onClick={folds ? onToggle : undefined}
      >
        {folds ? (
          <button type="button" aria-expanded={isOpen} aria-controls={bodyId} aria-label={label} className="grid size-6 shrink-0 place-items-center rounded-control text-fg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)">
            <ChevronRightIcon size={16} aria-hidden="true" className={`transition-transform motion-reduce:transition-none ${isOpen ? 'rotate-90' : ''}`} />
          </button>
        ) : null}
        {header}
      </div>
      {folds ? (
        <div id={bodyId} hidden={!isOpen} className="border-t border-(--tmb-line) px-4 py-3">
          {children}
        </div>
      ) : null}
    </div>
  );
}

type FoldEntryProps = {
  /** The entry's kind, title and state, kept on one line. */
  heading: ReactNode;
  facts: ReactNode;
} & Omit<FoldCardProps, 'header'> &
  Omit<ComponentProps<typeof RailEntry>, 'children'>;

export function FoldEntry({ label, heading, facts, children = null, fold, ...entry }: FoldEntryProps) {
  return (
    <RailEntry {...entry}>
      <FoldCard
        label={label}
        fold={fold}
        header={
          <h4 className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-fg">
            <span data-title-line className={TITLE_LINE}>
              {heading}
            </span>
            <span data-entry-facts className={ENTRY_FACT}>{facts}</span>
          </h4>
        }
      >
        {children}
      </FoldCard>
    </RailEntry>
  );
}

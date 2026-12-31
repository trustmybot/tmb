import type { ReactNode } from 'react';
import { FoldIcon, UnfoldIcon } from '@primer/octicons-react';
import { FoldsProvider, useFolds } from '../../shared/index.ts';
import { Button } from '../../ui/index.ts';

export const Muted = ({ children }: { children: ReactNode }) => <p className="text-sm text-fg-muted">{children}</p>;

export const InlineCode = ({ children }: { children: ReactNode }) => (
  <code className="rounded-chip bg-(--tmb-field) px-[.4em] py-[.2em] font-mono text-xs break-all">{children}</code>
);

export const Meta = ({ children }: { children: ReactNode }) => <span className="text-xs text-fg-muted">{children}</span>;

const EXPAND_LABEL = 'Expand all';
const COLLAPSE_LABEL = 'Collapse all';

type SectionProps = {
  title: string;
  /** What the product tour calls it. */
  tourName?: string;
  /** What its entries come to, beside the title. */
  total?: ReactNode;
  /** What stands left of the button that opens all, such as a filter. */
  filter?: ReactNode;
  children: ReactNode;
};

/** A main container of an issue's, a task's or a pull request's page: always open, headed by its name and total, with one button that opens or closes all its entries. */
export function Section({ title, tourName = title, total, filter, children }: SectionProps) {
  const { folds, count, areAllOpen, setAll } = useFolds();
  const action = areAllOpen ? COLLAPSE_LABEL : EXPAND_LABEL;
  return (
    <section data-container={title} className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-(--borderColor-muted) pb-2">
        <h3 data-tour={`section-${tourName}`} className="text-base font-semibold text-fg">{title}</h3>
        {total ? <span data-total className="min-w-0 text-xs text-fg-muted">{total}</span> : null}
        {filter || count > 1 ? (
          <div className="ml-auto flex items-center gap-2">
            {filter}
            {count > 1 ? (
              <Button size="small" leadingVisual={areAllOpen ? FoldIcon : UnfoldIcon} aria-label={`${action} ${title.toLowerCase()}`} onClick={() => setAll(!areAllOpen)}>
                {action}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      <FoldsProvider folds={folds}>{children}</FoldsProvider>
    </section>
  );
}

import { type ReactNode, useState } from 'react';
import { LoadMoreOnScroll } from '../../shared/index.ts';

/** How many entries a list shows at first, and adds each time its end comes near. */
const ENTRIES_AT_A_TIME = 16;

/** A list in a box of its own, which scrolls once it is long, so what stands below stays near. `rowOf` is told whether a row follows. */
export function LongList<T>({ name, items, rowOf, className }: { name: string; items: readonly T[]; rowOf: (item: T, isFollowed: boolean) => ReactNode; className?: string }) {
  const [shown, setShown] = useState(ENTRIES_AT_A_TIME);
  const rows = items.slice(0, shown);
  return (
    <div data-list-box={name} className="max-h-[32rem] overflow-y-auto rounded-control border border-(--tmb-line) p-3">
      <ol aria-label={name} className={className}>{rows.map((item, i) => rowOf(item, i < rows.length - 1))}</ol>
      {shown < items.length ? <LoadMoreOnScroll key={shown} onMore={() => setShown(shown + ENTRIES_AT_A_TIME)} /> : null}
    </div>
  );
}

/** A named part of a container. */
export const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <div role="group" aria-label={title} data-trace-part={title} className="space-y-2">
    <h4 className="text-sm font-semibold text-fg">{title}</h4>
    {children}
  </div>
);

import type { ReactNode } from 'react';
import { exactCount, useFold } from '../../shared/index.ts';
import { Button } from '../../ui/index.ts';

/** A list shows this many of its entries, the first; the others wait behind "Show all". */
const SHOWN = 10;

/** A list cut to its first entries until all are asked for. `name` tells its fold from the others of its container; `rowOf` is told whether a row follows. */
export function FoldedList<T>({ name, items, rowOf, className }: { name: string; items: readonly T[]; rowOf: (item: T, isFollowed: boolean) => ReactNode; className?: string }) {
  const fold = useFold(name, { exists: items.length > SHOWN });
  const shown = fold.isOpen ? items : items.slice(0, SHOWN);
  return (
    <div className="space-y-2">
      <ol className={className}>{shown.map((item, i) => rowOf(item, i < shown.length - 1))}</ol>
      {shown.length < items.length ? <Button size="small" aria-label={`Show all ${exactCount(items.length)}: ${name}`} onClick={() => fold.onToggle(true)}>{`Show all ${exactCount(items.length)}`}</Button> : null}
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

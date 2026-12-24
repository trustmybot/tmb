import { ArrowBothIcon, ArrowDownIcon, ArrowUpIcon } from '@primer/octicons-react';

export type SortDirection = 'asc' | 'desc';

export const ARIA_SORT = { asc: 'ascending', desc: 'descending' } as const;

const SORT_ICON = 'size-(--tmb-table-sort-icon) shrink-0';

/** Which way a column sorts, as an arrow beside its heading; a heading not sorted by shows both ways while the pointer or the focus is on it. */
export function SortIcon({ dir }: { dir: false | SortDirection }) {
  if (dir === 'asc') return <ArrowUpIcon aria-hidden="true" className={SORT_ICON} />;
  if (dir === 'desc') return <ArrowDownIcon aria-hidden="true" className={SORT_ICON} />;
  return <ArrowBothIcon aria-hidden="true" className={`${SORT_ICON} rotate-90 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100`} />;
}

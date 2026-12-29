import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Column } from './DataTable.tsx';

/** A figure behind its icon, which says on hover what the figure counts; what it leaves out stands under it at the right of a wide list, else after it. */
export const RowFigure = ({ of: { header, title }, icon: FigureIcon, children, ...data }: { of: Column; icon: LucideIcon; children: ReactNode; 'data-tour'?: string }) => (
  <span {...data} data-row-figure={header} className="inline-flex items-start gap-1 @min-[48rem]:min-w-24 @min-[48rem]:justify-end">
    <span title={title} className="inline-flex h-4 shrink-0 items-center text-fg-muted">
      <FigureIcon size={14} role="img" aria-label={header} />
    </span>
    <span className="inline-flex flex-wrap items-baseline gap-x-1.5 @min-[48rem]:flex @min-[48rem]:flex-col @min-[48rem]:flex-nowrap @min-[48rem]:items-end @min-[48rem]:gap-x-0">{children}</span>
  </span>
);

/** The figures of a row whose side is parted: at the right of a wide list, or in a narrow one under the row's facts. */
export const RowFigures = ({ children }: { children: ReactNode }) => (
  <span data-row-figures="" className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-fg-muted @min-[48rem]:flex-nowrap @min-[48rem]:items-start @min-[48rem]:text-inherit">
    {children}
  </span>
);

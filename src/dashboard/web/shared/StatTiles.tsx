import type { Icon } from '@primer/octicons-react';
import { CountUp, HoverHighlight } from '../ui/index.ts';

export type Stat = { label: string; value: number; href: string; icon: Icon; iconClass: string };

/** A page's totals, four tiles on one card, each a link to the rows it counts. */
export function StatTiles({ stats }: { stats: readonly Stat[] }) {
  return (
    <nav aria-label="Totals" data-hover-highlight-host="rows" className="tmb-card grid grid-cols-2 overflow-hidden md:grid-cols-4">
      {stats.map(({ label, value, href, icon: StatIcon, iconClass }, i) => (
        <a
          key={label}
          data-hover-highlight-row=""
          href={href}
          className={`group flex min-w-0 items-center gap-3 border-(--tmb-line) p-4 focus-visible:outline-(length:--focus-outline-width) focus-visible:outline-(--focus-outline-color) focus-visible:-outline-offset-2 ${
            i % 2 === 1 ? 'border-l' : ''
          } ${i >= 2 ? 'border-t md:border-t-0' : ''} ${i === 2 ? 'md:border-l' : ''}`}
        >
          <StatIcon size={24} className={`shrink-0 ${iconClass}`} aria-hidden="true" />
          <span className="min-w-0">
            <span className="block text-2xl font-semibold leading-tight text-fg"><CountUp value={value} /></span>
            <span className="block text-sm text-fg-muted break-words group-hover:text-fg">{label}</span>
          </span>
        </a>
      ))}
      <HoverHighlight />
    </nav>
  );
}

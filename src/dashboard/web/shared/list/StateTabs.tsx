import type { Icon } from '@primer/octicons-react';
import { CountUp } from '../../ui/index.ts';

export interface StateTab {
  key: string;
  label: string;
  icon: Icon;
  count: number;
  href: string;
  selected: boolean;
}

export function StateTabs({ tabs }: { tabs: StateTab[] }) {
  return (
    <nav aria-label="State" className="tmb-control flex w-fit max-w-full flex-wrap items-stretch gap-0.5 p-0.5">
      {tabs.map(({ key, label, icon: TabIcon, count, href, selected }) => (
        <a
          key={key}
          href={href}
          aria-current={selected ? 'page' : undefined}
          className={`flex min-h-7 items-center gap-1.5 rounded-inner border px-2.5 text-sm transition-colors hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal) ${selected ? 'tmb-selected font-semibold text-fg' : 'border-transparent text-fg-muted'}`}
        >
          <TabIcon size={16} aria-hidden="true" />
          <CountUp value={count} /> {label}
        </a>
      ))}
    </nav>
  );
}

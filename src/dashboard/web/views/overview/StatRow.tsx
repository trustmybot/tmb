import { GitBranchIcon, IssueOpenedIcon, PlayIcon, TasklistIcon, type Icon } from '@primer/octicons-react';
import type { Summary } from '../../api/index.ts';
import { pageHref } from '../../shared/index.ts';
import { CountUp } from '../../ui/index.ts';

type Stat = { label: string; value: number; href: string; icon: Icon; iconClass: string };

export const stats = (s: Summary): Stat[] => [
  { label: 'Open Issues', value: s.issues.open, href: pageHref('issues'), icon: IssueOpenedIcon, iconClass: 'text-(--fgColor-open)' },
  { label: 'Tasks in Progress', value: s.tasks_by_state.find((t) => t.state === 'in_progress')?.count ?? 0, href: pageHref('tasks'), icon: TasklistIcon, iconClass: 'text-fg-muted' },
  { label: 'Open Feature Branches', value: s.open_features, href: pageHref('tasks'), icon: GitBranchIcon, iconClass: 'text-(--fgColor-done)' },
  { label: 'Agents Running', value: s.open_runs, href: pageHref('runs'), icon: PlayIcon, iconClass: 'text-(--fgColor-attention)' },
];

export function StatRow({ summary }: { summary: Summary }) {
  return (
    <nav aria-label="Totals" className="grid grid-cols-2 overflow-hidden rounded-md border border-(--borderColor-default) bg-canvas md:grid-cols-4">
      {stats(summary).map(({ label, value, href, icon: StatIcon, iconClass }, i) => (
        <a
          key={label}
          href={href}
          className={`group flex min-w-0 items-center gap-3 border-(--borderColor-muted) p-4 hover:bg-canvas-muted focus-visible:outline-(length:--focus-outline-width) focus-visible:outline-(--focus-outline-color) focus-visible:-outline-offset-2 ${
            i % 2 === 1 ? 'border-l' : ''
          } ${i >= 2 ? 'border-t md:border-t-0' : ''} ${i === 2 ? 'md:border-l' : ''}`}
        >
          <StatIcon size={24} className={`shrink-0 ${iconClass}`} aria-hidden="true" />
          <span className="min-w-0">
            <span className="block text-2xl font-semibold leading-tight text-fg"><CountUp value={value} /></span>
            <span className="block truncate text-sm text-fg-muted group-hover:text-accent">{label}</span>
          </span>
        </a>
      ))}
    </nav>
  );
}

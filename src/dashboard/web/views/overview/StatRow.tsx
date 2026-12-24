import { GitBranchIcon, IssueOpenedIcon, PlayIcon, TasklistIcon } from '@primer/octicons-react';
import type { Summary } from '../../api/index.ts';
import { pageHref, type Stat, StatTiles } from '../../shared/index.ts';

export const stats = (s: Summary): Stat[] => [
  { label: 'Open Issues', value: s.issues.open, href: pageHref('issues'), icon: IssueOpenedIcon, iconClass: 'text-(--fgColor-open)' },
  { label: 'Tasks in Progress', value: s.tasks_by_state.find((t) => t.state === 'in_progress')?.count ?? 0, href: pageHref('tasks', { state: 'in_progress' }), icon: TasklistIcon, iconClass: 'text-fg-muted' },
  { label: 'Open Feature Branches', value: s.open_features, href: pageHref('tasks'), icon: GitBranchIcon, iconClass: 'text-(--fgColor-done)' },
  { label: 'Agents Running', value: s.open_runs, href: pageHref('runs'), icon: PlayIcon, iconClass: 'text-(--fgColor-attention)' },
];

export function StatRow({ summary }: { summary: Summary }) {
  return <StatTiles stats={stats(summary)} />;
}

import { GitBranchIcon, IssueOpenedIcon, PlayIcon, TasklistIcon } from '@primer/octicons-react';
import type { LiveRun, Summary } from '../../api/index.ts';
import { pageHref, type Stat, StatTiles } from '../../shared/index.ts';
import { useMinute } from '../../ui/index.ts';
import { runningCount } from '../live/index.ts';

const stats = (s: Summary, running: number): Stat[] => [
  { label: 'Open Issues', value: s.issues.open, href: pageHref('issues'), icon: IssueOpenedIcon, iconClass: 'text-(--fgColor-open)' },
  { label: 'Tasks in Progress', value: s.tasks_by_state.find((t) => t.state === 'in_progress')?.count ?? 0, href: pageHref('tasks', { state: 'in_progress' }), icon: TasklistIcon, iconClass: 'text-fg-muted' },
  { label: 'Open Feature Branches', value: s.open_features, href: pageHref('tasks'), icon: GitBranchIcon, iconClass: 'text-(--fgColor-done)' },
  { label: 'Agents Running', value: running, href: pageHref('runs'), icon: PlayIcon, iconClass: 'text-(--fgColor-attention)' },
];

/** The Overview's totals; `runs` are the Live page's open runs, counted by its rule. */
export function StatRow({ summary, runs }: { summary: Summary; runs: readonly LiveRun[] }) {
  return <StatTiles stats={stats(summary, runningCount(runs, useMinute()))} />;
}

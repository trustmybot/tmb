import type { ReactNode } from 'react';
import { type Icon, ListUnorderedIcon, MilestoneIcon, TagIcon } from '@primer/octicons-react';
import type { NavTab } from '../ui/index.ts';
import { pageHref } from './route.ts';
import { TrajectoryArea } from './TrajectoryArea.tsx';

type IssuesPage = 'issues' | 'milestones' | 'labels' | 'types';

const UNDER_ISSUES: readonly { key: IssuesPage; label: string; icon: Icon }[] = [
  { key: 'milestones', label: 'Milestones', icon: MilestoneIcon },
  { key: 'labels', label: 'Labels', icon: TagIcon },
  { key: 'types', label: 'Types', icon: ListUnorderedIcon },
];
const UNDER_ISSUES_TABS: readonly NavTab[] = UNDER_ISSUES.map(({ key, label, icon }) => [key, label, icon]);

/** The Issues list or one of its sub-pages, beside the side navigation that links them and the other Trajectory pages. */
export function IssuesArea({ page, children }: { page: IssuesPage; children: ReactNode }) {
  return (
    <TrajectoryArea page="issues" nested={{ tabs: UNDER_ISSUES_TABS, active: page, hrefOf: (key) => pageHref(key) }}>
      {children}
    </TrajectoryArea>
  );
}

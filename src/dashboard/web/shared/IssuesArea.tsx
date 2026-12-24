import type { ReactNode } from 'react';
import { type Icon, IssueOpenedIcon, ListUnorderedIcon, MilestoneIcon, TagIcon } from '@primer/octicons-react';
import { type NavTab, SideNav } from '../ui/index.ts';
import { pageHref } from './route.ts';

type IssuesPage = 'issues' | 'milestones' | 'labels' | 'types';

const DOCK_ITEMS: readonly { key: IssuesPage; label: string; icon: Icon }[] = [
  { key: 'issues', label: 'Issues', icon: IssueOpenedIcon },
  { key: 'milestones', label: 'Milestones', icon: MilestoneIcon },
  { key: 'labels', label: 'Labels', icon: TagIcon },
  { key: 'types', label: 'Types', icon: ListUnorderedIcon },
];
const TABS: readonly NavTab[] = DOCK_ITEMS.map(({ key, label, icon }) => [key, label, icon]);

/** The Issues list or one of its sub-pages, beside the dock that links them all. */
export function IssuesArea({ page, children }: { page: IssuesPage; children: ReactNode }) {
  return (
    <div className="tmb-beside-side-dock min-w-0 space-y-4">
      <SideNav label="Issues pages" tabs={TABS} active={page} hrefOf={(key) => pageHref(key as IssuesPage)} />
      {children}
    </div>
  );
}

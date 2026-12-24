import type { ReactNode } from 'react';
import { HistoryIcon, type Icon, IssueOpenedIcon, ListUnorderedIcon, MilestoneIcon, PinIcon, TagIcon } from '@primer/octicons-react';
import { type NavTab, SideNav } from '../ui/index.ts';
import { ORDER_PARAM, SORT_PARAM } from './filters/index.ts';
import { useListParams } from './list/index.ts';
import { pageHref } from './route.ts';

/** The Issues page's parameter that names a view of it other than the whole list. */
export const ISSUES_VIEW_PARAM = 'view';
export const PINNED_VIEW = 'pinned';
const RECENT_SORT = 'updated_at';

type IssuesPage = 'issues' | 'milestones' | 'labels' | 'types';

const DOCK_ITEMS: readonly { key: string; label: string; icon: Icon; page: IssuesPage; params?: Record<string, string> }[] = [
  { key: 'issues', label: 'Issues', icon: IssueOpenedIcon, page: 'issues' },
  { key: 'pinned', label: 'Pinned', icon: PinIcon, page: 'issues', params: { [ISSUES_VIEW_PARAM]: PINNED_VIEW } },
  { key: 'recent', label: 'Recent activity', icon: HistoryIcon, page: 'issues', params: { [SORT_PARAM]: RECENT_SORT, [ORDER_PARAM]: 'desc' } },
  { key: 'milestones', label: 'Milestones', icon: MilestoneIcon, page: 'milestones' },
  { key: 'labels', label: 'Labels', icon: TagIcon, page: 'labels' },
  { key: 'types', label: 'Types', icon: ListUnorderedIcon, page: 'types' },
];
const TABS: readonly NavTab[] = DOCK_ITEMS.map(({ key, label, icon }) => [key, label, icon]);

const itemHref = (key: string) => {
  const { page, params } = DOCK_ITEMS.find((item) => item.key === key)!;
  return pageHref(page, params);
};

function currentItem(page: IssuesPage, params: URLSearchParams): string {
  if (page !== 'issues') return page;
  if (params.get(ISSUES_VIEW_PARAM) === PINNED_VIEW) return 'pinned';
  return params.get(SORT_PARAM) === RECENT_SORT && params.get(ORDER_PARAM) !== 'asc' ? 'recent' : 'issues';
}

/** The Issues list or one of its sub-pages, beside the dock that links them all. */
export function IssuesArea({ page, children }: { page: IssuesPage; children: ReactNode }) {
  const params = useListParams();
  return (
    <div className="tmb-beside-side-dock min-w-0 space-y-4">
      <SideNav label="Issues pages" tabs={TABS} active={currentItem(page, params)} hrefOf={itemHref} />
      {children}
    </div>
  );
}

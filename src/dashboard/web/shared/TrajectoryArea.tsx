import type { ReactNode } from 'react';
import { CommentDiscussionIcon, GitPullRequestIcon, type Icon, IssueOpenedIcon, PlayIcon, TasklistIcon } from '@primer/octicons-react';
import { type NavTab, SideNav } from '../ui/index.ts';
import { TRAJECTORY_PAGE_NAME, type TrajectoryPage } from './help-copy.ts';
import { pageHref } from './route.ts';

/** The bottom navigation's one entry for the Trajectory pages. */
export const TRAJECTORY_TAB = 'trajectory';
export const TRAJECTORY_NAME = 'Trajectory';

const PAGE_ICON: Record<TrajectoryPage, Icon> = { issues: IssueOpenedIcon, pulls: GitPullRequestIcon, tasks: TasklistIcon, runs: PlayIcon, messages: CommentDiscussionIcon };

/** The Trajectory pages in the order the side navigation lists them. */
export const TRAJECTORY_PAGES = (Object.keys(TRAJECTORY_PAGE_NAME) as TrajectoryPage[]).map((key) => ({ key, label: TRAJECTORY_PAGE_NAME[key], icon: PAGE_ICON[key] }));
const PAGE_TABS: readonly NavTab[] = TRAJECTORY_PAGES.map(({ key, label, icon }) => [key, label, icon]);

/** The address segments of the pages nested under Issues. */
const UNDER_ISSUES = ['milestones', 'labels', 'types'];

const isTrajectoryPage = (key: unknown): key is TrajectoryPage => typeof key === 'string' && Object.hasOwn(TRAJECTORY_PAGE_NAME, key);

/** The Trajectory page an address's first segment belongs to, or undefined for any other page. */
export function trajectoryPageOf(tab: string): TrajectoryPage | undefined {
  if (UNDER_ISSUES.includes(tab)) return 'issues';
  return isTrajectoryPage(tab) ? tab : undefined;
}

const LAST_PAGE_KEY = 'tmb-trajectory-page';
const FIRST_PAGE: TrajectoryPage = 'issues';

/** The Trajectory page last opened in this browser, and Issues before any was. */
export function lastTrajectoryPage(): TrajectoryPage {
  try {
    const stored = window.localStorage.getItem(LAST_PAGE_KEY);
    return isTrajectoryPage(stored) ? stored : FIRST_PAGE;
  } catch {
    return FIRST_PAGE;
  }
}

export function rememberTrajectoryPage(page: TrajectoryPage): void {
  try {
    window.localStorage.setItem(LAST_PAGE_KEY, page);
  } catch {
    // Storage that refuses (private mode, quota) leaves the entry opening Issues.
  }
}

/** One Trajectory page, or a page under one, beside the side navigation that links them all. */
export function TrajectoryArea({ page, children }: { page: TrajectoryPage; children: ReactNode }) {
  return (
    <div className="tmb-beside-side-dock min-w-0 space-y-4">
      <SideNav label="Trajectory pages" tabs={PAGE_TABS} active={page} hrefOf={(key) => pageHref(key)} />
      {children}
    </div>
  );
}

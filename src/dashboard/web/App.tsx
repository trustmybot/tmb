import { useEffect, useRef, useState } from 'react';
import { CodeIcon, GraphIcon, HomeIcon, PulseIcon, WorkflowIcon } from '@primer/octicons-react';
import { useLiveRefresh } from './api/index.ts';
import { ACCOUNT_PARAM, helpKey, lastTrajectoryPage, OlderBuildNotice, PAGE_NAME, PageHelp, pageHref, ProjectIdentity, rememberTrajectoryPage, REPO_PARAM, RepoFilter, TRAJECTORY_NAME, TRAJECTORY_TAB, TrajectoryArea, trajectoryPageOf, tourAt, useHashParam, useReloadOnNewBuild, useUserNameRead } from './shared/index.ts';
import { APP_NAME, AppHeader, Backdrop, BladeCursor, PageNav, ScrollspyNav, type NavTab } from './ui/index.ts';
import { CodeView, InsightsView, IssuesView, IssueView, LiveView, ManageDrawer, managedPageOf, MilestoneView, OverviewView, PullRequestsView, PullRequestView, RunsView, TasksView, TaskView, TraceView } from './views/index.ts';

export const TABS: readonly NavTab[] = [
  ['overview', PAGE_NAME.overview, HomeIcon],
  ['live', PAGE_NAME.live, PulseIcon],
  ['insights', PAGE_NAME.insights, GraphIcon],
  [TRAJECTORY_TAB, TRAJECTORY_NAME, WorkflowIcon],
  ['code', PAGE_NAME.code, CodeIcon],
];

/** A hash segment decoded, or left as it is when it is not valid percent-encoding. */
function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function useHashRoute(): string[] {
  const read = () => {
    return window.location.hash.replace(/^#\/?/, '').split('?')[0]!.split('/').filter(Boolean).map(decodeSegment);
  };
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const onChange = () => setRoute(read());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

export function App() {
  const serving = useLiveRefresh();
  useReloadOnNewBuild(serving?.build);
  const [tab = 'overview', id, recordId] = useHashRoute();
  const help = helpKey(tab, id);
  const tour = tourAt(tab, id);
  const page = PAGE_NAME[help];
  const trajectoryPage = trajectoryPageOf(tab);
  const tile = trajectoryPage ? TRAJECTORY_TAB : tab;
  const isUserNameRead = useUserNameRead();
  const main = useRef<HTMLElement>(null);
  // Read so that the dock's links follow the chosen repo and the selected account.
  useHashParam(REPO_PARAM);
  useHashParam(ACCOUNT_PARAM);
  useEffect(() => {
    if (trajectoryPage) rememberTrajectoryPage(trajectoryPage);
  }, [trajectoryPage]);
  useEffect(() => {
    document.title = `${page} · ${APP_NAME}`;
  }, [page]);
  return (
    <>
      <Backdrop />
      <div className="tmb-column">
        <AppHeader home={pageHref('overview')} help={tour && <PageHelp key={help} steps={tour} />} filter={<RepoFilter />} live={<ProjectIdentity />} />
        <main ref={main} className="tmb-pane min-w-0 space-y-4">
          <OlderBuildNotice serving={serving} />
          {!isUserNameRead ? null : tab === 'issues' && id ? (
            <IssueView id={id} />
          ) : tab === 'tasks' && id ? (
            <TaskView id={id} />
          ) : tab === 'pulls' && id ? (
            <PullRequestView id={id} />
          ) : (
            <TabView tab={tab} id={id} recordId={recordId} />
          )}
        </main>
      </div>
      <ScrollspyNav root={main} page={[tab, id, recordId].filter(Boolean).join('/')} />
      <PageNav tabs={TABS} active={TABS.some(([key]) => key === tile) ? tile : 'overview'} hrefOf={(key) => pageHref(key === TRAJECTORY_TAB ? (trajectoryPage ?? lastTrajectoryPage()) : key)} />
      <BladeCursor />
    </>
  );
}

/** `recordId` is the third part of an address that names a record by its kind, as a trace's does. */
function TabView({ tab, id, recordId }: { tab: string; id: string | undefined; recordId: string | undefined }) {
  const managed = managedPageOf(tab, id);
  if (managed !== null || tab === 'issues') return <TrajectoryArea page="issues"><IssuesView managing={managed !== null} /><ManageDrawer page={managed} /></TrajectoryArea>;
  switch (tab) {
    case 'milestones': return <TrajectoryArea page="issues"><MilestoneView id={id!} /></TrajectoryArea>;
    case 'trace': return <TrajectoryArea page="issues"><TraceView kind={id} id={recordId} /></TrajectoryArea>;
    case 'live': return <LiveView />;
    case 'pulls': return <TrajectoryArea page="pulls"><PullRequestsView /></TrajectoryArea>;
    case 'tasks': return <TrajectoryArea page="tasks"><TasksView /></TrajectoryArea>;
    case 'runs': return <TrajectoryArea page="runs"><RunsView /></TrajectoryArea>;
    case 'insights': return <InsightsView section={id} />;
    case 'code': return <CodeView part={id} />;
    default: return <OverviewView />;
  }
}

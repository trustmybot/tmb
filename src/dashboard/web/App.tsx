import { useEffect, useRef, useState } from 'react';
import { CodeIcon, GitPullRequestIcon, GraphIcon, HomeIcon, IssueOpenedIcon, PlayIcon, PulseIcon, TasklistIcon } from '@primer/octicons-react';
import { useLiveRefresh } from './api/index.ts';
import { ACCOUNT_PARAM, HELP, helpKey, IssuesArea, PAGE_NAME, PageHelp, pageHref, ProjectIdentity, REPO_PARAM, RepoFilter, useHashParam } from './shared/index.ts';
import { AppHeader, Backdrop, PageNav, ScrollspyNav, type NavTab } from './ui/index.ts';
import { CodeView, InsightsView, IssuesView, IssueView, LabelsView, LiveView, MilestonesView, MilestoneView, OverviewView, PullRequestsView, PullRequestView, RunsView, TasksView, TaskView, TypesView } from './views/index.ts';

export const TABS: readonly NavTab[] = [
  ['overview', PAGE_NAME.overview, HomeIcon],
  ['live', PAGE_NAME.live, PulseIcon],
  ['insights', PAGE_NAME.insights, GraphIcon],
  ['issues', PAGE_NAME.issues, IssueOpenedIcon],
  ['pulls', PAGE_NAME.pulls, GitPullRequestIcon],
  ['tasks', PAGE_NAME.tasks, TasklistIcon],
  ['runs', PAGE_NAME.runs, PlayIcon],
  ['code', PAGE_NAME.code, CodeIcon],
];

/** The dock tile a page with no tile of its own is marked under. */
const DOCK_PARENT: Readonly<Record<string, string>> = { milestones: 'issues', labels: 'issues', types: 'issues' };

const APP_NAME = 'TMB Dashboard';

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
  useLiveRefresh();
  const [tab = 'overview', id] = useHashRoute();
  const help = helpKey(tab, id);
  const page = PAGE_NAME[help];
  const tile = DOCK_PARENT[tab] ?? tab;
  const main = useRef<HTMLElement>(null);
  // Read so that the dock's links follow the chosen repo and the selected account.
  useHashParam(REPO_PARAM);
  useHashParam(ACCOUNT_PARAM);
  useEffect(() => {
    document.title = `${page} · ${APP_NAME}`;
  }, [page]);
  return (
    <>
      <Backdrop />
      <div className="tmb-column">
        <AppHeader home={pageHref('overview')} help={<PageHelp key={help} steps={HELP[help]} />} filter={<RepoFilter />} identity={<ProjectIdentity />} />
        <main ref={main} className="tmb-pane min-w-0 space-y-4">
          {tab === 'issues' && id ? (
            <IssueView id={id} />
          ) : tab === 'tasks' && id ? (
            <TaskView id={id} />
          ) : tab === 'pulls' && id ? (
            <PullRequestView id={id} />
          ) : (
            <TabView tab={tab} id={id} />
          )}
        </main>
      </div>
      <ScrollspyNav root={main} page={id ? `${tab}/${id}` : tab} />
      <PageNav tabs={TABS} active={TABS.some(([key]) => key === tile) ? tile : 'overview'} hrefOf={(key) => pageHref(key)} />
    </>
  );
}

function TabView({ tab, id }: { tab: string; id: string | undefined }) {
  switch (tab) {
    case 'issues': return <IssuesArea page="issues"><IssuesView /></IssuesArea>;
    case 'milestones': return <IssuesArea page="milestones">{id ? <MilestoneView id={id} /> : <MilestonesView />}</IssuesArea>;
    case 'labels': return <IssuesArea page="labels"><LabelsView /></IssuesArea>;
    case 'types': return <IssuesArea page="types"><TypesView /></IssuesArea>;
    case 'live': return <LiveView />;
    case 'pulls': return <PullRequestsView />;
    case 'tasks': return <TasksView />;
    case 'runs': return <RunsView />;
    case 'insights': return <InsightsView section={id} />;
    case 'code': return <CodeView part={id} />;
    default: return <OverviewView />;
  }
}

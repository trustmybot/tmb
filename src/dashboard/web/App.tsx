import { useEffect, useRef, useState } from 'react';
import { CodeIcon, GraphIcon, HomeIcon, IssueOpenedIcon, LogIcon, PlayIcon, TasklistIcon } from '@primer/octicons-react';
import { useLiveRefresh } from './api/index.ts';
import { HELP, helpKey, PAGE_NAME, PageHelp, pageHref, REPO_PARAM, RepoFilter, useHashParam } from './shared/index.ts';
import { AppHeader, Backdrop, PageNav, SectionRail, type NavTab } from './ui/index.ts';
import { AuditView, CodeView, InsightsView, IssuesView, IssueView, OverviewView, RunsView, TasksView, TaskView } from './views/index.ts';

export const TABS: readonly NavTab[] = [
  ['overview', PAGE_NAME.overview, HomeIcon],
  ['insights', PAGE_NAME.insights, GraphIcon],
  ['issues', PAGE_NAME.issues, IssueOpenedIcon],
  ['tasks', PAGE_NAME.tasks, TasklistIcon],
  ['runs', PAGE_NAME.runs, PlayIcon],
  ['audit', PAGE_NAME.audit, LogIcon],
  ['code', PAGE_NAME.code, CodeIcon],
];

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
  const main = useRef<HTMLElement>(null);
  // Read so that the dock's links follow the chosen repo.
  useHashParam(REPO_PARAM);
  useEffect(() => {
    document.title = `${page} · ${APP_NAME}`;
  }, [page]);
  return (
    <>
      <Backdrop />
      <div className="tmb-column">
        <AppHeader home={pageHref('overview')} help={<PageHelp key={help} page={page} help={HELP[help]} />} filter={<RepoFilter />} />
        <main ref={main} className="min-w-0 space-y-4">
          {tab === 'issues' && id ? (
            <IssueView id={id} />
          ) : tab === 'tasks' && id ? (
            <TaskView id={id} />
          ) : (
            <TabView tab={tab} id={id} />
          )}
        </main>
      </div>
      <SectionRail root={main} page={id ? `${tab}/${id}` : tab} />
      <PageNav tabs={TABS} active={TABS.some(([key]) => key === tab) ? tab : 'overview'} hrefOf={(key) => pageHref(key)} />
    </>
  );
}

function TabView({ tab, id }: { tab: string; id: string | undefined }) {
  switch (tab) {
    case 'issues': return <IssuesView />;
    case 'tasks': return <TasksView />;
    case 'runs': return <RunsView />;
    case 'insights': return <InsightsView />;
    case 'audit': return <AuditView />;
    case 'code': return <CodeView part={id} />;
    default: return <OverviewView />;
  }
}

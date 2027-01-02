import type { LiveProjects, LiveWork } from '../../api/index.ts';
import { exactCount, Loading, readNaming, taskCount, useFold, useRepoFilter, useRepoRead } from '../../shared/index.ts';
import { Disclosure } from '../../ui/index.ts';
import { FrozenNotice, Live } from './Live.tsx';
import { ProjectBar } from './ProjectBar.tsx';
import { useAskedSearch } from './projectChoice.ts';
import { Projects } from './Projects.tsx';
import { needsYouCount } from './projectWords.ts';
import { keepingAnswer, RefreshFailed } from './RefreshFailed.tsx';

const FOLD_LABEL = 'Conversations and Open Tasks';

const liveWords = (count: number) => `${exactCount(count)} ${count === 1 ? 'conversation' : 'conversations'} live`;

/** What is live now and every open task, folded under the projects. */
function LiveFold({ work, inWorkspace }: { work: LiveWork; inWorkspace: boolean }) {
  const fold = useFold('conversations-and-open-tasks');
  return (
    <div data-tour="live-more">
      <Disclosure
        fold={fold}
        summary={
          <>
            <h2 className="text-sm font-semibold text-fg">{FOLD_LABEL}</h2>
            <span className="text-xs text-fg-muted">{`${liveWords(work.conversations.filter(({ live }) => live).length)} · ${taskCount(work.tasks.length)} open`}</span>
          </>
        }
      >
        <Live work={work} inWorkspace={inWorkspace} />
      </Disclosure>
    </div>
  );
}

export function LiveView() {
  const live = useRepoRead<LiveWork>('live');
  const projects = useRepoRead<LiveProjects>(readNaming('live-projects', { search: useAskedSearch() }), { keepPrevious: true });
  const { repos } = useRepoFilter();
  return (
    <div className="min-w-0 space-y-6">
      {live.data !== undefined && <FrozenNotice frozen={live.data.frozen} />}
      <ProjectBar needsYou={projects.data === undefined ? null : needsYouCount(projects.data.projects)} />
      <RefreshFailed reads={[live, projects]} />
      <Loading q={keepingAnswer(live)}>
        {(work) => (
          <>
            <Loading q={keepingAnswer(projects)}>{(answer) => <Projects answer={answer} home={work.project} />}</Loading>
            <LiveFold work={work} inWorkspace={repos.length > 0} />
          </>
        )}
      </Loading>
    </div>
  );
}

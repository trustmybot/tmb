import { DatabaseIcon, FileDirectoryIcon, GitBranchIcon, type Icon } from '@primer/octicons-react';
import { type ComponentType, type ReactNode, useEffect } from 'react';
import { type RepoList, useApi, useGraphBuilds, useGraphStatus } from '../../api/index.ts';
import { freshHref, hrefWith, Loading, REPO_PARAM, Subhead, useHashParam, useListParams } from '../../shared/index.ts';
import { HoverHighlight } from '../../ui/index.ts';
import { FILTER_PARAM, graphAddress } from './address.ts';
import { DATABASES_PATH, DatabasesView } from './DatabasesView.tsx';
import { FilesView } from './FilesView.tsx';
import { BuildFailure, ofRepo, BuildState, PartBuild } from './GraphBuild.tsx';
import { GraphPage } from './GraphPage.tsx';
import { FILES_PATH, GRAPH_PATH, graphQuery } from './navigation.tsx';
import { RebuildBadge } from './RebuildBadge.tsx';
import { RepoCards } from './RepoCards.tsx';

type Part = { label: string; icon: Icon; path: string; View: ComponentType<{ repo: string | null }> };

const GRAPH: Part = { label: 'Code Graph', icon: GitBranchIcon, path: GRAPH_PATH, View: GraphPage };
const FILES: Part = { label: 'Files', icon: FileDirectoryIcon, path: FILES_PATH, View: FilesView };
const DATABASES: Part = { label: 'Databases', icon: DatabaseIcon, path: DATABASES_PATH, View: DatabasesAt };
const PARTS: readonly Part[] = [GRAPH, FILES, DATABASES];

function DatabasesAt({ repo }: { repo: string | null }) {
  return (
    <>
      <Subhead>{repo === null ? DATABASES.label : `${DATABASES.label} of ${repo}`}</Subhead>
      <DatabasesView repo={repo} />
    </>
  );
}

/** The names areas and concepts had as parts of their own, which open the graph. */
const PARTS_NOW_IN_GRAPH = ['areas', 'concepts'];

/** The part an address opens, and the address it moves to when it is written as it was before the graph held the areas and the concepts. */
function partOf(name: string | undefined, params: URLSearchParams): { part: Part; movesTo: string | null } {
  if (name !== undefined && PARTS_NOW_IN_GRAPH.includes(name)) return { part: GRAPH, movesTo: hrefWith({ [FILTER_PARAM]: null }, GRAPH_PATH) };
  const named = PARTS.find(({ path }) => path === `${GRAPH_PATH}/${name}`) ?? GRAPH;
  const { area, concept, file, fn } = graphAddress(params);
  const namesFolder = named === GRAPH && params.has('dir') && [area, concept, file, fn].every((one) => one === null);
  return namesFolder ? { part: FILES, movesTo: hrefWith({}, FILES_PATH) } : { part: named, movesTo: null };
}

export function CodeView({ part: partName }: { part?: string }) {
  const { part, movesTo } = partOf(partName, useListParams());
  const repo = useHashParam(REPO_PARAM);
  const repos = useApi<RepoList>('graph/repos');
  useEffect(() => {
    if (movesTo !== null) window.location.replace(movesTo);
  }, [movesTo]);
  return (
    <div className="space-y-4">
      <Loading q={repos}>
        {({ repos: names }) =>
          // A workspace of several repos opens on their cards; the user picks one, and the address
          // carries it, as the header's Repo filter does. A project of one repo, or a workspace with
          // one, opens straight on its graph.
          repo === null && names.length > 1 ? (
            <RepoCards hrefOf={(name) => partHref(part.path, name)} />
          ) : (
            <>
              <PartNav current={part} repo={repo} />
              <GraphPart repo={repo}><part.View key={repo} repo={repo} /></GraphPart>
            </>
          )
        }
      </Loading>
    </div>
  );
}

/** A part's link: it opens the part afresh, carrying only the header's choices, never what the current page has open or filters by. */
const partHref = (path: string, repo: string | null) => freshHref(path, { [REPO_PARAM]: repo });

/** The links between the page's parts, in the repo the address names. */
function PartNav({ current: open, repo }: { current: Part; repo: string | null }) {
  return (
    <nav aria-label="Code page" data-hover-highlight-host="rows" className="flex flex-wrap gap-1 text-sm">
      {PARTS.map((part) => {
        const { label, icon: PartIcon, path } = part;
        return (
          <a
            key={label}
            data-hover-highlight-row=""
            data-tour={`part-${label}`}
            href={partHref(path, repo)}
            aria-current={part === open ? 'page' : undefined}
            className={`flex items-center gap-1.5 rounded-control border px-3 py-1 focus-visible:outline-(length:--focus-outline-width) focus-visible:outline-(--focus-outline-color) ${
              part === open ? 'tmb-selected font-semibold text-fg' : 'border-transparent text-fg-muted hover:text-fg'
            }`}
          >
            <PartIcon size={16} aria-hidden="true" />
            {label}
          </a>
        );
      })}
      <HoverHighlight />
    </nav>
  );
}

/**
 * The code graph's pages, under a notice while the repo's build is queued or runs, whoever asked for
 * it, and a failed build's reason; the status and build polls behind it refetch the graph reads once
 * the graph has moved or a build has ended.
 */
function GraphPart({ repo, children }: { repo: string | null; children: ReactNode }) {
  const status = useGraphStatus(graphQuery({}, repo));
  const build = ofRepo(useGraphBuilds(), repo);
  const running = build?.state === 'running' ? build : status?.rebuilding === true ? status : null;
  const queued = running === null && build?.state === 'queued';
  return (
    <PartBuild.Provider value={{ repo, build, underWay: running !== null || queued }}>
      {running !== null && <RebuildNotice since={running.since} target={running.target} />}
      {queued && (
        <BuildNotice>
          <BuildState build={build} />
          <span>The code graph of this repo waits its turn, as builds run one at a time. The page shows it once its build is done.</span>
        </BuildNotice>
      )}
      {build?.state === 'failed' && running === null && <BuildFailure build={build} repo={repo} />}
      {children}
    </PartBuild.Provider>
  );
}

function BuildNotice({ children }: { children: ReactNode }) {
  return (
    <div role="status" aria-live="polite" data-rebuild className="tmb-card flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 text-sm text-fg">
      {children}
    </div>
  );
}

function RebuildNotice({ since, target }: { since: string | null; target: string | null }) {
  return (
    <BuildNotice>
      <RebuildBadge since={since} />
      <span>
        Updating the code graph to {target === null ? 'the base branch' : <span className="font-mono">{target.slice(0, 7)}</span>}…
        <span className="text-fg-muted"> The page shows it once the rebuild is done; a large repo takes a few minutes.</span>
      </span>
    </BuildNotice>
  );
}

import { DatabaseIcon, GitBranchIcon } from '@primer/octicons-react';
import type { ReactNode } from 'react';
import { useApi, useGraphBuilds, useGraphStatus } from '../../api/index.ts';
import { Loading, REPO_PARAM, useHashParam, Subhead } from '../../shared/index.ts';
import { DatabasesView } from './DatabasesView.tsx';
import { FileLevel } from './FileLevel.tsx';
import { FolderLevel } from './FolderLevel.tsx';
import { TOP } from './folders.ts';
import { FunctionLevel } from './FunctionLevel.tsx';
import { BuildFailure, buildOf, BuildState, GraphLoading, PartBuild } from './GraphBuild.tsx';
import { functionAddress, functionRead, graphQuery, Search } from './navigation.tsx';
import { RebuildBadge } from './RebuildBadge.tsx';
import { RepoCards } from './RepoCards.tsx';
import type { Base, FileData, FunctionData, TreeData } from './types.ts';

/** The Code page's parts: the code graph, and the databases' diagrams under `#/code/databases`. */
const DATABASES = 'databases';

export function CodeView({ part }: { part?: string }) {
  const dir = useHashParam('dir');
  const file = useHashParam('file');
  const fn = useHashParam('fn');
  const repo = useHashParam(REPO_PARAM);
  const repos = useApi<{ repos: string[] }>('graph/repos');
  return (
    <div className="space-y-4">
      <Loading q={repos}>
        {({ repos: names }) =>
          // A workspace of several repos opens on their cards; the Human picks one, and the address
          // carries it, as the header's Repo filter does. A project of one repo, or a workspace with
          // one, opens straight on its graph.
          repo === null && names.length > 1 ? (
            <RepoCards hrefOf={(name) => partHref(part === DATABASES ? `code/${DATABASES}` : 'code', name)} />
          ) : (
            part === DATABASES ? (
              <>
                <PartNav databases repo={repo} />
                <Subhead>{repo === null ? 'Databases' : `Databases of ${repo}`}</Subhead>
                <GraphPart repo={repo}><DatabasesView repo={repo} /></GraphPart>
              </>
            ) : (
              <>
                <PartNav databases={false} repo={repo} />
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <Subhead>Code Graph</Subhead>
                  <Search key={repo} repo={repo} />
                </div>
                <GraphPart repo={repo}>
                  {fn !== null ? (
                    <FunctionPage file={file} fn={fn} repo={repo} />
                  ) : file !== null ? (
                    <FilePage path={file} repo={repo} />
                  ) : (
                    <FolderPage path={dir ?? TOP} repo={repo} />
                  )}
                </GraphPart>
              </>
            )
          )
        }
      </Loading>
    </div>
  );
}

/** The links between the code graph and the databases' diagrams, in the repo the address names. */
/** A part's link: it opens the part afresh, carrying only the repo, never what the current page has open or filters by. */
const partHref = (path: string, repo: string | null) => `#/${path}${repo === null ? '' : `?${new URLSearchParams({ [REPO_PARAM]: repo })}`}`;

function PartNav({ databases, repo }: { databases: boolean; repo: string | null }) {
  const parts = [
    { label: 'Code graph', icon: GitBranchIcon, current: !databases, href: partHref('code', repo) },
    { label: 'Databases', icon: DatabaseIcon, current: databases, href: partHref(`code/${DATABASES}`, repo) },
  ];
  return (
    <nav aria-label="Code page" className="flex gap-1 text-sm">
      {parts.map(({ label, icon: PartIcon, current, href }) => (
        <a
          key={label}
          data-tour={`part-${label}`}
          href={href}
          aria-current={current ? 'page' : undefined}
          className={`flex items-center gap-1.5 rounded-control border px-3 py-1 focus-visible:outline-(length:--focus-outline-width) focus-visible:outline-(--focus-outline-color) ${
            current ? 'tmb-selected font-semibold text-fg' : 'border-transparent text-fg-muted hover:bg-(--control-transparent-bgColor-hover)'
          }`}
        >
          <PartIcon size={16} aria-hidden="true" />
          {label}
        </a>
      ))}
    </nav>
  );
}

function Footer({ data }: { data: Base }) {
  return (
    <p className="text-xs text-fg-muted">
      From the graph of {data.baseBranch} at {data.commit.slice(0, 7)}.
    </p>
  );
}

/**
 * The code graph's pages, under a notice while the repo's build is queued or runs, whoever asked for
 * it, and a failed build's reason; the status and build polls behind it refetch the graph reads once
 * the graph has moved or a build has ended.
 */
function GraphPart({ repo, children }: { repo: string | null; children: ReactNode }) {
  const status = useGraphStatus(graphQuery({}, repo));
  const build = buildOf(useGraphBuilds(), repo);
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

function FolderPage({ path, repo }: { path: string; repo: string | null }) {
  // The folder shown stays while the next one loads, so the tree beside it keeps what is open.
  const q = useApi<TreeData>(`graph/tree?${graphQuery({ path }, repo)}`, { keepPrevious: true });
  return <GraphLoading q={q}>{(data) => <><FolderLevel data={data} repo={repo} /><Footer data={data} /></>}</GraphLoading>;
}

function FilePage({ path, repo }: { path: string; repo: string | null }) {
  // The file shown stays while the next one loads, so the dependency graph moves to it rather than redrawing.
  const q = useApi<FileData>(`graph/file?${graphQuery({ path }, repo)}`, { keepPrevious: true });
  return <GraphLoading q={q}>{(data) => <><FileLevel data={data} /><Footer data={data} /></>}</GraphLoading>;
}

function FunctionPage({ file, fn, repo }: { file: string | null; fn: string; repo: string | null }) {
  const address = functionAddress(file, fn);
  const q = useApi<FunctionData>(address === null ? '' : functionRead(address, repo), { enabled: address !== null });
  if (address === null) return <p className="text-sm text-fg-muted">This address names no function.</p>;
  return <GraphLoading q={q}>{(data) => <><FunctionLevel data={data} /><Footer data={data} /></>}</GraphLoading>;
}

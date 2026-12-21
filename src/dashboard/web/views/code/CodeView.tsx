import { DatabaseIcon, FileDirectoryIcon, GitBranchIcon, SyncIcon } from '@primer/octicons-react';
import type { ReactNode } from 'react';
import { type GraphStatus, useApi, useGraphStatus } from '../../api/index.ts';
import { Loading, REPO_PARAM, useHashParam, Subhead } from '../../shared/index.ts';
import { DatabasesView } from './DatabasesView.tsx';
import { FileLevel } from './FileLevel.tsx';
import { FolderLevel } from './FolderLevel.tsx';
import { TOP } from './folders.ts';
import { FunctionLevel } from './FunctionLevel.tsx';
import { functionAddress, functionRead, graphQuery, plural, Search } from './navigation.tsx';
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
          // A workspace of several repos opens on their list; the Human picks one, and the address
          // carries it. A project of one repo, or a workspace with one, opens straight on its graph.
          repo === null && names.length > 1 ? (
            <RepoList names={names} part={part} />
          ) : (
            part === DATABASES ? (
              <>
                <PartNav databases repo={repo} />
                <Subhead>{repo === null ? 'Databases' : `Databases of ${repo}`}</Subhead>
                <GraphPart repo={repo}>{() => <DatabasesView repo={repo} />}</GraphPart>
              </>
            ) : (
              <>
                <PartNav databases={false} repo={repo} />
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <Subhead>Code Graph</Subhead>
                  <Search key={repo} repo={repo} />
                </div>
                <GraphPart repo={repo}>
                  {(rebuilding) =>
                    fn !== null ? (
                      <FunctionPage file={file} fn={fn} repo={repo} rebuilding={rebuilding} />
                    ) : file !== null ? (
                      <FilePage path={file} repo={repo} rebuilding={rebuilding} />
                    ) : (
                      <FolderPage path={dir ?? TOP} repo={repo} rebuilding={rebuilding} />
                    )
                  }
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
          href={href}
          aria-current={current ? 'page' : undefined}
          className={`flex items-center gap-1.5 rounded-md border px-3 py-1 focus-visible:outline-(length:--focus-outline-width) focus-visible:outline-(--focus-outline-color) ${
            current ? 'border-border-default bg-(--bgColor-muted) font-semibold text-fg' : 'border-transparent text-fg-muted hover:bg-(--control-transparent-bgColor-hover)'
          }`}
        >
          <PartIcon size={16} aria-hidden="true" />
          {label}
        </a>
      ))}
    </nav>
  );
}

function RepoList({ names, part }: { names: string[]; part: string | undefined }) {
  return (
    <section className="space-y-3">
      <Subhead>Code Graph</Subhead>
      <p className="text-sm text-fg-muted">This workspace has {plural(names.length, 'repo')}, each with a graph of its own. Pick one.</p>
      <ul aria-label="Repos" className="divide-y divide-border-default rounded-md border border-border-default">
        {names.map((name) => (
          <li key={name}>
            <a className="flex items-center gap-2 px-3 py-2 text-sm hover:bg-(--bgColor-muted)" href={partHref(part === DATABASES ? `code/${DATABASES}` : 'code', name)}>
              <FileDirectoryIcon size={16} className="text-fg-muted" aria-hidden="true" />
              <span className="font-semibold text-fg-link">{name}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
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
 * The code graph's pages, under a notice while a read rebuilds the graph after the base branch
 * moved; the status poll behind it refetches the graph reads once the graph has moved.
 */
function GraphPart({ repo, children }: { repo: string | null; children: (rebuilding: boolean) => ReactNode }) {
  const status = useGraphStatus(graphQuery({}, repo));
  const rebuilding = status?.rebuilding === true;
  return (
    <>
      {rebuilding && <RebuildNotice status={status} />}
      {children(rebuilding)}
    </>
  );
}

function RebuildNotice({ status }: { status: GraphStatus }) {
  return (
    <div role="status" aria-live="polite" data-rebuild className="flex items-center gap-2 rounded-md border border-(--borderColor-accent-muted) bg-(--bgColor-accent-muted) px-4 py-3 text-sm text-fg">
      <SyncIcon size={16} className="shrink-0 animate-spin text-(--fgColor-accent) motion-reduce:animate-none" aria-hidden="true" />
      <span>
        Updating the code graph to {status.target === null ? 'the base branch' : <span className="font-mono">{status.target.slice(0, 7)}</span>}…
        <span className="text-fg-muted"> The page shows it once the rebuild is done; a large repo takes a few minutes.</span>
      </span>
    </div>
  );
}

/** A graph read's answer; while a rebuild runs, the notice above says what the page waits for, so no bare "Loading…". */
function GraphLoading<T>({ q, rebuilding, children }: { q: { data?: T; error: Error | null }; rebuilding: boolean; children: (data: T) => ReactNode }) {
  if (rebuilding && q.data === undefined && !q.error) return null;
  return <Loading q={q}>{children}</Loading>;
}

function FolderPage({ path, repo, rebuilding }: { path: string; repo: string | null; rebuilding: boolean }) {
  // The folder shown stays while the next one loads, so the tree beside it keeps what is open.
  const q = useApi<TreeData>(`graph/tree?${graphQuery({ path }, repo)}`, { keepPrevious: true });
  return <GraphLoading q={q} rebuilding={rebuilding}>{(data) => <><FolderLevel data={data} repo={repo} /><Footer data={data} /></>}</GraphLoading>;
}

function FilePage({ path, repo, rebuilding }: { path: string; repo: string | null; rebuilding: boolean }) {
  // The file shown stays while the next one loads, so the dependency graph moves to it rather than redrawing.
  const q = useApi<FileData>(`graph/file?${graphQuery({ path }, repo)}`, { keepPrevious: true });
  return <GraphLoading q={q} rebuilding={rebuilding}>{(data) => <><FileLevel data={data} /><Footer data={data} /></>}</GraphLoading>;
}

function FunctionPage({ file, fn, repo, rebuilding }: { file: string | null; fn: string; repo: string | null; rebuilding: boolean }) {
  const address = functionAddress(file, fn);
  const q = useApi<FunctionData>(address === null ? '' : functionRead(address, repo), { enabled: address !== null });
  if (address === null) return <p className="text-sm text-fg-muted">This address names no function.</p>;
  return <GraphLoading q={q} rebuilding={rebuilding}>{(data) => <><FunctionLevel data={data} /><Footer data={data} /></>}</GraphLoading>;
}

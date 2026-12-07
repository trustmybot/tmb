import { DatabaseIcon, FileDirectoryIcon, GitBranchIcon } from '@primer/octicons-react';
import { useApi } from '../../api/index.ts';
import { Loading, hrefWith, useHashParam, Subhead } from '../../shared/index.ts';
import { DatabasesView } from './DatabasesView.tsx';
import { FileLevel } from './FileLevel.tsx';
import { FolderLevel } from './FolderLevel.tsx';
import { FunctionLevel } from './FunctionLevel.tsx';
import { functionAddress, functionRead, graphQuery, plural, Search } from './navigation.tsx';
import type { Base, FileData, FunctionData, TreeData } from './types.ts';

/** The Code page's parts: the code graph, and the databases' diagrams under `#/code/databases`. */
const DATABASES = 'databases';

export function CodeView({ part }: { part?: string }) {
  const dir = useHashParam('dir');
  const file = useHashParam('file');
  const fn = useHashParam('fn');
  const repo = useHashParam('repo');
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
                <PartNav databases />
                <Subhead>{repo === null ? 'Databases' : `Databases of ${repo}`}</Subhead>
                <DatabasesView repo={repo} />
              </>
            ) : (
              <>
                <PartNav databases={false} />
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <Subhead>Code Graph</Subhead>
                  <Search key={repo} repo={repo} />
                </div>
                {fn !== null ? <FunctionPage file={file} fn={fn} repo={repo} /> : file !== null ? <FilePage path={file} repo={repo} /> : <FolderPage path={dir ?? '.'} repo={repo} />}
              </>
            )
          )
        }
      </Loading>
    </div>
  );
}

/** The links between the code graph and the databases' diagrams, in the repo the address names. */
function PartNav({ databases }: { databases: boolean }) {
  const parts = [
    { label: 'Code graph', icon: GitBranchIcon, current: !databases, href: hrefWith({ db: null, nodb: null }, 'code') },
    { label: 'Databases', icon: DatabaseIcon, current: databases, href: hrefWith({ dir: null, file: null, fn: null }, `code/${DATABASES}`) },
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
            <a className="flex items-center gap-2 px-3 py-2 text-sm hover:bg-(--bgColor-muted)" href={hrefWith({ repo: name, dir: null, file: null, fn: null }, part === DATABASES ? `code/${DATABASES}` : 'code')}>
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

function FolderPage({ path, repo }: { path: string; repo: string | null }) {
  const q = useApi<TreeData>(`graph/tree?${graphQuery({ path }, repo)}`);
  return <Loading q={q}>{(data) => <><FolderLevel data={data} /><Footer data={data} /></>}</Loading>;
}

function FilePage({ path, repo }: { path: string; repo: string | null }) {
  // The file shown stays while the next one loads, so the dependency graph moves to it rather than redrawing.
  const q = useApi<FileData>(`graph/file?${graphQuery({ path }, repo)}`, { keepPrevious: true });
  return <Loading q={q}>{(data) => <><FileLevel data={data} /><Footer data={data} /></>}</Loading>;
}

function FunctionPage({ file, fn, repo }: { file: string | null; fn: string; repo: string | null }) {
  const address = functionAddress(file, fn);
  const q = useApi<FunctionData>(address === null ? '' : functionRead(address, repo), { enabled: address !== null });
  if (address === null) return <p className="text-sm text-fg-muted">This address names no function.</p>;
  return <Loading q={q}>{(data) => <><FunctionLevel data={data} /><Footer data={data} /></>}</Loading>;
}

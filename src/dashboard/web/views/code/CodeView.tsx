import { FileDirectoryIcon } from '@primer/octicons-react';
import { useApi } from '../../api/index.ts';
import { Loading, hrefWith, useHashParam, Subhead } from '../../shared/index.ts';
import { FileLevel } from './FileLevel.tsx';
import { FolderLevel } from './FolderLevel.tsx';
import { FunctionLevel } from './FunctionLevel.tsx';
import { graphQuery, plural, Search } from './navigation.tsx';
import type { Base, FileData, FunctionData, TreeData } from './types.ts';

export function CodeView() {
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
            <RepoList names={names} />
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <Subhead>Code Graph</Subhead>
                <Search key={repo} repo={repo} />
              </div>
              {fn !== null ? <FunctionPage id={fn} repo={repo} /> : file !== null ? <FilePage path={file} repo={repo} /> : <FolderPage path={dir ?? '.'} repo={repo} />}
            </>
          )
        }
      </Loading>
    </div>
  );
}

function RepoList({ names }: { names: string[] }) {
  return (
    <section className="space-y-3">
      <Subhead>Code Graph</Subhead>
      <p className="text-sm text-fg-muted">This workspace has {plural(names.length, 'repo')}, each with a graph of its own. Pick one.</p>
      <ul aria-label="Repos" className="divide-y divide-border-default rounded-md border border-border-default">
        {names.map((name) => (
          <li key={name}>
            <a className="flex items-center gap-2 px-3 py-2 text-sm hover:bg-(--bgColor-muted)" href={hrefWith({ repo: name, dir: null, file: null, fn: null }, 'code')}>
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
  const q = useApi<FileData>(`graph/file?${graphQuery({ path }, repo)}`);
  return <Loading q={q}>{(data) => <><FileLevel key={data.path} data={data} /><Footer data={data} /></>}</Loading>;
}

function FunctionPage({ id, repo }: { id: string; repo: string | null }) {
  const q = useApi<FunctionData>(`graph/function/${encodeURIComponent(id)}?${graphQuery({}, repo)}`);
  return <Loading q={q}>{(data) => <><FunctionLevel data={data} /><Footer data={data} /></>}</Loading>;
}

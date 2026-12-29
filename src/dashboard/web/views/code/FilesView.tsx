import { type GraphRead, type TreeResult, useApi } from '../../api/index.ts';
import { useHashParam } from '../../shared/index.ts';
import { FileSearch } from './FileSearch.tsx';
import { FolderLevel } from './FolderLevel.tsx';
import { TOP } from './folders.ts';
import { GraphLoading } from './GraphBuild.tsx';
import { GraphTop } from './GraphTop.tsx';
import { Breadcrumb, GraphFooter, graphQuery } from './navigation.tsx';

export function FilesView({ repo }: { repo: string | null }) {
  const path = useHashParam('dir') ?? TOP;
  // The folder shown stays while the next one loads, so the tree beside it keeps what is open.
  const q = useApi<GraphRead<TreeResult>>(`graph/tree?${graphQuery({ path }, repo)}`, { keepPrevious: true });
  return (
    <>
      <GraphTop repo={repo} search={<FileSearch repo={repo} />}><Breadcrumb path={path} /></GraphTop>
      <GraphLoading q={q}>{(data) => <><FolderLevel data={data} repo={repo} /><GraphFooter data={data} /></>}</GraphLoading>
    </>
  );
}

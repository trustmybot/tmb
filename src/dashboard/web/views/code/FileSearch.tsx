// The Files part's search: a directory or a file by parts of its name or path. The repo's paths are read
// once the search opens, and matched here as the person types.
import { FileCodeIcon, FileDirectoryFillIcon } from '@primer/octicons-react';
import { useMemo, useState } from 'react';
import { type FileGraphResult, type GraphRead, useApi } from '../../api/index.ts';
import { ExpandingSearch, Flash } from '../../ui/index.ts';
import { findPaths, type FoundPaths, type PathKind, repoPaths } from './findPaths.ts';
import { graphQuery, placeHref } from './navigation.tsx';
import { type Group, placed, ResultPanel, Results, Said, SHORTEST_SEARCH, useResultList } from './ResultList.tsx';

const LABEL = 'Search for a directory or file';
const SHOWN: Record<PathKind, number> = { dir: 5, file: 10 };

const KINDS = {
  dir: { label: 'Directories', icon: FileDirectoryFillIcon, one: 'directory matches', many: 'directories match', hrefOf: (path: string) => placeHref({ dir: path }) },
  file: { label: 'Files', icon: FileCodeIcon, one: 'file matches', many: 'files match', hrefOf: (path: string) => placeHref({ file: path }) },
};

const groupsOf = (found: FoundPaths): Group[] =>
  placed(
    (['dir', 'file'] as const).map((kind) => {
      const { label, icon, one, many, hrefOf } = KINDS[kind];
      const { first, more } = found[kind];
      return {
        label,
        entries: first.map(({ path, name }) => ({ key: path, href: hrefOf(path), icon, name, detail: path })),
        more: more === 0 ? undefined : `${more.toLocaleString('en-US')} more ${more === 1 ? one : many}. Add a word to narrow the search.`,
      };
    }),
  );

export function FileSearch({ repo }: { repo: string | null }) {
  const [text, setText] = useState('');
  const [isOpened, setIsOpened] = useState(false);
  const query = text.trim();
  const isAsked = query.length >= SHORTEST_SEARCH;
  const files = useApi<GraphRead<FileGraphResult>>(`graph/files?${graphQuery({}, repo)}`, { enabled: isOpened || isAsked });
  const paths = useMemo(() => (files.data === undefined ? null : repoPaths(files.data.files.map(({ path }) => path))), [files.data]);
  const groups = useMemo(() => (paths === null || !isAsked ? null : groupsOf(findPaths(paths, query, SHOWN))), [paths, isAsked, query]);
  const list = useResultList({ groups, within: repo ?? '', onOpen: () => leave() });

  const search = (value: string) => {
    setText(value);
    list.forget();
  };
  const leave = () => {
    search('');
    setIsOpened(false);
  };

  return (
    <ExpandingSearch
      label={LABEL}
      placeholder={LABEL}
      value={text}
      onValueChange={search}
      openWidth="34rem"
      className="relative min-w-0"
      onClose={leave}
      inputProps={{ ...list.inputProps, onFocus: () => setIsOpened(true) }}
    >
      {!isAsked ? null : (
        <ResultPanel>
          {groups !== null ? (
            groups.length > 0 ? <Results {...list.listProps} groups={groups} /> : <Said>{`No directory or file matches “${query}”. The search looks in names and paths.`}</Said>
          ) : files.error !== null ? (
            <Flash variant="danger">{`The search failed: ${files.error.message}`}</Flash>
          ) : (
            <Said>Searching…</Said>
          )}
        </ResultPanel>
      )}
    </ExpandingSearch>
  );
}

// The folder pages' tree of the repo's folders, after the TMB plugin's Project Map: a folder's
// subfolders are read when it is opened, and the folder the page shows is the current one.
import { FileDirectoryFillIcon, FileDirectoryOpenFillIcon } from '@primer/octicons-react';
import { useApi } from '../../api/index.ts';
import { rootName, TOP } from './folders.ts';
import { graphQuery, open } from './navigation.tsx';
import { TreeView, TreeViewItem } from './TreeView.tsx';
import type { TreeData } from './types.ts';

type TreeState = {
  repo: string | null;
  current: string;
  expanded: ReadonlySet<string>;
  onToggle: (path: string) => void;
};

const ICON = 'text-(--treeViewItem-leadingVisual-iconColor-rest,var(--fgColor-accent))';

export function FolderTree(state: TreeState) {
  return (
    <TreeView label={`Folders of ${rootName(state.repo)}`}>
      <FolderNode path={TOP} name={rootName(state.repo)} level={1} {...state} />
    </TreeView>
  );
}

function FolderNode({ path, name, level, ...state }: TreeState & { path: string; name: string; level: number }) {
  const isOpen = state.expanded.has(path);
  const Icon = isOpen ? FileDirectoryOpenFillIcon : FileDirectoryFillIcon;
  return (
    <TreeViewItem
      level={level}
      label={name}
      current={state.current === path}
      expanded={isOpen}
      leadingVisual={<Icon size={16} className={ICON} />}
      onSelect={() => open({ dir: path })}
      onToggle={() => state.onToggle(path)}
    >
      <Subfolders path={path} level={level + 1} {...state} />
    </TreeViewItem>
  );
}

function Subfolders({ path, level, ...state }: TreeState & { path: string; level: number }) {
  const q = useApi<TreeData>(`graph/tree?${graphQuery({ path }, state.repo)}`);
  const note = (text: string) => (
    <li role="none" className="py-1 text-xs text-fg-muted" style={{ paddingLeft: `${level * 16 + 4}px` }}>
      {text}
    </li>
  );
  if (q.error) return note(q.error.message);
  if (q.data === undefined) return note('Loading…');
  const dirs = q.data.children.filter((c) => c.kind === 'dir');
  if (dirs.length === 0) return note('No subfolders.');
  return <>{dirs.map((c) => <FolderNode key={c.path} path={c.path} name={c.name} level={level} {...state} />)}</>;
}

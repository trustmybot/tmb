// The folder level of the Code page, after the TMB plugin's Project Map: the repo's folder tree on
// the left, the folder's subfolders and files on the right as a list or a treemap, and below them
// the dependency graph of the repo's files.
import { useState } from 'react';
import { DepGraph } from './DepGraph.tsx';
import { FolderListing } from './FolderListing.tsx';
import { FolderTree } from './FolderTree.tsx';
import { FolderTreemap } from './FolderTreemap.tsx';
import { ancestors, TOP } from './folders.ts';
import { LanguageCounts } from './LanguageCounts.tsx';
import { Breadcrumb, plural } from './navigation.tsx';
import { type Segment, SegmentedControl } from './SegmentedControl.tsx';
import type { TreeData } from './types.ts';

type Layout = 'list' | 'treemap';

const LAYOUTS: readonly Segment<Layout>[] = [
  { value: 'list', label: 'List' },
  { value: 'treemap', label: 'Treemap' },
];

export function FolderLevel({ data, repo }: { data: TreeData; repo: string | null }) {
  const [layout, setLayout] = useState<Layout>('list');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(ancestors(data.path)));
  const [shownPath, setShownPath] = useState(data.path);
  // The page moved to another folder: the tree opens down to it.
  if (shownPath !== data.path) {
    setShownPath(data.path);
    setExpanded((s) => new Set([...s, ...ancestors(data.path)]));
  }
  const toggle = (path: string) =>
    setExpanded((s) => {
      const next = new Set(s);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  return (
    <>
      <Breadcrumb path={data.path} />
      <p className="text-sm text-fg-muted">{plural(data.functions, 'function')} under this folder. Click a folder or a file to open it.</p>
      <div className="grid gap-4 md:grid-cols-[280px_minmax(0,1fr)] [&>*]:min-w-0">
        <nav aria-label="Folder tree" className="overflow-x-auto py-1 pr-1 pl-2">
          <FolderTree repo={repo} current={data.path} expanded={expanded} onToggle={toggle} />
        </nav>
        <div className="space-y-4">
          <SegmentedControl data-tour="folder-view" label="Folder view" segments={LAYOUTS} value={layout} onChange={setLayout} />
          {layout === 'treemap' ? <FolderTreemap data={data} repo={repo} /> : <FolderListing data={data} repo={repo} />}
        </div>
      </div>
      {data.path === TOP && <LanguageCounts counts={data.languages} />}
      <DepGraph repo={repo} />
    </>
  );
}

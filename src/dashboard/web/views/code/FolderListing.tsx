// The folder pages' list of a folder's subfolders and files, after the TMB plugin's Project Map:
// one row each with its files, functions, language and area, and a mark on a file not parsed.
import { FileCodeIcon, FileDirectoryFillIcon } from '@primer/octicons-react';
import { Box, BoxHeader, CounterLabel } from '../../ui/index.ts';
import { rootName, TOP } from './folders.ts';
import { AreaLink, conceptText } from './PassingConcepts.tsx';
import { placeHref, plural } from './navigation.tsx';
import type { TreeChild, TreeData } from './types.ts';

const NONE = '—';
const CELL = 'px-3 py-2 align-middle';
const NUMBER = `${CELL} text-right tabular-nums text-fg-muted`;

/** How many files a folder holds: its subfolders' and its own. */
export const filesIn = (children: TreeChild[]) => children.reduce((n, c) => n + (c.kind === 'dir' ? c.files : 1), 0);

export function FolderListing({ data, repo }: { data: TreeData; repo: string | null }) {
  const purposes = new Map(data.areas.map((a) => [a.name, a.purpose]));
  return (
    <Box className="min-w-0 overflow-hidden">
      <BoxHeader className="flex items-center gap-2 text-sm">
        <span className="min-w-0 flex-1 truncate font-semibold">{data.path === TOP ? rootName(repo) : data.path}</span>
        <span className="flex shrink-0 items-center gap-1 text-xs text-fg-muted">
          <CounterLabel>{filesIn(data.children)}</CounterLabel> files
        </span>
      </BoxHeader>
      {data.children.length === 0 ? (
        <p className="px-4 py-3 text-sm text-fg-muted">This folder holds nothing the graph read.</p>
      ) : (
        <div className="overflow-x-auto">
          <table aria-label="Folder contents" className="w-full table-fixed text-sm">
            <colgroup>
              <col />
              <col className="w-20" />
              <col className="w-24" />
              <col className="w-32" />
              <col className="w-52" />
            </colgroup>
            <thead className="text-left text-xs text-fg-muted">
              <tr>
                <th className={`${CELL} font-semibold`}>Name</th>
                <th className={`${CELL} text-right font-semibold`}>Files</th>
                <th className={`${CELL} text-right font-semibold`}>Functions</th>
                <th className={`${CELL} font-semibold`}>Language</th>
                <th className={`${CELL} font-semibold`}>Area</th>
              </tr>
            </thead>
            <tbody>
              {data.children.map((c) => (
                <ChildRow key={c.path} child={c} purposes={purposes} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Box>
  );
}

function ChildRow({ child: c, purposes }: { child: TreeChild; purposes: Map<string, string> }) {
  const notParsed = c.kind === 'file' ? c.notParsed : null;
  return (
    <tr data-path={c.path} className="border-t border-(--borderColor-muted) tmb-row-hover">
      <td className={CELL}>
        <span className="flex min-w-0 items-center gap-2">
          {c.kind === 'dir' ? (
            <FileDirectoryFillIcon size={16} className="shrink-0 text-(--treeViewItem-leadingVisual-iconColor-rest)" aria-hidden="true" />
          ) : (
            <FileCodeIcon size={16} className="shrink-0 text-fg-muted" aria-hidden="true" />
          )}
          <a className="min-w-0 truncate text-fg hover:underline hover:decoration-(--tmb-teal)" href={c.kind === 'dir' ? placeHref({ dir: c.path }) : placeHref({ file: c.path })} title={c.path}>
            {c.name}
          </a>
          {notParsed !== null && (
            <span data-not-parsed className="tmb-tinted tmb-tone-bad shrink-0 rounded-chip px-1.5 text-xs text-fg" title={notParsed}>
              not parsed
            </span>
          )}
        </span>
      </td>
      <td className={NUMBER}>{c.kind === 'dir' ? c.files : NONE}</td>
      <td className={NUMBER} data-functions={c.functions} title={plural(c.functions, 'function')}>
        {c.functions}
      </td>
      <td className={`${CELL} truncate text-fg-muted`}>{c.kind === 'file' && c.lang !== null ? c.lang : NONE}</td>
      <td className={`${CELL} text-fg-muted`} data-area={c.area ?? undefined}>
        <span className="flex min-w-0 items-baseline gap-2">
          {c.area === null ? NONE : <AreaLink name={c.area} title={[c.area, purposes.get(c.area)].filter(Boolean).join(': ')} className="min-w-0 truncate" />}
          {c.kind === 'file' && c.concepts.length > 0 && (
            <span data-concept-count className="shrink-0 text-xs" title={c.concepts.map(conceptText).join('\n')}>
              {plural(c.concepts.length, 'concept')}
            </span>
          )}
        </span>
      </td>
    </tr>
  );
}

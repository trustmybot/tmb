// The folder level of the Code page: a folder's parts, their areas and the edges between them.
import { useMemo } from 'react';
import type { ElementDefinition } from 'cytoscape';
import { FileCodeIcon, FileDirectoryIcon } from '@primer/octicons-react';
import { AREA_TINTS, GraphCanvas } from './GraphCanvas.tsx';
import { LanguageCounts } from './LanguageCounts.tsx';
import { COSE, width } from './layout.ts';
import { Breadcrumb, LINK, open, placeHref, plural } from './navigation.tsx';
import type { TreeData } from './types.ts';

/** An area's box on the canvas; its id cannot be a path, which never starts with a colon. */
const areaNode = (name: string) => `:area:${name}`;

export function FolderLevel({ data }: { data: TreeData }) {
  const elements = useMemo<ElementDefinition[]>(
    () => [
      // Each area is a tinted box around the children whose main area it is.
      ...data.areas.map((a, i) => ({ data: { id: areaNode(a.name), kind: 'area', tint: i % AREA_TINTS, label: a.status === 'ok' ? a.name : `${a.name} (${a.status})` } })),
      ...data.children.map((c) => ({
        data: {
          id: c.path,
          kind: c.kind,
          ...(c.area === null ? {} : { parent: areaNode(c.area) }),
          label: c.kind === 'dir' ? `${c.name}/\n${plural(c.functions, 'function')}` : `${c.name}\n${c.notParsed ? 'not parsed' : plural(c.functions, 'function')}`,
          notParsed: c.kind === 'file' && c.notParsed !== null,
        },
      })),
      ...data.edges.map((l) => ({ data: { id: `${l.from}→${l.to}`, source: l.from, target: l.to, kind: l.calls > 0 ? 'calls' : 'imports', width: width(l.calls + l.imports) } })),
    ],
    [data],
  );
  const kinds = new Map(data.children.map((c) => [c.path, c.kind]));
  return (
    <>
      <Breadcrumb path={data.path} />
      <p className="text-sm text-fg-muted">
        {plural(data.functions, 'function')} under this folder. Arrows are proven calls (solid) and imports (dashed) between its parts. Click a folder or a file to open it.
      </p>
      {data.areas.length > 0 && (
        <p className="text-sm text-fg-muted" aria-label="Areas">
          Boxes are the project's areas: {data.areas.map((a) => `${a.name} (${a.purpose})`).join('; ')}.
        </p>
      )}
      <GraphCanvas
        label={`The parts of ${data.path}`}
        elements={elements}
        layout={COSE}
        onTap={(id) => {
          const kind = kinds.get(id);
          if (kind !== undefined) open(kind === 'dir' ? { dir: id } : { file: id });
        }}
      />
      {data.path === '.' && <LanguageCounts counts={data.languages} />}
      <ul aria-label="Folder contents" className="divide-y divide-(--borderColor-muted) rounded-md border border-border-default text-sm">
        {data.children.map((c) => (
          <li key={c.path} className="flex items-center gap-2 px-3 py-1.5">
            {c.kind === 'dir' ? <FileDirectoryIcon size={16} className="text-fg-muted" aria-hidden="true" /> : <FileCodeIcon size={16} className="text-fg-muted" aria-hidden="true" />}
            <a className={LINK} href={c.kind === 'dir' ? placeHref({ dir: c.path }) : placeHref({ file: c.path })}>
              {c.name}
              {c.kind === 'dir' ? '/' : ''}
            </a>
            {c.area !== null && (
              <span className="rounded-full border border-border-default px-1.5 text-xs text-fg-muted" data-area={c.area}>
                {c.area}
              </span>
            )}
            <span className="ml-auto text-fg-muted" data-functions={c.functions}>
              {c.kind === 'file' && c.notParsed ? <span className="text-fg-danger">not parsed: {c.notParsed}</span> : plural(c.functions, 'function')}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

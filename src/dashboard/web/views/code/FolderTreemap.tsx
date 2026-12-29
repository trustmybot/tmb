// The folder pages' treemap of a folder's subfolders and files, sized by their functions, after
// the TMB plugin's Project Map. A click opens a cell's folder or file.
import { useId, useState, type KeyboardEvent } from 'react';
import type { TreeChild, TreeResult } from '../../api/index.ts';
import { Box, BoxHeader, BoxRow, squarify, CHIP_RADIUS } from '../../ui/index.ts';
import { rootName, TOP } from './folders.ts';
import { GRAPH_PALETTE } from './graphStyle.ts';
import { open, plural } from './navigation.tsx';

const WIDTH = 960;
const HEIGHT = 400;
const PAD = 4;
const LINE = 16;
const MIN_LABEL_W = 48;

const nameOf = (c: TreeChild) => (c.kind === 'dir' ? `${c.name}/` : c.name);

/** A folder's cell and a file's: told apart by fill, by outline (dashed for a folder) and by the folder's trailing slash. */
export const CELL_LOOK = {
  dir: { fill: GRAPH_PALETTE.folder, dash: '4 3', legend: 'Folder: tinted, dashed outline, name ends in /' },
  file: { fill: GRAPH_PALETTE.file, dash: undefined, legend: 'File: plain, solid outline' },
} as const;

export const cellDetail = (c: TreeChild) => [c.path, plural(c.functions, 'function'), ...(c.kind === 'dir' ? [plural(c.files, 'file')] : [])].join('\n');

export function FolderTreemap({ data, repo }: { data: TreeResult; repo: string | null }) {
  const [hovered, setHovered] = useState<TreeChild | null>(null);
  const clip = `treemap-${useId().replace(/[^\w-]/g, '')}`;
  const title = data.path === TOP ? rootName(repo) : data.path;
  const shown = hovered !== null && data.children.some((c) => c.path === hovered.path) ? hovered : null;
  return (
    <Box hoverHighlight={false} className="min-w-0 overflow-hidden">
      <BoxHeader className="text-sm font-semibold break-all">{title}</BoxHeader>
      {!data.children.some((c) => c.functions > 0) ? (
        <BoxRow className="text-sm text-fg-muted">Nothing in this folder holds a function.</BoxRow>
      ) : (
        <>
          <BoxRow>
            <TreemapChart items={data.children} title={title} clip={clip} onHover={setHovered} />
          </BoxRow>
          <BoxRow className="flex flex-wrap gap-x-5 gap-y-1 py-2 text-xs text-fg-muted">
            <ul aria-label="Cell kinds" className="m-0 contents list-none p-0">
              {Object.entries(CELL_LOOK).map(([kind, look]) => (
                <li key={kind} data-cell-kind={kind} className="inline-flex items-center gap-1.5">
                  <svg aria-hidden="true" viewBox="0 0 25 17" className="h-4 w-[25px]">
                    <rect x="0.5" y="0.5" width="24" height="16" rx={CHIP_RADIUS} fill={look.fill} stroke={GRAPH_PALETTE.line} strokeDasharray={look.dash} />
                  </svg>
                  {look.legend}
                </li>
              ))}
            </ul>
          </BoxRow>
          <BoxRow aria-live="polite" className="min-h-10 py-2 text-xs whitespace-pre-line text-fg-muted">
            {shown ? cellDetail(shown) : 'Hover or focus a cell for details; click to open it.'}
          </BoxRow>
        </>
      )}
    </Box>
  );
}

function TreemapChart({ items, title, clip, onHover }: { items: TreeChild[]; title: string; clip: string; onHover: (c: TreeChild | null) => void }) {
  const cells = squarify(
    items.map((child) => ({ child, value: child.functions })),
    { x: 0, y: 0, w: WIDTH, h: HEIGHT },
  );
  return (
    <svg role="group" aria-label={`Treemap of ${title} by functions`} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="block h-auto w-full" onMouseLeave={() => onHover(null)}>
      {cells.map(({ item: { child }, x, y, w, h }, i) => {
        const select = () => open(child.kind === 'dir' ? { dir: child.path } : { file: child.path });
        const onKeyDown = (e: KeyboardEvent) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          select();
        };
        const room = Math.floor((h - PAD) / LINE);
        const labels = w >= MIN_LABEL_W ? [nameOf(child), plural(child.functions, 'function')].slice(0, room) : [];
        const look = CELL_LOOK[child.kind];
        return (
          <g
            key={child.path}
            role="button"
            tabIndex={0}
            aria-label={cellDetail(child).replaceAll('\n', ', ')}
            data-path={child.path}
            className="cursor-pointer outline-none [&:focus-visible>rect]:stroke-(--focus-outline-color) [&:focus-visible>rect]:stroke-2"
            onClick={select}
            onKeyDown={onKeyDown}
            onMouseEnter={() => onHover(child)}
            onFocus={() => onHover(child)}
          >
            <title>{cellDetail(child)}</title>
            <clipPath id={`${clip}-${i}`}>
              <rect x={x + 1} y={y + 1} width={Math.max(w - PAD, 0)} height={Math.max(h - 2, 0)} />
            </clipPath>
            <rect
              x={x + 1}
              y={y + 1}
              width={Math.max(w - 2, 0)}
              height={Math.max(h - 2, 0)}
              rx={CHIP_RADIUS}
              fill={look.fill}
              stroke={GRAPH_PALETTE.line}
              strokeDasharray={look.dash}
              className="hover:opacity-80"
            />
            {labels.length > 0 && (
              <text x={x + PAD + 2} y={y + PAD} fontSize={12} fill={GRAPH_PALETTE.text} clipPath={`url(#${clip}-${i})`} className="pointer-events-none">
                {labels.map((line, j) => (
                  <tspan key={j} x={x + PAD + 2} dy={LINE} fontWeight={j === 0 ? 600 : undefined} fill={j === 1 ? GRAPH_PALETTE.muted : undefined}>
                    {line}
                  </tspan>
                ))}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

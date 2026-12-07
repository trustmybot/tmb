// The folder pages' treemap of a folder's subfolders and files, sized by their functions, after
// the TMB plugin's Project Map. A click opens a cell's folder or file.
import { useId, useState, type KeyboardEvent } from 'react';
import { Box, BoxHeader, BoxRow } from '../../ui/index.ts';
import { rootName, TOP } from './folders.ts';
import { open, plural } from './navigation.tsx';
import { squarify } from './treemap.ts';
import type { TreeChild, TreeData } from './types.ts';

const WIDTH = 960;
const HEIGHT = 400;
const PAD = 4;
const LINE = 16;
const MIN_LABEL_W = 48;

const nameOf = (c: TreeChild) => (c.kind === 'dir' ? `${c.name}/` : c.name);

export const cellDetail = (c: TreeChild) => [c.path, plural(c.functions, 'function'), ...(c.kind === 'dir' ? [plural(c.files, 'file')] : [])].join('\n');

export function FolderTreemap({ data, repo }: { data: TreeData; repo: string | null }) {
  const [hovered, setHovered] = useState<TreeChild | null>(null);
  const clip = `treemap-${useId().replace(/[^\w-]/g, '')}`;
  const title = data.path === TOP ? rootName(repo) : data.path;
  const shown = hovered !== null && data.children.some((c) => c.path === hovered.path) ? hovered : null;
  return (
    <Box className="min-w-0 overflow-hidden">
      <BoxHeader className="text-sm font-semibold break-all">{title}</BoxHeader>
      {!data.children.some((c) => c.functions > 0) ? (
        <BoxRow className="text-sm text-fg-muted">Nothing in this folder holds a function.</BoxRow>
      ) : (
        <>
          <BoxRow>
            <TreemapChart items={data.children} title={title} clip={clip} onHover={setHovered} />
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
        const dir = child.kind === 'dir';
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
              rx={3}
              fill={dir ? 'var(--bgColor-accent-muted)' : 'var(--bgColor-muted)'}
              stroke="var(--borderColor-default)"
              className="hover:opacity-80"
            />
            {labels.length > 0 && (
              <text x={x + PAD + 2} y={y + PAD} fontSize={12} fill="var(--fgColor-default)" clipPath={`url(#${clip}-${i})`} className="pointer-events-none">
                {labels.map((line, j) => (
                  <tspan key={j} x={x + PAD + 2} dy={LINE} fontWeight={j === 0 ? 600 : undefined} fill={j === 1 ? 'var(--fgColor-muted)' : undefined}>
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

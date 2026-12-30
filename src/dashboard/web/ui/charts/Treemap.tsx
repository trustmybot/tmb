// A whole split into tiles, each as large as its value and named on itself, so tiles need no pattern.
// A tile that stands apart from the others has a dashed outline and no fill; the tiles too small for
// their name are named in a list under the chart.
import { motion } from 'motion/react';
import { useId } from 'react';
import { ChartFrame, ChartSvg, ChartTip, fitText, LABEL_CLASS, Mark, textWidth, useGrowOnce, useTip } from './parts.tsx';
import { BAR_GROW_MS, BAR_STAGGER_MS, CHIP_RADIUS, defaultFormat, MAX_LEGEND_ENTRIES, svgId, SMALL } from './series.ts';
import { useSpareHeight } from './spareHeight.ts';
import { squarify } from './squarify.ts';

const HEIGHT = 320;
const GAP = 2;
const PAD = 6;
const LINE = 15;
const MIN_NAME_CHARS = 5;
const APART_DASH = '4 3';

export interface TreemapTile {
  key: string;
  label: string;
  value: number;
  /** What the value rests on, added to the tooltip, such as "on 12 runs". */
  basis?: string;
  /** Not one of the named parts, such as what has no name. */
  apart?: boolean;
  href?: string;
  onOpen?: () => void;
}

export interface TreemapProps {
  /** The chart's finding in words, read as its label. */
  label: string;
  tiles: readonly TreemapTile[];
  /** What a tile with a dashed outline is. */
  apartLabel?: string;
  format?: (value: number) => string;
  /** The value in the tooltip and a tile's label; `format` when left out. */
  tipFormat?: (value: number) => string;
}

const TILE = { fill: 'var(--tmb-chart-heat-2)', stroke: 'var(--tmb-chart-axis)' };
const APART = { fill: 'transparent', stroke: 'var(--tmb-chart-label)', strokeDasharray: APART_DASH };

/** The lines a tile of this size has room for: its name, cut only when enough of it stays, then its value. */
export function tileLines(name: string, value: string, width: number, height: number): string[] {
  const room = width - 2 * PAD;
  const shown = fitText(name, room);
  if (height < LINE + PAD || (shown !== name && shown.length < MIN_NAME_CHARS)) return [];
  return height >= 2 * LINE + PAD && textWidth(value) <= room ? [shown, value] : [shown];
}

function Plot({ label, tiles, apartLabel, format = defaultFormat, tipFormat = format, width }: TreemapProps & { width: number }) {
  const clip = svgId(useId());
  const grow = useGrowOnce();
  const { tip, show, hide } = useTip();
  const grown = useSpareHeight();
  const height = HEIGHT + grown;
  const cells = squarify(tiles, { x: 0, y: 0, w: width, h: height }).map((cell) => ({ ...cell, lines: tileLines(cell.item.label, format(cell.value), cell.w - GAP, cell.h - GAP) }));
  const unnamed = cells.filter((cell) => cell.lines.length === 0).map((cell) => cell.item);
  const hasApart = apartLabel !== undefined && cells.some((cell) => cell.item.apart);

  return (
    <div className="space-y-2">
      <div className="relative">
        <ChartSvg label={label} width={width} height={height} grown={grown} focusable={cells.length > 0}>
          {cells.map(({ item, x, y, w, h, lines }, i) => {
            const box = { x: x + GAP / 2, y: y + GAP / 2, width: Math.max(w - GAP, 0), height: Math.max(h - GAP, 0) };
            return (
              <motion.g key={item.key} data-tile={item.key} initial={grow ? { scale: SMALL } : false} animate={{ scale: 1 }} transition={{ duration: BAR_GROW_MS / 1000, delay: (i * BAR_STAGGER_MS) / 1000, ease: 'easeOut' }}>
                <Mark
                  words={`${item.label}: ${tipFormat(item.value)}${item.basis ? `, ${item.basis}` : ''}`}
                  href={item.href}
                  onOpen={item.onOpen}
                  tip={{ x: Math.min(Math.max(x + w / 2, width / 4), (3 * width) / 4), y: y + Math.min(h / 2, LINE) }}
                  onShow={show}
                  onHide={hide}
                >
                  <clipPath id={`${clip}-${i}`}>
                    <rect {...box} />
                  </clipPath>
                  <rect {...box} rx={CHIP_RADIUS} style={item.apart ? APART : TILE} />
                  {lines.map((line, j) => (
                    <text key={j} x={box.x + PAD} y={box.y + PAD + LINE * j + 9} clipPath={`url(#${clip}-${i})`} className={`${LABEL_CLASS} pointer-events-none fill-(--tmb-chart-marker)${j === 0 ? ' font-semibold' : ''}`}>
                      {line}
                    </text>
                  ))}
                </Mark>
              </motion.g>
            );
          })}
        </ChartSvg>
        <ChartTip tip={tip} />
      </div>
      {hasApart && (
        <p className="inline-flex items-center gap-1.5 text-xs text-fg-muted" data-apart-key="">
          <svg aria-hidden="true" width={26} height={14} className="shrink-0">
            <rect x={0.75} y={0.75} width={24.5} height={12.5} rx={CHIP_RADIUS} style={APART} />
          </svg>
          {apartLabel}
        </p>
      )}
      {unnamed.length > 0 && (
        <p className="text-xs text-fg-muted tabular-nums" data-unnamed-tiles="">
          Tiles too small for a name: {unnamed.slice(0, MAX_LEGEND_ENTRIES).map((item) => `${item.label} ${format(item.value)}`).join(', ')}
          {unnamed.length > MAX_LEGEND_ENTRIES && ` and ${unnamed.length - MAX_LEGEND_ENTRIES} more, all in the table`}.
        </p>
      )}
    </div>
  );
}

export function Treemap(props: TreemapProps) {
  return <ChartFrame>{(width) => <Plot {...props} width={width} />}</ChartFrame>;
}

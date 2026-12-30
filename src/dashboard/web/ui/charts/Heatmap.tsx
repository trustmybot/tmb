// A grid of two dimensions. Each cell prints its value; its strength is one of a few lightness steps of
// one hue, keyed under the grid, and only repeats what the number says. A cell on few rows has a
// hatched edge, and a pair with no rows is an empty outline.
import { motion } from 'motion/react';
import { useId } from 'react';
import { ChartFrame, ChartSvg, ChartTip, fitText, LABEL_CLASS, Mark, SeriesPatterns, textWidth, useGrowOnce, useTip } from './parts.tsx';
import { BAR_GROW_MS, CHIP_RADIUS, patternId, type SeriesLook, svgId, CELL_GAP, LINE_HEIGHT, SMALL } from './series.ts';
import { useSpareHeight } from './spareHeight.ts';

/** The lightness steps, from the least to the most. */
export const STEP_FILLS = ['var(--tmb-chart-heat-1)', 'var(--tmb-chart-heat-2)', 'var(--tmb-chart-heat-3)', 'var(--tmb-chart-heat-4)', 'var(--tmb-chart-heat-5)'] as const;
const FEW_LOOK: SeriesLook = { key: 'few', label: 'few', pattern: 'hatch', colour: 'var(--tmb-chart-label)' };
const CELL_HEIGHT = 40;
/** A cell's height in a card with height to spare. */
const LARGEST_CELL_HEIGHT = 96;
const HEAD = 20;
const FEW_EDGE = 5;
/** Under this width a row's name stands over its cells instead of beside them. */
const WIDE_FROM = 480;
const NAME_WIDTH = 150;

export interface HeatmapAxisItem {
  key: string;
  label: string;
}

export interface HeatmapCell {
  row: string;
  column: string;
  /** The cell's value as it is printed, and `short` where that does not fit. */
  text: string;
  short?: string;
  /** A second line where it fits, such as "12 runs". */
  note?: string;
  /** The value and what it rests on, for the tooltip and the cell's label. */
  detail: string;
  /** The cell's strength, from 1; null for a value that has none, such as one not measured. */
  step: number | null;
  few?: boolean;
}

export interface HeatmapProps {
  /** The chart's finding in words, read as its label. */
  label: string;
  rows: readonly HeatmapAxisItem[];
  columns: readonly HeatmapAxisItem[];
  /** A pair of row and column left out is empty. */
  cells: readonly HeatmapCell[];
  /** What each step stands for, least first; null for one no value can fall in. */
  stepLabels: readonly (string | null)[];
  /** What a cell with a hatched edge is. */
  fewLabel: string;
}

const FitText = ({ text, width, x, y, className = '', middle = false }: { text: string; width: number; x: number; y: number; className?: string; middle?: boolean }) => {
  const shown = fitText(text, width);
  return (
    <text x={x} y={y} textAnchor={middle ? 'middle' : undefined} className={`${LABEL_CLASS} ${className}`}>
      {shown !== text && <title>{text}</title>}
      {shown}
    </text>
  );
};

export function StepKey({ stepLabels, fewLabel }: { stepLabels: readonly (string | null)[]; fewLabel?: string }) {
  const prefix = svgId(useId());
  return (
    <ul aria-label="Colour scale" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted tabular-nums">
      {stepLabels.map(
        (words, i) =>
          words !== null && (
            <li key={i} data-step={i + 1} className="inline-flex items-center gap-1.5">
              <svg aria-hidden="true" width={26} height={14} className="shrink-0">
                <rect x={0.75} y={0.75} width={24.5} height={12.5} rx={CHIP_RADIUS} style={{ fill: STEP_FILLS[i], stroke: 'var(--tmb-chart-axis)' }} />
              </svg>
              {words}
            </li>
          ),
      )}
      {fewLabel !== undefined && (
        <li data-few-key="" className="inline-flex items-center gap-1.5">
          <svg aria-hidden="true" width={26} height={FEW_EDGE} className="shrink-0">
            <SeriesPatterns prefix={prefix} looks={[FEW_LOOK]} />
            <rect width={26} height={FEW_EDGE} style={{ fill: `url(#${patternId(prefix, 0)})` }} />
          </svg>
          {fewLabel}
        </li>
      )}
    </ul>
  );
}

function Plot({ label, rows, columns, cells, stepLabels, fewLabel, width }: HeatmapProps & { width: number }) {
  const prefix = svgId(useId());
  const grow = useGrowOnce();
  const { tip, show, hide } = useTip();
  const wide = width >= WIDE_FROM;
  const left = wide ? NAME_WIDTH : 0;
  const nameLine = wide ? 0 : HEAD;
  const spare = useSpareHeight();
  const taller = Math.min(LARGEST_CELL_HEIGHT - CELL_HEIGHT, Math.floor(spare / Math.max(1, rows.length)));
  const cellHeight = CELL_HEIGHT + taller;
  const rowHeight = nameLine + cellHeight + CELL_GAP;
  const height = HEAD + rows.length * rowHeight;
  const cellWidth = (width - left) / Math.max(1, columns.length) - CELL_GAP;
  const xOf = (column: number) => left + column * (cellWidth + CELL_GAP);
  const cellAt = new Map(cells.map((cell) => [JSON.stringify([cell.row, cell.column]), cell]));

  return (
    <div className="space-y-2">
      <div className="relative">
        <ChartSvg label={label} width={width} height={height} grown={rows.length * taller} focusable={cells.length > 0}>
          <SeriesPatterns prefix={prefix} looks={[FEW_LOOK]} />
          {columns.map((column, c) => (
            <FitText key={column.key} text={column.label} width={cellWidth} x={xOf(c) + cellWidth / 2} y={12} middle className="fill-(--tmb-chart-marker)" />
          ))}
          {rows.map((row, r) => {
            const top = HEAD + r * rowHeight;
            const cellTop = top + nameLine;
            return (
              <g key={row.key} data-heat-row={row.key}>
                <FitText text={row.label} width={wide ? NAME_WIDTH - CELL_GAP : width} x={0} y={wide ? cellTop + cellHeight / 2 + 4 : top + 14} className="fill-(--tmb-chart-marker)" />
                {columns.map((column, c) => {
                  const cell = cellAt.get(JSON.stringify([row.key, column.key]));
                  const box = { x: xOf(c), y: cellTop, width: cellWidth, height: cellHeight };
                  if (cell === undefined) return <rect key={column.key} data-empty-cell="" {...box} rx={CHIP_RADIUS} style={{ fill: 'none', stroke: 'var(--tmb-chart-grid)' }} />;
                  const middle = box.x + cellWidth / 2;
                  const noted = cell.note !== undefined && textWidth(cell.note) <= cellWidth;
                  const value = textWidth(cell.text) <= cellWidth ? cell.text : (cell.short ?? cell.text);
                  return (
                    <motion.g key={column.key} data-cell="" initial={grow ? { scale: SMALL } : false} animate={{ scale: 1 }} transition={{ duration: BAR_GROW_MS / 1000, ease: 'easeOut' }}>
                      <Mark words={`${row.label}, ${column.label}: ${cell.detail}`} tip={{ x: Math.min(Math.max(middle, width / 4), (3 * width) / 4), y: cellTop }} onShow={show} onHide={hide}>
                        <rect {...box} rx={CHIP_RADIUS} style={{ fill: cell.step === null ? 'transparent' : STEP_FILLS[cell.step - 1], stroke: 'var(--tmb-chart-axis)' }} />
                        {cell.few && <rect data-few="" x={box.x + CHIP_RADIUS} y={cellTop + cellHeight - FEW_EDGE} width={Math.max(cellWidth - 2 * CHIP_RADIUS, 0)} height={FEW_EDGE - 1} className="pointer-events-none" style={{ fill: `url(#${patternId(prefix, 0)})` }} />}
                        <text x={middle} y={cellTop + taller / 2 + (noted ? 15 : 22)} textAnchor="middle" className={`${LABEL_CLASS} pointer-events-none fill-(--tmb-chart-marker) font-semibold`}>
                          {value}
                        </text>
                        {noted && (
                          <text x={middle} y={cellTop + taller / 2 + 15 + LINE_HEIGHT} textAnchor="middle" className={`${LABEL_CLASS} pointer-events-none fill-(--tmb-chart-marker)`}>
                            {cell.note}
                          </text>
                        )}
                      </Mark>
                    </motion.g>
                  );
                })}
              </g>
            );
          })}
        </ChartSvg>
        <ChartTip tip={tip} />
      </div>
      <StepKey stepLabels={stepLabels} fewLabel={cells.some((cell) => cell.few) ? fewLabel : undefined} />
    </div>
  );
}

export function Heatmap(props: HeatmapProps) {
  return <ChartFrame>{(width) => <Plot {...props} width={width} />}</ChartFrame>;
}

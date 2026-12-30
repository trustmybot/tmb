// Days as squares, a column per week from Monday, more weeks than fit going on in another strip below. A
// square's strength is one of the heat map's lightness steps and only repeats its count, which stands
// in it where it fits and in its tooltip always. A day not measured is a dashed outline.
import { motion } from 'motion/react';
import { STEP_FILLS, StepKey } from './Heatmap.tsx';
import { ChartFrame, ChartSvg, ChartTip, LABEL_CLASS, Mark, textWidth, useArrowKeys, useGrowOnce, useTip } from './parts.tsx';
import { BAR_GROW_MS, CHIP_RADIUS, CELL_GAP, SMALL } from './series.ts';
import { useSpareHeight } from './spareHeight.ts';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const NAME_WIDTH = 30;
const HEAD = 18;
const SMALLEST = 20;
const LARGEST = 34;
/** A square's side in a card with height to spare. */
const LARGEST_GROWN = 72;
const STRIP_GAP = 12;

export interface CalendarHeatmapDay {
  /** The day, YYYY-MM-DD. */
  day: string;
  /** The day as a column's head names it, such as "Dec 21". */
  label: string;
  /** The day's count as it is printed; null for a day not measured. */
  text: string | null;
  /** The day and its count in words, for the tooltip and the square's label. */
  detail: string;
  /** The square's strength, from 1; null for a count that has none, such as 0. */
  step: number | null;
}

export interface CalendarHeatmapProps {
  /** The chart's finding in words, read as its label. */
  label: string;
  /** Consecutive days, oldest first. */
  days: readonly CalendarHeatmapDay[];
  /** What each step stands for, least first; null for one no count can fall in. */
  stepLabels: readonly (string | null)[];
}

const weekdayOf = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % DAYS.length;

function Plot({ label, days, stepLabels, width }: CalendarHeatmapProps & { width: number }) {
  const grow = useGrowOnce();
  const { tip, show, hide } = useTip();
  const { marks, current, reach, onKeyDown } = useArrowKeys(days.length, days.length - 1);
  const lead = days.length === 0 ? 0 : weekdayOf(days[0]!.day);
  const weeks = Math.ceil((lead + days.length) / DAYS.length);
  const room = width - NAME_WIDTH;
  const perStrip = Math.max(1, Math.min(weeks, Math.floor(room / (SMALLEST + CELL_GAP))));
  const strips = Math.ceil(weeks / perStrip);
  const spare = useSpareHeight();
  const fitting = room / perStrip - CELL_GAP;
  const usualSize = Math.min(LARGEST, fitting);
  const size = Math.min(LARGEST_GROWN, fitting, usualSize + spare / (DAYS.length * Math.max(1, strips)));
  const stripHeight = HEAD + DAYS.length * (size + CELL_GAP);
  const place = (i: number) => {
    const week = Math.floor((lead + i) / DAYS.length);
    const strip = Math.floor(week / perStrip);
    return { x: NAME_WIDTH + (week % perStrip) * (size + CELL_GAP), top: strip * (stripHeight + STRIP_GAP), row: (lead + i) % DAYS.length };
  };
  const headEvery = Math.ceil((textWidth('Dec 30') + CELL_GAP) / (size + CELL_GAP));

  return (
    <div className="space-y-2">
      <div className="relative">
        <ChartSvg label={label} width={width} height={strips * stripHeight + (strips - 1) * STRIP_GAP} grown={strips * DAYS.length * (size - usualSize)} focusable={days.length > 0}>
          {Array.from({ length: strips }, (_, strip) =>
            DAYS.map((name, row) => (
              <text key={`${strip} ${name}`} x={0} y={strip * (stripHeight + STRIP_GAP) + HEAD + row * (size + CELL_GAP) + size / 2 + 4} className={LABEL_CLASS}>
                {name}
              </text>
            )),
          )}
          <g ref={marks} onKeyDown={onKeyDown}>
            {days.map((day, i) => {
              const { x, top, row } = place(i);
              const y = top + HEAD + row * (size + CELL_GAP);
              const column = Math.floor((lead + i) / DAYS.length) % perStrip;
              const heads = (row === 0 || i === 0) && column % headEvery === 0;
              return (
                <g key={day.day} data-heatmap-day={day.day} onFocus={() => reach(i)}>
                  {heads && (
                    <text x={x} y={top + 11} className={LABEL_CLASS}>
                      {day.label}
                    </text>
                  )}
                  <motion.g initial={grow ? { scale: SMALL } : false} animate={{ scale: 1 }} transition={{ duration: BAR_GROW_MS / 1000, ease: 'easeOut' }}>
                    <Mark words={day.detail} tabIndex={i === current ? 0 : -1} tip={{ x: Math.min(Math.max(x + size / 2, width / 4), (3 * width) / 4), y }} onShow={show} onHide={hide}>
                      <rect
                        x={x}
                        y={y}
                        width={size}
                        height={size}
                        rx={CHIP_RADIUS}
                        strokeDasharray={day.text === null ? '2 2' : undefined}
                        style={{ fill: day.step === null ? 'transparent' : STEP_FILLS[day.step - 1], stroke: 'var(--tmb-chart-axis)' }}
                      />
                      {day.text !== null && textWidth(day.text) + 2 <= size && (
                        <text x={x + size / 2} y={y + size / 2 + 4} textAnchor="middle" className={`${LABEL_CLASS} pointer-events-none fill-(--tmb-chart-marker) ${day.step === null ? '' : 'font-semibold'}`}>
                          {day.text}
                        </text>
                      )}
                    </Mark>
                  </motion.g>
                </g>
              );
            })}
          </g>
        </ChartSvg>
        <ChartTip tip={tip} />
      </div>
      <StepKey stepLabels={stepLabels} />
      {days.some((day) => day.text === null) && <p className="text-xs text-fg-muted">A dashed outline is a day not measured.</p>}
    </div>
  );
}

export function CalendarHeatmap(props: CalendarHeatmapProps) {
  return <ChartFrame>{(width) => <Plot {...props} width={width} />}</ChartFrame>;
}

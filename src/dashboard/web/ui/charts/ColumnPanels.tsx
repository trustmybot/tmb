// Column charts one above another over the same categories, for measures of different units: each has a
// title and a value axis of its own, and their columns line up, so that no chart needs two value axes.
import { axisRoomOf, ColumnChart, type ColumnChartProps } from './ColumnChart.tsx';

const PANEL_HEIGHT = 150;

export interface ColumnPanel extends Omit<ColumnChartProps, 'height' | 'axisRoom'> {
  key: string;
  /** The measure and its unit, written above its columns. */
  title: string;
}

export function ColumnPanels({ panels }: { panels: readonly ColumnPanel[] }) {
  const axisRoom = Math.max(...panels.map((panel) => axisRoomOf({ ...panel, height: PANEL_HEIGHT })));
  return (
    <div className="space-y-3">
      {panels.map(({ key, title, ...chart }) => (
        <section key={key} data-column-panel={key} className="min-w-0 space-y-1">
          <h4 className="text-xs font-semibold text-fg">{title}</h4>
          <ColumnChart {...chart} height={PANEL_HEIGHT} axisRoom={axisRoom} />
        </section>
      ))}
    </div>
  );
}

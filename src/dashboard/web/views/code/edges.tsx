// How the graph's links are drawn with an arrow: the arrow heads, the width by weight and the legend of
// the dash patterns, for the file graph and the area map.
import { EDGE, EDGE_HI, MUTED } from './graphStyle.ts';

/** A link's width by the number of calls and imports it stands for. */
export const edgeWidth = (weight: number) => (1 + Math.min(1.2, Math.log10(Math.max(1, weight)) * 0.6)).toFixed(2);

/** The arrow heads `id`, and `id`-hi for a highlighted link. */
export function ArrowMarkers({ id }: { id: string }) {
  return (
    <defs>
      <marker id={id} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" markerUnits="userSpaceOnUse" orient="auto">
        <path d="M1 1L7 4L1 7" fill="none" strokeWidth="1.3" className={EDGE} />
      </marker>
      <marker id={`${id}-hi`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" markerUnits="userSpaceOnUse" orient="auto">
        <path d="M1 1L7 4L1 7" fill="none" strokeWidth="1.4" className={EDGE_HI} />
      </marker>
    </defs>
  );
}

const isDotted = (dash: string) => dash.startsWith('1.5 ');

export function EdgeLegend({ entries }: { entries: readonly { dash: string; label: string }[] }) {
  return (
    <div className={`flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs lg:ml-auto ${MUTED}`} aria-label="Edge kinds">
      {entries.map(({ label, dash }) => (
        <span key={label}>
          <svg viewBox="0 0 26 8" className="mr-[5px] inline h-2 w-[26px] align-middle">
            <path d="M0 4h26" stroke="currentColor" strokeDasharray={dash || undefined} strokeLinecap={isDotted(dash) ? 'round' : undefined} />
          </svg>
          {label}
        </span>
      ))}
    </div>
  );
}

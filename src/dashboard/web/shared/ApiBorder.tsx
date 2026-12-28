// The mark of the API on a chip: a dashed border in place of its solid one. The dashes, not their colour, are the mark.

type Shape = { side: number; radius: number; stroke: number; dashes: number };

const DASH = 0.42;

/** The corner of the border's middle line, half a stroke inside the chip's own corner, so that the dashes follow it. */
const insetRadius = ({ radius, stroke }: Shape): number => radius - stroke / 2;

/** How far a dash's start lies from the rectangle's, in dash periods, so that a dash is centred on each side. */
function dashOffset(shape: Shape): number {
  const { side, stroke, dashes } = shape;
  const corner = insetRadius(shape);
  const straight = side - stroke - 2 * corner;
  const perimeter = 4 * straight + 2 * Math.PI * corner;
  return DASH / 2 - (dashes * straight) / 2 / perimeter;
}

/** Drawn over a chip of `side` px, within its size, and scaled with it where the page's rem is not 16 px. `dashes` is a multiple of four, one centred on each side. */
export function ApiBorder(shape: Shape) {
  const { side, stroke, dashes } = shape;
  return (
    <svg data-api-border="" viewBox={`0 0 ${side} ${side}`} fill="none" aria-hidden="true" focusable="false" className="pointer-events-none absolute -inset-px size-[calc(100%+2px)] max-w-none">
      <rect
        x={stroke / 2}
        y={stroke / 2}
        width={side - stroke}
        height={side - stroke}
        rx={insetRadius(shape)}
        pathLength={dashes}
        stroke="var(--tmb-teal)"
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeDasharray={`${DASH} ${1 - DASH}`}
        strokeDashoffset={dashOffset(shape).toFixed(3)}
      />
    </svg>
  );
}

// The mark of the API on a chip: a dashed border in place of its solid one. The dashes, not their colour, are the mark.

type Shape = { side: number; radius: number; stroke: number; dashes: number };

const DASH = 0.42;

/** How far a dash's start lies from the rectangle's, in dash periods, so that a dash is centred on each side. */
function dashOffset({ side, radius, stroke, dashes }: Shape): number {
  const corner = radius - stroke / 2;
  const straight = side - stroke - 2 * corner;
  const perimeter = 4 * straight + 2 * Math.PI * corner;
  return DASH / 2 - (dashes * straight) / 2 / perimeter;
}

/** Drawn over a chip of `side` px, within its size, and scaled with it where the page's rem is not 16 px. `dashes` is a multiple of four, one centred on each side. */
export function ApiBorder(shape: Shape) {
  const { side, radius, stroke, dashes } = shape;
  return (
    <svg data-api-border="" viewBox={`0 0 ${side} ${side}`} fill="none" aria-hidden="true" focusable="false" className="pointer-events-none absolute -inset-px size-[calc(100%+2px)] max-w-none">
      <rect
        x={stroke / 2}
        y={stroke / 2}
        width={side - stroke}
        height={side - stroke}
        rx={radius - stroke / 2}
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

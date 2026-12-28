// The mark of a local model on a chip: a small computer over its bottom right corner. The computer, not its colour, is the mark.

const LINE = 1.5;
const GAP = 1.5;

const Laptop = ({ colour, strokeWidth, screen = 'none' }: { colour: string; strokeWidth: number; screen?: string }) => (
  <g stroke={colour} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 3h7v5H4z" fill={screen} />
    <path d="M2.5 10.75h10" />
  </g>
);

/** `width` in px; the outline in the page's surface keeps the computer clear of the chip. */
export const LocalMark = ({ width, className }: { width: number; className: string }) => (
  <svg data-local-mark="" viewBox="0 0 15 13" width={width} fill="none" aria-hidden="true" focusable="false" className={`pointer-events-none absolute max-w-none ${className}`}>
    <Laptop colour="var(--tmb-popover)" strokeWidth={LINE + 2 * GAP} screen="var(--tmb-popover)" />
    <Laptop colour="var(--tmb-teal)" strokeWidth={LINE} />
  </svg>
);

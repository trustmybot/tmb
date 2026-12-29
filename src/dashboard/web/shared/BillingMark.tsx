// The mark of a chip's billing: a small drawing over its bottom right corner, a cloud for the API and a computer for a local model.
// The shape, not its colour, is the mark.
import type { ComponentProps, ReactNode } from 'react';

type Place = { width: number; className: string };
type Shape = (fill: string) => ReactNode;

const LINE = 1.5;
const GAP = 1.5;
const SURFACE = 'var(--tmb-popover)';

const cloud: Shape = (fill) => <path d="M4.5 10.5h6.2a2.4 2.4 0 0 0 .3-4.78A3.6 3.6 0 0 0 4.2 5.2A2.7 2.7 0 0 0 4.5 10.5z" fill={fill} />;

const computer: Shape = (fill) => (
  <>
    <path d="M4 3h7v5H4z" fill={fill} />
    <path d="M2.5 10.75h10" />
  </>
);

const Layer = ({ shape, colour, strokeWidth, fill = 'none' }: { shape: Shape; colour: string; strokeWidth: number; fill?: string }) => (
  <g stroke={colour} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
    {shape(fill)}
  </g>
);

/** `width` in px; the outline in the page's surface keeps the shape clear of the chip. */
const BillingMark = ({ shape, width, className, ...svg }: { shape: Shape } & Place & ComponentProps<'svg'>) => (
  <svg {...svg} viewBox="0 0 15 13" width={width} fill="none" aria-hidden="true" focusable="false" className={`pointer-events-none absolute max-w-none ${className}`}>
    <Layer shape={shape} colour={SURFACE} strokeWidth={LINE + 2 * GAP} fill={SURFACE} />
    <Layer shape={shape} colour="var(--tmb-teal)" strokeWidth={LINE} />
  </svg>
);

export const ApiMark = (place: Place) => <BillingMark data-api-mark="" shape={cloud} {...place} />;
export const LocalMark = (place: Place) => <BillingMark data-local-mark="" shape={computer} {...place} />;

/** The same drawing on its own, as an icon beside a billing's name. */
const BillingIcon = ({ billedAs }: { billedAs: 'api' | 'local' }) => (
  <svg viewBox="0 0 15 13" width={18} fill="none" aria-hidden="true" focusable="false">
    <Layer shape={billedAs === 'api' ? cloud : computer} colour="var(--tmb-teal)" strokeWidth={LINE} />
  </svg>
);

/** The billings a chip leaves unmarked; every name but these and Local is an API's. */
const UNMARKED_BILLINGS: ReadonlySet<string> = new Set(['Subscription', 'Not recorded']);

/** What a billing filter's menu shows beside a billing's name; null for one a chip leaves unmarked. */
export const billingMark = (billing: string): ReactNode => (UNMARKED_BILLINGS.has(billing) ? null : <BillingIcon billedAs={billing === 'Local' ? 'local' : 'api'} />);

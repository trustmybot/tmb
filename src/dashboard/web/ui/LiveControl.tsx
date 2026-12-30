// The header's Live control: the Live indicator and the clock in one glass control. Given details,
// such as the remote account and the machine, it is a button that opens a popover naming each on a
// labelled row; with none it is plain text.
import { type Icon, PulseIcon } from '@primer/octicons-react';
import { useReducedMotion } from 'motion/react';
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { HoverHighlight } from './HoverHighlight.tsx';
import { SlidingNumber } from './SlidingNumber.tsx';
import { TICK_MS } from './time.ts';

const CONTROL = 'tmb-control flex h-(--tmb-ctl-h) items-center gap-2 px-3 text-[0.8125rem] whitespace-nowrap text-fg-muted';
const PRESSABLE =
  'cursor-pointer transition-colors hover:border-(--tmb-line-strong) aria-expanded:border-(--tmb-line-strong) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)';

/** The accessible name of the Live control when it opens the popover. */
export const LIVE_CONTROL_NAME = 'Live, account and machine';

/** One labelled row of the Live control's popover. */
export type LiveDetail = { label: string; icon: Icon; content: ReactNode };

const two = (n: number) => String(n).padStart(2, '0');
export const clockText = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;

/** The time, which a header at phone width has no room for: there only a screen reader hears it. */
function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(t);
  }, []);
  const calm = useReducedMotion();
  const text = clockText(now);
  return (
    <time dateTime={now.toISOString()} className="inline-flex items-center border-l border-(--tmb-line) pl-2.5 text-fg tabular-nums max-sm:sr-only">
      <span className="sr-only">Local time {text}</span>
      {calm ? (
        <span aria-hidden="true">{text}</span>
      ) : (
        <span aria-hidden="true" className="inline-flex items-center" data-clock="">
          <SlidingNumber value={now.getHours()} digits={2} />:<SlidingNumber value={now.getMinutes()} digits={2} />:<SlidingNumber value={now.getSeconds()} digits={2} />
        </span>
      )}
    </time>
  );
}

function Indicator() {
  return (
    <>
      <PulseIcon size={14} aria-hidden="true" className="tmb-live-pulse" />
      Live
      <Clock />
    </>
  );
}

function LivePopover({ details }: { details: readonly LiveDetail[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);
  // A menu inside the popover takes its own Escape first, and marks it handled.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || !open) return;
    e.preventDefault();
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    <div ref={root} data-live="" className="relative" onKeyDown={onKeyDown}>
      <button ref={trigger} type="button" data-hover-highlight-host="" className={`${CONTROL} ${PRESSABLE}`} aria-label={LIVE_CONTROL_NAME} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
        <Indicator />
        <HoverHighlight />
      </button>
      {open && (
        <div id={id} role="dialog" aria-label="Account and machine" className="absolute top-full right-0 z-50 mt-1.5 w-64 rounded-control border border-(--tmb-line-strong) bg-(--tmb-popover) p-3 shadow-(--shadow-floating-small)">
          <dl className="flex flex-col gap-3 text-[0.8125rem]">
            {details.map(({ label, icon: DetailIcon, content }) => (
              <div key={label} data-live-detail={label} className="flex flex-col gap-1">
                <dt className="flex items-center gap-1.5 text-xs text-fg-muted">
                  <DetailIcon size={14} aria-hidden="true" className="shrink-0" />
                  {label}
                </dt>
                <dd className="min-w-0 break-words text-fg">{content}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}

export function LiveControl({ details = [] }: { details?: readonly LiveDetail[] }) {
  if (details.length > 0) return <LivePopover details={details} />;
  return (
    <span data-live="" className={CONTROL}>
      <Indicator />
    </span>
  );
}

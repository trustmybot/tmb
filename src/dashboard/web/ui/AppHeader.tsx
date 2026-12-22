// The dashboard's header: a slim glass bar on the content column's edges, scrolling with the page.
import { PulseIcon } from '@primer/octicons-react';
import { useReducedMotion } from 'motion/react';
import { type ReactNode, useEffect, useState } from 'react';
import { markDay, markNight } from '../assets/index.ts';
import { SlidingNumber } from './SlidingNumber.tsx';
import { ThemeMenu } from './ThemeMenu.tsx';

const TICK_MS = 1000;

const CONTROL = 'tmb-control flex h-(--tmb-ctl-h) items-center text-[0.8125rem]';

const two = (n: number) => String(n).padStart(2, '0');
export const clockText = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(t);
  }, []);
  const calm = useReducedMotion();
  const text = clockText(now);
  return (
    <time dateTime={now.toISOString()} className="inline-flex items-center border-l border-(--tmb-line) pl-2.5 text-fg tabular-nums">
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

/** The header; `home` is the Overview address the logo and title link to, `help`, when given, stands before the Theme button, and `filter` after it. */
export function AppHeader({ home, help, filter }: { home: string; help?: ReactNode; filter?: ReactNode }) {
  return (
    <header className="tmb-glass-bar relative z-[5] flex flex-wrap items-center gap-x-4 gap-y-2 rounded-card px-3.5 py-2">
      <a href={home} aria-label="TMB Dashboard home" className="flex items-center gap-2.5 rounded-chip focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-outline-color) text-[0.95rem] font-semibold whitespace-nowrap text-fg">
        <img src={markDay} alt="" width={26} height={26} className="size-[26px] rounded-chip dark:hidden" />
        <img src={markNight} alt="" width={26} height={26} className="hidden size-[26px] rounded-chip dark:block" />
        <h1>TMB Dashboard</h1>
      </a>
      <div className="ml-auto flex flex-wrap items-center gap-x-3.5 gap-y-2">
        {help}
        <ThemeMenu />
        {filter}
        <span data-live="" className={`${CONTROL} gap-2 px-3 whitespace-nowrap text-fg-muted`}>
          <PulseIcon size={14} aria-hidden="true" className="tmb-live-pulse" />
          Live
          <Clock />
        </span>
      </div>
    </header>
  );
}

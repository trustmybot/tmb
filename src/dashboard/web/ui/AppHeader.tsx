// The dashboard's header: a slim glass bar on the content column's edges, scrolling with the page.
import { DeviceDesktopIcon, MoonIcon, PulseIcon, SunIcon } from '@primer/octicons-react';
import { useEffect, useState } from 'react';
import { markDay, markNight } from '../assets/index.ts';
import { nextColorMode, useColorMode, type ColorMode } from '../theme/index.ts';

const MODE_ICON = { auto: DeviceDesktopIcon, light: SunIcon, dark: MoonIcon } as const;
const MODE_LABEL: Record<ColorMode, string> = { auto: 'auto (system)', light: 'light', dark: 'dark' };
const TICK_MS = 1000;

const CONTROL = 'tmb-control flex h-(--tmb-ctl-h) items-center text-[0.8125rem]';

function ColorModeToggle() {
  const [mode, setMode] = useColorMode();
  const ModeIcon = MODE_ICON[mode];
  const label = `Colour mode: ${MODE_LABEL[mode]}. Switch to ${MODE_LABEL[nextColorMode(mode)]}`;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => setMode(nextColorMode(mode))}
      className={`${CONTROL} w-(--tmb-ctl-h) cursor-pointer justify-center text-fg-muted transition-colors hover:border-(--tmb-line-strong) hover:bg-(--tmb-surface-hover) hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)`}
    >
      <ModeIcon size={16} aria-hidden="true" />
    </button>
  );
}

const two = (n: number) => String(n).padStart(2, '0');
export const clockText = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(t);
  }, []);
  return (
    <time dateTime={now.toISOString()} aria-label="Local time" className="border-l border-(--tmb-line) pl-2.5 text-fg tabular-nums">
      {clockText(now)}
    </time>
  );
}

export function AppHeader() {
  return (
    <header className="tmb-glass-bar relative z-[5] flex flex-wrap items-center gap-x-4 gap-y-2 rounded-card px-3.5 py-2">
      <div className="flex items-center gap-2.5 text-[0.95rem] font-semibold whitespace-nowrap text-fg">
        <img src={markDay} alt="" width={26} height={26} className="size-[26px] rounded-chip dark:hidden" />
        <img src={markNight} alt="" width={26} height={26} className="hidden size-[26px] rounded-chip dark:block" />
        <h1>TMB Dashboard</h1>
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-x-3.5 gap-y-2">
        <span className={`${CONTROL} gap-2 px-3 whitespace-nowrap text-fg-muted`}>
          <PulseIcon size={14} aria-hidden="true" className="tmb-live-pulse" />
          Live
          <Clock />
        </span>
        <ColorModeToggle />
      </div>
    </header>
  );
}

// The dashboard's header: a slim glass bar on the content column's edges, scrolling with the page.
import type { ReactNode } from 'react';
import { LiveControl } from './LiveControl.tsx';
import { ThemeMenu } from './ThemeMenu.tsx';
import { TmbMark } from './TmbMark.tsx';

export const APP_NAME = 'Trust My Bot';
export const SLOGAN = 'Designed for Agents, Trusted by Humans';

/** The header; `home` is the Overview address the logo and title link to, `help`, when given, stands before the Theme button, and `filter` after it, followed by `live`, the Live control, which names nothing but the time when left out. */
export function AppHeader({ home, help, filter, live = <LiveControl /> }: { home: string; help?: ReactNode; filter?: ReactNode; live?: ReactNode }) {
  return (
    <header className="tmb-glass-bar relative z-[5] flex flex-wrap items-center gap-x-4 gap-y-2 rounded-card px-3.5 py-2">
      <a href={home} aria-label={`${APP_NAME} home`} className="flex items-center gap-2.5 rounded-chip focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-outline-color) text-[0.95rem] font-semibold whitespace-nowrap text-fg">
        <TmbMark size={26} className="size-[26px] rounded-chip" />
        <h1>{APP_NAME}</h1>
      </a>
      <p data-slogan="" className="hidden flex-1 text-center text-[0.8125rem] whitespace-nowrap text-fg-muted xl:block">
        {SLOGAN}
      </p>
      <div className="ml-auto flex min-w-0 items-center gap-x-2 sm:flex-wrap sm:gap-x-3.5 sm:gap-y-2">
        {help}
        <ThemeMenu />
        {filter}
        {live}
      </div>
    </header>
  );
}

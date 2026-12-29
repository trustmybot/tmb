// The page navigation: a floating glass dock at the bottom centre whose tiles magnify under the
// pointer and which hides past that edge while not in use, or on a narrow or touch screen a full-width tab bar that does not.
import type { Icon } from '@primer/octicons-react';
import { motion } from 'motion/react';
import { useCallback, useSyncExternalStore } from 'react';
import { Dock, DockIcon, DockItem, DockLabel, DOCK_TILE_RATIO } from './Dock.tsx';
import { HidingDock } from './HidingDock.tsx';
import { HoverHighlight } from './HoverHighlight.tsx';

export type NavTab = readonly [key: string, label: string, icon: Icon];
/** A tab's link: by default its page alone; a caller may carry what the address keeps across pages. */
export type TabHref = (key: string) => string;
const pageOnly: TabHref = (key) => `#/${key}`;

export const COMPACT_NAV_QUERY = '(max-width: 860px), (hover: none)';
export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const NAV_LABEL = 'Pages';
const FALLBACK_REM = 16;

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window === 'undefined' || !window.matchMedia) return () => {};
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(query).matches,
    () => false,
  );
}

const readRem = () =>
  typeof document === 'undefined' ? FALLBACK_REM : parseFloat(getComputedStyle(document.documentElement).fontSize) || FALLBACK_REM;

function subscribeResize(onChange: () => void) {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}

/** The page's rem in px, which grows with the window. */
export function useRem(): number {
  return useSyncExternalStore(subscribeResize, readRem, () => FALLBACK_REM);
}

export function PageDock({ tabs, active, magnify = true, hrefOf = pageOnly }: { tabs: readonly NavTab[]; active: string; magnify?: boolean; hrefOf?: TabHref }) {
  const rem = useRem();
  const base = Math.round(rem * 6.25);
  return (
    <HidingDock edge="bottom" label={NAV_LABEL} className="tmb-nav">
      <Dock
        label={NAV_LABEL}
        className="tmb-nav-bar tmb-glass-bar tmb-dock"
        baseSize={base}
        panelHeight={Math.round(base / DOCK_TILE_RATIO + rem * 0.75) + 2}
        magnification={magnify ? Math.round(rem * 8) : base}
        distance={Math.round(rem * 9)}
      >
        {tabs.map(([key, label, TabIcon]) => (
          <DockItem key={key} href={hrefOf(key)} current={key === active} className="tmb-dock-item">
            <DockIcon className="tmb-dock-icon">
              <TabIcon />
            </DockIcon>
            <DockLabel className="tmb-dock-name">{label}</DockLabel>
          </DockItem>
        ))}
      </Dock>
    </HidingDock>
  );
}

export function PageTabBar({ tabs, active, animate = true, hrefOf = pageOnly }: { tabs: readonly NavTab[]; active: string; animate?: boolean; hrefOf?: TabHref }) {
  return (
    <div className="tmb-nav">
      <nav aria-label={NAV_LABEL} data-hover-highlight-host="rows" className="tmb-nav-bar tmb-glass-bar tmb-tabbar">
        {tabs.map(([key, label, TabIcon]) => {
          const current = key === active;
          return (
            <a key={key} data-hover-highlight-row="" href={hrefOf(key)} aria-current={current ? 'page' : undefined} className="tmb-tab">
              {current && (
                <motion.span
                  layoutId="tmb-tab-current"
                  aria-hidden="true"
                  className="tmb-selected absolute inset-0 rounded-control border"
                  transition={animate ? { type: 'spring', stiffness: 380, damping: 34 } : { duration: 0 }}
                />
              )}
              <TabIcon size={20} aria-hidden="true" className="relative" />
              <span className="relative">{label}</span>
            </a>
          );
        })}
        <HoverHighlight />
      </nav>
    </div>
  );
}

export function PageNav({ tabs, active, hrefOf = pageOnly }: { tabs: readonly NavTab[]; active: string; hrefOf?: TabHref }) {
  const compact = useMediaQuery(COMPACT_NAV_QUERY);
  const calm = useMediaQuery(REDUCED_MOTION_QUERY);
  return compact ? <PageTabBar tabs={tabs} active={active} animate={!calm} hrefOf={hrefOf} /> : <PageDock tabs={tabs} active={active} magnify={!calm} hrefOf={hrefOf} />;
}

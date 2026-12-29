// The navigation inside one page: the page dock's tiles stacked in a floating dock at the left edge,
// as wide as the skin's --tmb-side-dock-width and hidden past that edge while not in use, or on a narrow
// or touch screen a row in the page that scrolls sideways inside itself. The tiles do not magnify, since a growing tile would reach over the cards and be cut where the dock scrolls.
import { type RefObject, useEffect, useRef } from 'react';
import { HidingDock } from './HidingDock.tsx';
import { HoverHighlight } from './HoverHighlight.tsx';
import { useOverflow } from './MoreCue.tsx';
import { COMPACT_NAV_QUERY, type NavTab, type TabHref, useMediaQuery } from './PageNav.tsx';

type SideNavProps = { label: string; tabs: readonly NavTab[]; active: string; hrefOf: TabHref };

function useCurrentInView(nav: RefObject<HTMLElement | null>, active: string) {
  useEffect(() => {
    const box = nav.current;
    const tile = box?.querySelector<HTMLElement>('[aria-current]');
    if (!box || !tile) return;
    box.scrollLeft = tile.offsetLeft - (box.clientWidth - tile.offsetWidth) / 2;
    box.scrollTop = tile.offsetTop - (box.clientHeight - tile.offsetHeight) / 2;
  }, [nav, active]);
}

export function SideDock({ label, tabs, active, hrefOf }: SideNavProps) {
  const nav = useRef<HTMLElement>(null);
  useCurrentInView(nav, active);
  return (
    <HidingDock edge="left" label={label} className="tmb-side-nav">
      <nav ref={nav} aria-label={label} data-tour="sections-dock" data-hover-highlight-host="rows" className="tmb-nav-bar tmb-glass-bar tmb-dock tmb-side-dock">
        {tabs.map(([key, name, TabIcon]) => (
          <a key={key} data-hover-highlight-row="" href={hrefOf(key)} aria-current={key === active ? 'page' : undefined} className="tmb-dock-item">
            <TabIcon aria-hidden="true" />
            <span className="tmb-dock-name">{name}</span>
          </a>
        ))}
        <HoverHighlight />
      </nav>
    </HidingDock>
  );
}

export function SideTabRow({ label, tabs, active, hrefOf }: SideNavProps) {
  const nav = useRef<HTMLElement>(null);
  useCurrentInView(nav, active);
  const overflow = useOverflow(nav);
  return (
    <nav ref={nav} aria-label={label} data-tour="sections-dock" data-hover-highlight-host="rows" data-more-before={overflow.before ? '' : undefined} data-more-after={overflow.after ? '' : undefined} className="tmb-segments relative flex max-w-full gap-1 p-1">
      {tabs.map(([key, name, TabIcon]) => (
        <a
          key={key}
          data-hover-highlight-row=""
          href={hrefOf(key)}
          aria-current={key === active ? 'page' : undefined}
          className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-control border px-3 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-(--tmb-teal) ${
            key === active ? 'tmb-selected font-semibold text-fg' : 'border-transparent text-fg-muted hover:text-fg'
          }`}
        >
          <TabIcon size={16} aria-hidden="true" />
          {name}
        </a>
      ))}
      <HoverHighlight />
    </nav>
  );
}

export const SideNav = (props: SideNavProps) => (useMediaQuery(COMPACT_NAV_QUERY) ? <SideTabRow {...props} /> : <SideDock {...props} />);

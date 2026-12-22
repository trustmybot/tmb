// The Insights page's sections as a row of links. The current one stands in a filled, bordered
// rectangle with a heavier name, so it is told without colour. A row too wide for the page scrolls
// sideways inside itself, with the current tab in view.
import { useEffect, useRef } from 'react';
import { queryHref } from '../../shared/index.ts';
import { SECTION_PARAM } from './reads.ts';
import { INSIGHT_SECTIONS, type InsightSectionKey, sectionPath } from './sections.ts';

export function InsightTabs({ current }: { current: InsightSectionKey }) {
  const row = useRef<HTMLElement>(null);
  useEffect(() => {
    const tab = row.current?.querySelector<HTMLElement>('[aria-current]');
    if (row.current && tab) row.current.scrollLeft = tab.offsetLeft - (row.current.clientWidth - tab.offsetWidth) / 2;
  }, [current]);
  return (
    <nav ref={row} aria-label="Insights sections" data-insights-tabs="" className="relative flex max-w-full gap-1 overflow-x-auto p-1">
      {INSIGHT_SECTIONS.map(({ key, title }) => (
        <a
          key={key}
          href={queryHref({ [SECTION_PARAM]: null }, sectionPath(key))}
          aria-current={key === current ? 'page' : undefined}
          className={`shrink-0 whitespace-nowrap rounded-control border px-3 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-(--tmb-teal) ${
            key === current ? 'tmb-selected font-semibold text-fg' : 'border-transparent text-fg-muted hover:text-fg'
          }`}
        >
          {title}
        </a>
      ))}
    </nav>
  );
}

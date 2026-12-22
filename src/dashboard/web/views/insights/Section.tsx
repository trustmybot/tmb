// The open section of the Insights page: its heading, and its cards in one column under 768 px, two from there.
import type { ReactNode } from 'react';
import type { InsightCardKey, InsightSectionKey } from './sections.ts';

const HEADING_ID = 'insights-section-heading';

/** The line under a list that says how many rows are past it. */
export const More = ({ words }: { words?: string }) => (words === undefined ? null : <p className="text-xs text-fg-muted">{words}</p>);

/** What a card says under its chart, a sentence each. */
export const Remarks = ({ remarks }: { remarks: readonly string[] }) =>
  remarks.length === 0 ? null : (
    <ul className="space-y-1 text-xs text-fg-muted" data-remarks="">
      {remarks.map((remark) => (
        <li key={remark}>{remark}</li>
      ))}
    </ul>
  );

export function Section({ id, title, children }: { id: InsightSectionKey; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={HEADING_ID} data-insights-section={id} className="min-w-0 space-y-3">
      <h2 id={HEADING_ID} className="border-b border-(--borderColor-muted) pb-2 text-xl font-normal text-fg">
        {title}
      </h2>
      {children}
    </section>
  );
}

export const CardGrid = ({ children }: { children: ReactNode }) => <div className="grid min-w-0 items-start gap-6 md:grid-cols-2">{children}</div>;

const cardId = (card: InsightCardKey) => `insights-${card}`;

/** Where a link to `card` lands. It draws no box, so a card that is several, one per role, fills the grid as they would alone. */
export const CardAnchor = ({ card, children }: { card: InsightCardKey; children: ReactNode }) => (
  <div id={cardId(card)} data-insights-card={card} className="contents *:scroll-mt-4">
    {children}
  </div>
);

export const scrollToCard = (card: InsightCardKey) => document.getElementById(cardId(card))?.firstElementChild?.scrollIntoView?.({ block: 'start' });

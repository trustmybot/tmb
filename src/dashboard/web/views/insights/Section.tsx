// The open section of the Insights page: its heading, and where a link to each of its cards lands.
import type { ReactNode } from 'react';
import { CardPlace, type CardSide, scrollToStacked } from '../../ui/index.ts';
import type { InsightCardKey, InsightSectionKey } from './sections.ts';

/** The cards with a side of their own; the others take the left and the right in turn. */
export const CARD_SIDES: Readonly<Partial<Record<InsightCardKey, CardSide>>> = {
  'label-tokens': 'both',
  'model-share': 'both',
  'model-changes': 'both',
  'model-averages': 'both',
  'host-share': 'both',
  pivot: 'both',
  'change-impact': 'both',
};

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

const cardId = (card: InsightCardKey) => `insights-${card}`;

/** Where a link to `card` lands. A card may be several, one per role. */
export const CardAnchor = ({ card, side, children }: { card: InsightCardKey; side: CardSide; children: ReactNode }) => (
  <CardPlace side={side} id={cardId(card)} data-insights-card={card} className="*:scroll-mt-4">
    {children}
  </CardPlace>
);

export function scrollToCard(card: InsightCardKey) {
  const box = document.getElementById(cardId(card))?.firstElementChild;
  if (box) scrollToStacked(box);
}

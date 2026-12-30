// Cards in two columns, each stacked on its own: a card starts at the end of the card above it in its
// column, however tall the card beside it is. The document keeps the reading order, and a card's side
// comes from its place in that order, never from a height. The skin holds the widths, the gap and the
// sides; this file sets only how far down each card starts, before the browser paints.
import { type ComponentPropsWithoutRef, type ReactNode, useLayoutEffect, useRef } from 'react';

export type CardSide = 'left' | 'right' | 'both';

/** The side of each card in reading order: its fixed one where it has one, else left and right in turn, from the left again after a card over both columns. */
export function cardSides(fixed: readonly (CardSide | undefined)[]): CardSide[] {
  let next: CardSide = 'left';
  return fixed.map((side = next) => {
    next = side === 'left' ? 'right' : 'left';
    return side;
  });
}

/** How far down each card starts, from the cards in reading order. */
export function cardTops(cards: readonly { side: CardSide; height: number }[], gap: number): number[] {
  const free = { left: 0, right: 0 };
  return cards.map(({ side, height }) => {
    const top = side === 'both' ? Math.max(free.left, free.right) : free[side];
    const below = top + height + gap;
    if (side !== 'right') free.left = below;
    if (side !== 'left') free.right = below;
    return top;
  });
}

const boxesOf = (columns: Element) => [...columns.querySelectorAll<HTMLElement>(':scope > * > *')];

function drawnSide({ gridColumnStart, gridColumnEnd }: CSSStyleDeclaration): CardSide {
  if (gridColumnStart === '2') return 'right';
  return gridColumnStart === '1' && gridColumnEnd === 'auto' ? 'left' : 'both';
}

function stackCards(columns: HTMLElement) {
  const cards = boxesOf(columns).flatMap((box) => {
    const style = getComputedStyle(box);
    const height = Number.parseFloat(style.height);
    return style.position === 'fixed' || Number.isNaN(height) ? [] : [{ box, side: drawnSide(style), height }];
  });
  const tops = cardTops(cards, Number.parseFloat(getComputedStyle(columns).rowGap) || 0);
  cards.forEach(({ box }, i) => box.style.setProperty('--tmb-card-top', `${tops[i]}px`));
  columns.dataset.stacked = '';
}

/** Scrolls to a card in columns, once every card stands where the cards drawn now put it. */
export function scrollToStacked(card: Element) {
  const columns = card.closest<HTMLElement>('[data-card-columns]');
  if (columns) stackCards(columns);
  card.scrollIntoView?.({ block: 'start' });
}

/** Holds a `CardPlace` for each card. */
export function CardColumns({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const columns = root.current;
    if (!columns || typeof ResizeObserver === 'undefined') return;
    const sizes = new ResizeObserver(() => stackCards(columns));
    const watch = () => {
      sizes.disconnect();
      for (const box of boxesOf(columns)) sizes.observe(box);
      for (const holder of [columns, ...columns.children]) swaps.observe(holder, { childList: true });
    };
    const swaps = new MutationObserver(watch);
    watch();
    return () => {
      sizes.disconnect();
      swaps.disconnect();
    };
  }, []);
  return (
    <div ref={root} data-card-columns="" className="tmb-card-columns">
      {children}
    </div>
  );
}

/** Where a card stands. It draws no box, so one that holds several cards sets them on its side and the other in turn. */
export const CardPlace = ({ side, className = '', ...rest }: { side: CardSide } & ComponentPropsWithoutRef<'div'>) => <div {...rest} data-card-side={side} className={`contents ${className}`} />;

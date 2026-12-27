// The Manage drawer over the Issues page: Milestones, Labels, Types and Sync as four cards side by side, each scrolling on its own.
// It stays in the Issues page while closed, so that it can slide out.
import { type ReactNode, useEffect, useId, useRef, useSyncExternalStore } from 'react';
import { Drawer, PAGE_NAME, replaceHash, subscribeHash } from '../../shared/index.ts';
import { MANAGE_BUTTON_ID, MANAGE_LABEL, MANAGED_PAGES, type ManagedPage, manageCloseHref, movedMilestonesHref } from '../issues/index.ts';
import { LabelsView, UNSAVED_MARK } from '../labels/index.ts';
import { MilestonesView } from '../milestones/index.ts';
import { SyncView } from '../sync/index.ts';
import { TypesView } from '../types/index.ts';

const CARD_CONTENT: Readonly<Record<ManagedPage, () => ReactNode>> = {
  milestones: () => <MilestonesView />,
  labels: () => <LabelsView />,
  types: () => <TypesView />,
  sync: () => <SyncView />,
};

const CARD_ATTRIBUTE = 'data-manage-card';
/** The save bar sticks to the foot of its card, which no dock covers. */
const CARD_BODY = 'min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 [--tmb-dock-clearance:0px]';
const CARD =
  '@container flex min-h-0 min-w-0 flex-col rounded-card border border-(--tmb-line) bg-(--tmb-surface) shadow-(--tmb-hl) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--tmb-teal)';

export const UNSAVED_QUESTION = 'Close Manage and discard your unsaved changes?';

/** `page` is the card the address names, which is scrolled into view and takes the focus, or null while the address opens no card and the drawer is closed. */
export function ManageDrawer({ page }: { page: ManagedPage | null }) {
  const id = useId();
  const cards = useRef<HTMLDivElement>(null);
  const moved = useSyncExternalStore(subscribeHash, () => (page === 'milestones' ? movedMilestonesHref() : null), () => null);
  useEffect(() => {
    if (moved !== null) replaceHash(moved);
  }, [moved]);
  useEffect(() => {
    if (page === null) return;
    const card = cards.current?.querySelector<HTMLElement>(`[${CARD_ATTRIBUTE}="${page}"]`);
    card?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    card?.focus({ preventScroll: true });
  }, [page]);
  const close = () => {
    const unsaved = cards.current?.querySelector(`[${UNSAVED_MARK}]`) != null;
    if (unsaved && !window.confirm(UNSAVED_QUESTION)) return;
    window.location.hash = manageCloseHref();
  };
  return (
    <Drawer open={page !== null} label={MANAGE_LABEL} onClose={close} returnFocus={() => document.getElementById(MANAGE_BUTTON_ID)}>
      <div ref={cards} className="grid h-full auto-cols-[minmax(20rem,1fr)] grid-flow-col gap-4 overflow-x-auto scroll-p-4 p-4">
        {MANAGED_PAGES.map(({ page: card, icon: CardIcon }) => (
          <section key={card} {...{ [CARD_ATTRIBUTE]: card }} tabIndex={-1} aria-labelledby={`${id}-${card}`} className={CARD}>
            <h3 id={`${id}-${card}`} className="flex shrink-0 items-center gap-2 border-b border-(--tmb-line) px-4 py-3 text-base font-semibold text-fg">
              <CardIcon size={16} aria-hidden="true" className="shrink-0 text-fg-muted" />
              {PAGE_NAME[card]}
            </h3>
            <div className={CARD_BODY}>{CARD_CONTENT[card]()}</div>
          </section>
        ))}
      </div>
    </Drawer>
  );
}

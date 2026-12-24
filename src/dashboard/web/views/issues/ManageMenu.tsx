// The Issues page's Manage button, a gear alone named by its label and tooltip: it opens the Manage drawer, whose cards are the lists that
// belong to issues only.
import { GearIcon, type Icon, ListUnorderedIcon, MilestoneIcon, TagIcon } from '@primer/octicons-react';
import { hrefWith, ICON_BUTTON } from '../../shared/index.ts';
import { ISSUE_TABS } from './IssueList.tsx';

export const MANAGE_LABEL = 'Manage';
/** Names the Manage button in the page, so the drawer can give it the focus back. */
export const MANAGE_BUTTON_ID = 'manage-issues-button';

export type ManagedPage = 'milestones' | 'labels' | 'types';

/** The cards of the Manage drawer, in the order it shows them; each one's address opens the drawer at it. */
export const MANAGED_PAGES: readonly { page: ManagedPage; icon: Icon }[] = [
  { page: 'milestones', icon: MilestoneIcon },
  { page: 'labels', icon: TagIcon },
  { page: 'types', icon: ListUnorderedIcon },
];

/** The card an address opens the Manage drawer at, or null where the address opens none: one milestone's own address is a page. */
export const managedPageOf = (tab: string, id?: string): ManagedPage | null => (id ? null : (MANAGED_PAGES.find(({ page }) => page === tab)?.page ?? null));

/** The address that opens the Manage drawer from the Issues list, which keeps its search and filters but not its tab, whose parameter the Milestones card reads as its own. */
export const manageHref = (): string => hrefWith({ [ISSUE_TABS.key]: null }, MANAGED_PAGES[0]!.page);

export function ManageButton({ open }: { open: boolean }) {
  return (
    <button
      id={MANAGE_BUTTON_ID}
      type="button"
      data-tour="manage-issues"
      className={`${ICON_BUTTON} shrink-0`}
      aria-label={MANAGE_LABEL}
      title={MANAGE_LABEL}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={() => {
        window.location.hash = manageHref();
      }}
    >
      <GearIcon size={16} aria-hidden="true" />
    </button>
  );
}

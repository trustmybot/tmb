// The Issues page's Manage button, a gear alone named by its label and tooltip: it opens the Manage drawer, whose cards are the lists that
// belong to issues only and what tmb sends of them to GitHub.
import { GearIcon, type Icon, ListUnorderedIcon, MilestoneIcon, SyncIcon, TagIcon } from '@primer/octicons-react';
import { hashParams, hrefWith, ICON_BUTTON } from '../../shared/index.ts';
import { ISSUE_TABS } from './IssueList.tsx';

export const MANAGE_LABEL = 'Manage';
/** Names the Manage button in the page, so the drawer can give it the focus back. */
export const MANAGE_BUTTON_ID = 'manage-issues-button';

export type ManagedPage = 'milestones' | 'labels' | 'types' | 'sync';

/** The cards of the Manage drawer, in the order it shows them; each one's address opens the drawer at it. */
export const MANAGED_PAGES: readonly { page: ManagedPage; icon: Icon }[] = [
  { page: 'milestones', icon: MilestoneIcon },
  { page: 'labels', icon: TagIcon },
  { page: 'types', icon: ListUnorderedIcon },
  { page: 'sync', icon: SyncIcon },
];

/** The card an address opens the Manage drawer at, or null where the address opens none: one milestone's own address is a page. */
export const managedPageOf = (tab: string, id?: string): ManagedPage | null => (id ? null : (MANAGED_PAGES.find(({ page }) => page === tab)?.page ?? null));

/** The address parameter of the Milestones card's tab, apart from the Issues list's own. */
export const MILESTONE_STATE_PARAM = 'milestone_state';
export type MilestoneTab = 'open' | 'closed';

/** The Milestones card's tab for the address: Open is left out, except beside a tab of the Issues list, where naming it keeps the address from being read as one from before the card had its own parameter. */
export const milestoneTabParams = (tab: MilestoneTab): Record<string, string | null> => ({ [MILESTONE_STATE_PARAM]: tab === 'open' && !hashParams().has(ISSUE_TABS.key) ? null : tab });

/** Where an address from before the Milestones card had its own parameter moves to, or null for any other address: such an address names closed milestones under the Issues list's parameter, and no tab of that list. */
export function movedMilestonesHref(): string | null {
  const params = hashParams();
  const old = !params.has(MILESTONE_STATE_PARAM) && params.get(ISSUE_TABS.key) === 'closed';
  return old ? hrefWith({ [ISSUE_TABS.key]: null, [MILESTONE_STATE_PARAM]: 'closed' }) : null;
}

/** The address that opens the Manage drawer from the Issues list, which keeps its tab, search and filters. */
export const manageHref = (): string => hrefWith(milestoneTabParams('open'), MANAGED_PAGES[0]!.page);

/** The address that closes the Manage drawer: the Issues list with its tab, search and filters as they are. */
export const manageCloseHref = (): string => hrefWith({ [MILESTONE_STATE_PARAM]: null }, 'issues');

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

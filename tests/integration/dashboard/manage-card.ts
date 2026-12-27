// Where a page's own content is drawn, for the scripts that render one address: the Manage drawer's card that
// the address opens, which the drawer draws beside the app's root, or the app's root itself.

type Scope = { querySelector(selector: string): unknown };

const CARD_ADDRESS = /^#\/(milestones|labels|types|sync)(?=\?|$)/;

/** The selector of the Manage drawer's card that `hash` opens, or null where it opens a page. */
export const manageCardOf = (hash: string): string | null => {
  const card = CARD_ADDRESS.exec(hash)?.[1];
  return card === undefined ? null : `[data-manage-card="${card}"]`;
};

/** Reads `hash`'s content: `page` is the card or, until it is drawn and at any other address, `root`; `within` turns a selector under main into one under it. */
export function contentOf<El>(hash: string, body: object, root: El): { page: () => El; within: (selector: string) => string } {
  const card = manageCardOf(hash);
  if (card === null) return { page: () => root, within: (selector) => selector };
  return { page: () => ((body as Scope).querySelector(card) as El | null) ?? root, within: (selector) => selector.replace(/^main /, "") };
}

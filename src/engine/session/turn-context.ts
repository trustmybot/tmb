// Whether a host is set up as the reviewer, and what the planner is told before its next turn:
// the Human's changes that wait for GitHub, and the issues changed outside its chat, since it was last told.
import { isReviewerHost } from "../team/index.ts";
import { takeOutsideChanges } from "./outside-changes.ts";
import { takePendingNews } from "./pending-news.ts";
import { openProjectStore } from "../workspace/index.ts";
import type { Store } from "../record/index.ts";

/** Whether the record sets the host up as the reviewer; false when there is no host or no readable record. */
export function reviewsHere(projectDir: string, host: string | undefined): boolean {
  if (host === undefined) return false;
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) return false;
  try {
    return isReviewerHost(opened.store, host);
  } catch {
    return false;
  } finally {
    opened.store.close();
  }
}

/**
 * What the planner is told before its next turn, on a record that is open already and stays open:
 * what became of the Human's changes GitHub did not take at once, and the issues changed outside its chat, since it was last told, or nothing. Empty on a host set up
 * as the reviewer. Never throws.
 */
export function plannerTurnOn(store: Store, host?: string): string {
  let reviews = false;
  try {
    reviews = host !== undefined && isReviewerHost(store, host);
  } catch {
    // A host tmb cannot tell is the reviewer is told as the planner.
  }
  if (reviews) return "";
  return [() => takePendingNews(store, false), () => takeOutsideChanges(store)].map(orNothing).filter((text) => text !== "").join("\n\n");
}

/** What `take` says; nothing when it fails, so one failure hides no other news. */
function orNothing(take: () => string): string {
  try {
    return take();
  } catch {
    return "";
  }
}

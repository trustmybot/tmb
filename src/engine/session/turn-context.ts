// Whether a host is set up as the reviewer, and what the planner is told before its next turn:
// the issues changed outside its chat since it was last told.
import { isReviewerHost } from "../team/index.ts";
import { takeOutsideChanges } from "./outside-changes.ts";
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
 * What the planner is told before its next turn: the issues changed outside its chat since it was
 * last told, or nothing. Empty on a host set up as the reviewer, and when there is no readable
 * record. Never throws.
 */
export function plannerTurnContext(projectDir: string, host?: string): string {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) return "";
  try {
    return plannerTurnOn(opened.store, host);
  } finally {
    opened.store.close();
  }
}

/** plannerTurnContext on a record that is open already, and stays open. Never throws. */
export function plannerTurnOn(store: Store, host?: string): string {
  let reviews = false;
  try {
    reviews = host !== undefined && isReviewerHost(store, host);
  } catch {
    // A host tmb cannot tell is the reviewer is told as the planner.
  }
  if (reviews) return "";
  try {
    return takeOutsideChanges(store);
  } catch {
    return "";
  }
}

// Whether a host is set up as the reviewer, and what a planner's session is told before its next turn: its own work that stopped, the other
// sessions' messages, the user's changes that wait for GitHub, and what changed outside its chat, since it was last told.
import { isReviewerHost } from "../team/index.ts";
import { textSize, type TextUnit } from "./fit.ts";
import { takeInterruptedWork } from "./interrupted-work.ts";
import { takeMessages } from "./message-news.ts";
import type { SessionSigns } from "./open-sessions.ts";
import { holdsWakingComment, OUTSIDE_CHANGES_MAX, takeOutsideChanges } from "./outside-changes.ts";
import { takePendingNews } from "./pending-news.ts";
import { routeOutsideChanges } from "./routing.ts";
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
 * What a planner's session is told before its next turn, on a record that is open already and stays open:
 * which of its subagents' work stopped with the host's process, the messages of other planner sessions, what became of the user's changes GitHub did not take at once, and what changed outside its chat and concerns it, since it was last told, or nothing.
 * `session` is its id in the record; null hears of nothing, as nothing can be delivered to it. Empty on a host set up as the reviewer. With `budget`, cuts only between items so what does not fit stays untold for the turn after. Never throws.
 */
export function plannerTurnOn(store: Store, { host, session, signs }: { host?: string; session: string | null; signs?: SessionSigns }, budget?: number, unit: TextUnit = "characters"): string {
  let reviews = false;
  try {
    reviews = host !== undefined && isReviewerHost(store, host);
  } catch {
    // A host tmb cannot tell is the reviewer is told as the planner.
  }
  if (reviews) return "";
  orNothing(() => {
    routeOutsideChanges(store, session, signs);
    return "";
  });
  const parts: string[] = [];
  let remaining = budget;
  for (const take of [
    (limit: number | undefined, shorten: boolean) => takeInterruptedWork(store, session, limit, unit, shorten),
    (limit: number | undefined, shorten: boolean) => takeMessages(store, session, limit, unit, shorten),
    (limit: number | undefined, shorten: boolean) => takePendingNews(store, session, false, limit, unit, shorten),
    (limit: number | undefined, shorten: boolean) => takeOutsideChanges(store, session, OUTSIDE_CHANGES_MAX, limit, unit, shorten),
  ]) {
    const partBudget = remaining === undefined ? undefined : parts.length === 0 ? remaining : Math.max(0, remaining - 2);
    if (partBudget !== undefined && partBudget <= 0) break;
    const text = orNothing(() => take(partBudget, parts.length === 0));
    if (text === "") continue;
    parts.push(text);
    if (remaining !== undefined) remaining = Math.max(0, partBudget! - textSize(text, unit));
  }
  return parts.join("\n\n");
}

/**
 * What a woken planner's session is told: its untold messages, then, only while a comment that may wake it is among them, the changes outside its
 * chat, that comment first. Any other news waits for the next turn. Never throws.
 */
export function wokenTurnOn(store: Store, session: string, budget?: number, unit: TextUnit = "characters"): string {
  const messages = orNothing(() => takeMessages(store, session, budget, unit));
  const left = budget === undefined || messages === "" ? budget : budget - textSize(messages, unit) - 2;
  if (left !== undefined && left <= 0) return messages;
  const changes = orNothing(() => (holdsWakingComment(store, session) ? takeOutsideChanges(store, session, OUTSIDE_CHANGES_MAX, left, unit, messages === "") : ""));
  return [messages, changes].filter((text) => text !== "").join("\n\n");
}

/** What `take` says; nothing when it fails, so one failure hides no other news. */
function orNothing(take: () => string): string {
  try {
    return take();
  } catch {
    return "";
  }
}

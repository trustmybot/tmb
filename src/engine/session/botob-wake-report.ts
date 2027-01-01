// The comment wakes of late as the record holds them, for `tmb doctor`. Reads only, and asks BoToB nothing.
import { createIdFactory } from "../platform/index.ts";
import type { Store, StoredEvent } from "../record/index.ts";
import { loginsByRepo, readSettings } from "../workspace/index.ts";
import { type WakeResult, wakeMeaning } from "./botob-wake-states.ts";
import { mayEverWake } from "./outside-changes.ts";

export type CommentWakeShown = {
  /** The issue or pull request the comment is on, such as `issue #12`. */
  on: string;
  /** The address of the session it was sent to. */
  to: string;
  at: string;
  result: WakeResult;
  /** BoToB's word for where it stands, and what that means. */
  state: string;
  means: string;
  /** Who was told of the comment at a turn since. */
  told: "session" | "other" | "nobody";
};

/** The session's address as the record holds it, else its id; makes none, unlike `addressOf`. */
export const heldAddress = (store: Store, sessionId: string): string => store.conversations.ofSession(sessionId)?.name ?? sessionId;

/** Where a comment is, by the number in its address on the remote. */
function placeOf(store: Store, eventId: string): string {
  const event = store.eventsById([eventId])[0];
  const url = event === undefined ? undefined : store.mirror.rowOf("comment", event.recordId)?.url;
  const [, kind, number] = /\/(issues|pull)\/(\d+)/.exec(String(url ?? "")) ?? [];
  if (number === undefined) return "an issue or pull request with no number in the record";
  return `${kind === "pull" ? "pull request" : "issue"} #${number}`;
}

function toldSince(store: Store, { eventId, sessionId, claimedAt }: { eventId: string; sessionId: string; claimedAt: string }): CommentWakeShown["told"] {
  const told = store.deliveries.ofEvents([eventId]).filter(({ toldAt }) => toldAt !== null && toldAt >= claimedAt);
  if (told.some((delivery) => store.conversations.isSamePlanner(delivery.sessionId, sessionId))) return "session";
  return told.length > 0 ? "other" : "nobody";
}

/** The newest `max` wakes sent since `since`, newest first. */
export function recentCommentWakes(store: Store, since: Date, max: number): CommentWakeShown[] {
  return store.botobDelivery.comments.claimedSince(since.toISOString(), max).map((route) => ({
    on: placeOf(store, route.eventId),
    to: heldAddress(store, route.sessionId),
    at: route.claimedAt,
    ...wakeMeaning(route),
    told: toldSince(store, route),
  }));
}

/** How many comments read since `since` that `wake_from` allowed when tmb read them were sent to no session. */
export function countSkippedComments(store: Store, since: Date): number {
  const settings = readSettings(store);
  const logins = loginsByRepo(store, settings);
  const isSkipped = (event: StoredEvent): boolean =>
    event.at >= since.toISOString() && store.botobDelivery.comments.routesFor(event.id).length === 0 && mayEverWake(store, settings, logins, new Date(event.at))(event);
  const firstId = createIdFactory(() => since.getTime())();
  return store.outsideEvents(firstId, ["comment"]).filter(isSkipped).length;
}

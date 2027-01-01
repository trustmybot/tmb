// The comment wakes of late as the record holds them, for `tmb doctor`. Reads only, and asks BoToB nothing.
import { createIdFactory } from "../platform/index.ts";
import type { SessionFacts, Store, StoredEvent } from "../record/index.ts";
import { loginsByRepo, readSettings, workspaceRepos } from "../workspace/index.ts";
import { heldAddress } from "./addresses.ts";
import { wakeScope } from "./botob.ts";
import { receiptLookupRule } from "./botob-comment-wakes.ts";
import { type WakeResult, wakeMeaning } from "./botob-wake-states.ts";
import { mayEverWake } from "./outside-changes.ts";

export type CommentWakeShown = {
  /** The issue or pull request the comment is on, such as `issue #12`, or `issue owner/repo#12` in a project of several repositories. */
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

/** Where a comment is, by its address on the remote; with its repository when `namesRepo` says so. */
function placeOf(store: Store, eventId: string, namesRepo: boolean): string {
  const event = store.eventsById([eventId])[0];
  const url = event === undefined ? undefined : store.mirror.rowOf("comment", event.recordId)?.url;
  const [, repo, kind, number] = /([^/]+\/[^/]+)\/(issues|pull)\/(\d+)/.exec(String(url ?? "")) ?? [];
  if (number === undefined) return "an issue or pull request with no number in the record";
  return `${kind === "pull" ? "pull request" : "issue"} ${namesRepo ? repo : ""}#${number}`;
}

function toldSince(store: Store, { eventId, sessionId, claimedAt }: { eventId: string; sessionId: string; claimedAt: string }): CommentWakeShown["told"] {
  const told = store.deliveries.ofEvents([eventId]).filter(({ toldAt }) => toldAt !== null && toldAt >= claimedAt);
  if (told.some((delivery) => store.conversations.isSamePlanner(delivery.sessionId, sessionId))) return "session";
  return told.length > 0 ? "other" : "nobody";
}

/** The newest `max` wakes sent since `since`, newest first; `open` are the planner sessions open now. */
export function recentCommentWakes(store: Store, projectDir: string, open: readonly SessionFacts[], since: Date, max: number, now: Date): CommentWakeShown[] {
  const isLookedUp = receiptLookupRule(store, wakeScope(store, projectDir), open, now);
  const namesRepo = Object.keys(workspaceRepos(store) ?? {}).length > 1;
  return store.botobDelivery.comments.claimedSince(since.toISOString(), max).map((route) => ({
    on: placeOf(store, route.eventId, namesRepo),
    to: heldAddress(store, route.sessionId),
    at: route.claimedAt,
    ...wakeMeaning(route, isLookedUp(route)),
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

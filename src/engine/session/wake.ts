// Waking idle planner sessions for comments on the remote (docs/architecture/COMMUNICATION.md, section 7): which open session a comment wakes,
// and which one holds it meanwhile. The wake itself goes through BoToB; a session it cannot wake is told at its next turn.
import type { SessionFacts, Store, StoredEvent } from "../record/index.ts";
import { readSettings } from "../workspace/index.ts";
import { commentWaker, countsAsWake, reconcileCommentWakes } from "./botob-comment-wakes.ts";
import { type BotobServiceProvider, withReservedWriter } from "./botob-service.ts";
import { plannerSessionsNow, type SessionSigns } from "./open-sessions.ts";
import { wakeRule } from "./outside-changes.ts";
import { offerTo, routeUnasked } from "./routing.ts";

/** One wake: the comment it was for, by its event; when its route was claimed, which tells it from a later wake for the same comment; when it was; and the newest comment there was then. */
type Wake = { comment: string; claimedAt: string; at: number; newest: string };

/** By the id of each session a comment woke, its wakes, the last one last. The caller keeps it for as long as it runs, and the record decides at each pass which of them there were. */
export type WokenFor = Map<string, readonly Wake[]>;

/** How long a woken session may leave the comment untold before the comment wakes another one, and before a later comment may wake that session again. */
export const WAKE_NEXT_AFTER_MS = 10 * 60_000;

/**
 * Wakes the open planner sessions that comments on the remote are for, by `wakeRule`, once what nobody routed yet is routed. A comment
 * wakes each open session it names or that is doing its work. When none of those is left to wake, and while no session was told of it, one
 * other reads it: a session woken in the last WAKE_NEXT_AFTER_MS that still holds the comment it was woken for, else, woken now, of the open ones
 * the comment may wake, the one active last. A session holds that comment until it is told of it or the comment may wake nobody any more, as once
 * it is claimed. While it does, only a comment that came after its wake wakes it again, once WAKE_NEXT_AFTER_MS passed; and none wakes it twice.
 * So however many comments come, one session more is woken at a time.
 * Only a session with a verified binding of this project is woken, through `botob`, while the project lets it and BoToB is available. Once a
 * comment has a route to a session, that session is never woken for it again. A wake BoToB certainly refused counts as none, and
 * one it did not record leaves no route, so each listener tries it again, also one that read the claim before it was withdrawn.
 * With no session to wake, nothing is offered, and each session the comment was routed to is told of it at its next turn.
 * Nothing of a comment reaches the wake. Does nothing while `wake_from` is empty. Throws when the record cannot be read.
 */
export function wakeForComments(store: Store, projectDir: string, woken: WokenFor, now: Date, signs: SessionSigns, botob?: BotobServiceProvider): void {
  withReservedWriter(botob, (provider) => wakePicked(store, projectDir, woken, now, signs, provider));
}

function wakePicked(store: Store, projectDir: string, woken: WokenFor, now: Date, signs: SessionSigns, botob: BotobServiceProvider | undefined): void {
  const settings = readSettings(store);
  if ((settings.wake_from ?? []).length === 0) return;
  routeUnasked(store, signs);
  const untold = new Map(store.sessions.plannerSessions().map(({ id }) => [id, new Set(store.deliveries.untold(id).flatMap(({ eventId, messageId }) => (messageId === null ? [eventId] : [])))]));
  const comments = store.eventsById([...new Set([...untold.values()].flatMap((ids) => [...ids]))].toSorted()).filter(wakeRule(store, settings, undefined, now));
  // Which sessions are open is read only here, as it is the slow part.
  if (comments.length === 0) return;
  const { open, lastEventAt } = plannerSessionsNow(store, null, signs);
  reconcileCommentWakes(store, projectDir, open, now, botob);
  reconcileWoken(store, woken, open, comments);
  const service = commentWaker(store, projectDir, open, now, signs, botob);
  const isUntold = ({ id }: SessionFacts, comment: string): boolean => untold.get(id)?.has(comment) === true;
  const mayWake = new Set(comments.map(({ id }) => id));
  const isHolding = (session: SessionFacts): boolean => {
    const last = woken.get(session.id)?.at(-1);
    return last !== undefined && mayWake.has(last.comment) && isUntold(session, last.comment);
  };
  const isWokenOfLate = (session: SessionFacts): boolean => isHolding(session) && now.getTime() - woken.get(session.id)!.at(-1)!.at < WAKE_NEXT_AFTER_MS;
  const mayBeWoken = (session: SessionFacts, comment: string): boolean => {
    const wakes = woken.get(session.id) ?? [];
    if (wakes.some((each) => each.comment === comment) || isWokenOfLate(session) || (isHolding(session) && comment <= wakes.at(-1)!.newest)) return false;
    return !hasRoute(store, session, comment) && service.reaches(session);
  };
  /** Whether the comment needs no other session now: this one was woken, or the comment is settled meanwhile. */
  const wake = (session: SessionFacts, comment: string): boolean => {
    const came = service.wake(session, comment);
    if (came === "woken") {
      const claimedAt = store.botobDelivery.comments.getRoute(comment, session.id)?.claimedAt;
      if (claimedAt) woken.set(session.id, [...(woken.get(session.id) ?? []), { comment, claimedAt, at: now.getTime(), newest: comments.at(-1)!.id }]);
      untold.get(session.id)!.add(comment);
    }
    return came === "woken" || came === "settled";
  };

  // Those that a comment names or that do its work come first, as each of them reads the other comments too.
  const left = comments.filter(({ id }) => {
    const given = store.deliveries.ofEvents([id]);
    const concerned = open.filter((session) => isUntold(session, id) && given.some(({ sessionId, rule }) => sessionId === session.id && (rule === "named" || rule === "doing")));
    const isWoken = concerned.map((session) => mayBeWoken(session, id) && wake(session, id)).includes(true);
    return !isWoken && given.every(({ toldAt }) => toldAt === null);
  });
  const lastActiveFirst = open.toSorted((a, b) => lastEventAt(b).localeCompare(lastEventAt(a)));
  for (const { id } of left) {
    const toRead = lastActiveFirst.filter(isWokenOfLate);
    const holder = toRead.find((session) => isUntold(session, id)) ?? toRead[0];
    if (holder !== undefined) {
      if (!isUntold(holder, id)) offerTo(store, holder.id, id);
      untold.get(holder.id)!.add(id);
      continue;
    }
    lastActiveFirst.some((session) => mayBeWoken(session, id) && wake(session, id));
  }
}

const hasRoute = (store: Store, { id }: SessionFacts, comment: string): boolean => store.botobDelivery.comments.getRoute(comment, id) !== null;

/**
 * Makes `woken` hold the wakes the record holds, and no others. It drops each one whose route is gone, as when BoToB did not record the wake,
 * and adds those it does not know, as after a restart of its keeper or from another process. What it knows of the rest stays.
 */
function reconcileWoken(store: Store, woken: WokenFor, open: readonly SessionFacts[], comments: readonly StoredEvent[]): void {
  for (const id of new Set([...woken.keys(), ...open.map((session) => session.id)])) {
    const known = woken.get(id) ?? [];
    const wakes = store.botobDelivery.comments.routesForSession(id).filter(countsAsWake).map(({ eventId, claimedAt }): Wake => {
      const kept = known.find((wake) => wake.comment === eventId && wake.claimedAt === claimedAt);
      if (kept !== undefined) return kept;
      const newest = comments.findLast((comment) => comment.at <= claimedAt!)?.id ?? eventId;
      return { comment: eventId, claimedAt: claimedAt!, at: Date.parse(claimedAt!), newest: newest > eventId ? newest : eventId };
    });
    if (wakes.length === 0) woken.delete(id);
    else woken.set(id, wakes.toSorted((a, b) => a.at - b.at));
  }
}

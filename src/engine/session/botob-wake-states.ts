// What each state BoToB gives of a comment's wake comes to, in one table for the code that acts on it and for the texts that show it.
import type { BotobCommentRoute, BotobDeliveryState, BotobEnqueueState } from "../record/index.ts";

/** `accepted` is the app's word for the signal and never says that the chat woke. An `uncertain` wake is not sent again. */
export type WakeResult = "refused" | "waiting" | "accepted" | "uncertain";
type Meaning = { result: WakeResult; means: string };

const NOT_SHOWN = "this does not show that the chat woke";
const NOT_AGAIN = "it is not sent again";

const ENQUEUE_MEANINGS: Readonly<Record<BotobEnqueueState, Meaning>> = {
  queued: { result: "waiting", means: "BoToB holds the wake" },
  duplicate: { result: "waiting", means: "BoToB already held the wake" },
  target_changed: { result: "refused", means: "the chat's BoToB binding changed" },
  not_enrolled: { result: "refused", means: "the name is not enrolled in BoToB" },
  unauthorized: { result: "refused", means: "BoToB rejected tmb's service credential" },
  unknown: { result: "uncertain", means: `BoToB may have taken it; ${NOT_AGAIN}` },
  not_sent: { result: "refused", means: "it never reached BoToB" },
};

const DELIVERY_MEANINGS: Readonly<Record<BotobDeliveryState, Meaning>> = {
  queued: { result: "waiting", means: "BoToB holds the wake" },
  waiting_for_idle: { result: "waiting", means: "the chat was still working" },
  waiting_for_permission: { result: "waiting", means: "the app needs a permission" },
  waiting_for_host: { result: "waiting", means: "the app could not be reached" },
  dispatching: { result: "waiting", means: "BoToB was handing it to the app" },
  host_accepted: { result: "accepted", means: `the app accepted the signal; ${NOT_SHOWN}` },
  host_written: { result: "accepted", means: `the signal was written to the app; ${NOT_SHOWN}` },
  unsupported_host: { result: "refused", means: "BoToB has no way to wake a chat of this app" },
  expired: { result: "refused", means: "it expired before its delivery" },
  revoked: { result: "refused", means: "its grant in BoToB was revoked" },
  target_changed: { result: "refused", means: "the chat's BoToB binding changed" },
  host_refused: { result: "refused", means: "the app refused it" },
  ambiguous: { result: "uncertain", means: `BoToB could not tell how the attempt ended; ${NOT_AGAIN}` },
};

/** Whether the result of an enqueue says for certain that BoToB took no wake. */
export const isRefusedAtEnqueue = (enqueue: BotobEnqueueState): boolean => ENQUEUE_MEANINGS[enqueue].result === "refused";

/**
 * What became of a claimed wake by the newest evidence the record holds; a claim with no result is uncertain, and so is one
 * last seen waiting whose receipt tmb no longer looks up, as `receiptLookupRule` says.
 */
export function wakeMeaning(route: Pick<BotobCommentRoute, "enqueue" | "delivery">, isLookedUp: boolean): Meaning & { state: string } {
  const last = lastMeaning(route);
  return last.result !== "waiting" || isLookedUp ? last : { ...last, result: "uncertain", means: `last known: ${last.means}; tmb did not learn the final result` };
}

function lastMeaning({ enqueue, delivery }: Pick<BotobCommentRoute, "enqueue" | "delivery">): Meaning & { state: string } {
  if (delivery !== null) return { state: delivery, ...DELIVERY_MEANINGS[delivery] };
  if (enqueue !== null) return { state: enqueue, ...ENQUEUE_MEANINGS[enqueue] };
  return { state: "no result", result: "uncertain", means: `tmb kept no answer of BoToB; ${NOT_AGAIN}` };
}

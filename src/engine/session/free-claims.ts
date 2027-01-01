// The claims of outside changes that another session may take over, as a planner's session start names them (docs/architecture/COMMUNICATION.md,
// section 5). Reads only: nothing is marked told, so each start names them while they stand.
import { DAY_MS } from "../platform/index.ts";
import type { Store } from "../record/index.ts";
import { heldAddress } from "./addresses.ts";
import { claimsToTake, shownClaims } from "./change-claims.ts";
import type { SessionSigns } from "./open-sessions.ts";
import { POST_RULES } from "./outside-changes.ts";

export const FREE_CLAIMS_HEADING = "## Claimed changes you may take over";
export const FREE_CLAIMS_MAX = 5;
export const FREE_CLAIMS_WITHIN_DAYS = 7;

/** The section, and the one line that stands for it where it does not fit; both empty with no such claim. */
export type FreeClaims = { full: string; short: string };

export function readFreeClaims(store: Store, session: string, signs: SessionSigns, now: Date): FreeClaims {
  const since = now.getTime() - FREE_CLAIMS_WITHIN_DAYS * DAY_MS;
  const recent = store.messages.openClaims().filter(({ updatedAt }) => Date.parse(updatedAt) >= since);
  const free = claimsToTake(store, session, signs, recent).toSorted((one, other) => Date.parse(other.updatedAt) - Date.parse(one.updatedAt));
  if (free.length === 0) return { full: "", short: "" };
  const lines = shownClaims(store, free.slice(0, FREE_CLAIMS_MAX), (id) => heldAddress(store, id)).map(
    ({ change, line, held_by }) => `- change ${change}, ${held_by === null ? "handed over and never taken up" : `held by session ${held_by}`}: ${line}`,
  );
  const more = free.length - lines.length;
  return {
    full: [
      FREE_CLAIMS_HEADING,
      `The session that holds each is not open, or an older tmb handed it over and nobody took it up. Claim one with change_claim before you act on it; its action list shows all, older ones too. ${POST_RULES}`,
      [...lines, ...(more > 0 ? [`- ${more} more of the last ${FREE_CLAIMS_WITHIN_DAYS} days`] : [])].join("\n"),
    ].join("\n\n"),
    short: `${free.length} claimed change${free.length === 1 ? "" : "s"} you may take over: see change_claim list.`,
  };
}

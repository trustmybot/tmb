// The Tasks page's Delivery filter: how far a task is towards delivery, told by the one pull request it is bound to.
import { ABANDONED } from "../../engine/index.ts";
import { PeriodError } from "./insights.ts";
import type { BoundPullRequest } from "./pull-request-reads.ts";

/** In no pull request yet, or the state of the one it is bound to; `closed` is one closed without merging. */
const DELIVERIES = ["none", "open", "merged", "closed"] as const;
export type Delivery = (typeof DELIVERIES)[number];

const isDelivery = (value: string): value is Delivery => (DELIVERIES as readonly string[]).includes(value);

/** A task's delivery by the pull request it is bound to; an abandoned task bound to none waits for none, so it has no delivery. */
export function deliveryOf(state: string, bound: BoundPullRequest | null): Delivery | null {
  if (bound === null) return state === ABANDONED ? null : "none";
  return isDelivery(bound.state) ? bound.state : null;
}

/** The deliveries the parameters name, an empty list keeping every task; one that is no delivery is refused, never ignored. */
export function parseDeliveries(values: readonly string[]): Delivery[] {
  return [...new Set(values.filter((value) => value !== ""))].map((value) => {
    if (!isDelivery(value)) throw new PeriodError(`delivery must be one of ${DELIVERIES.join(", ")}, got ${JSON.stringify(value)}`);
    return value;
  });
}

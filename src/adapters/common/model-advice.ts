// "Recommend models" as every adapter gives it: the host's offers, the same for each subagent role tmb ships.
import type { ModelAdvice, ModelChoice, RoleModel } from "../../engine/index.ts";

/** The roles the offers are for. */
const MODEL_OFFER_ROLES: readonly string[] = ["worker", "reviewer", "curator"];

/** The advice of a host with `offers`, the recommended one first; `startOn` when one start on it can name another model, `plainPair` when it runs some pairs alike. */
export function modelAdviceOf(offers: readonly ModelChoice[], startOn?: string, plainPair?: (pair: RoleModel) => RoleModel): ModelAdvice {
  return {
    choices: (role) => (MODEL_OFFER_ROLES.includes(role) ? offers.map((offer) => ({ ...offer })) : []),
    ...(startOn === undefined ? {} : { startOn }),
    ...(plainPair === undefined ? {} : { plainPair }),
  };
}

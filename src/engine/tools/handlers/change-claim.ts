// The claims of outside changes (docs/architecture/COMMUNICATION.md, section 5): one `change_claim` tool claims, finishes, gives up and
// lists them. session/change-claims.ts holds who may do each; this file checks the input.
import { type Actor, PLANNER_ROLE, type Store } from "../../record/index.ts";
import { changeClaims, type ClaimAnswer, type ClaimEnd, type ClaimList, signsOf } from "../../session/index.ts";
import type { OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, RECORD_ID, validateInput } from "../input.ts";

export const CHANGE_CLAIM_TOOL = "change_claim";

const CHANGE_CLAIM_ACTIONS = ["claim", "done", "give_up", "list"] as const;

export const changeClaimSchema: InputSchema = {
  type: "object",
  properties: {
    action: { type: "string", description: "What to do.", enum: CHANGE_CLAIM_ACTIONS },
    change: { type: "string", description: "The change's id, from its line; for all but list.", pattern: RECORD_ID },
    why: { type: "string", description: "For give_up: why, which the other sessions are told.", pattern: NOT_BLANK },
  },
  required: ["action"],
  additionalProperties: false,
};

type ChangeClaimInput = { action: (typeof CHANGE_CLAIM_ACTIONS)[number]; change?: string; why?: string };

/** The fields each action needs, which are all it takes. */
const FIELDS: Readonly<Record<ChangeClaimInput["action"], readonly ("change" | "why")[]>> = { claim: ["change"], done: ["change"], give_up: ["change", "why"], list: [] };

/** What is known of a change_claim call before it runs: whether the host shows that a subagent made it, and the role it names, undefined for none. */
export type ChangeClaimCall = { readonly isFromSubagent: boolean; readonly role: unknown };

/**
 * Why the call is refused before it runs; null when it goes on. A subagent shares the main session's id, so its call would
 * act as that session's planner. One that names another role goes on to the permission check, which answers it.
 */
export function subagentClaimRefusal({ isFromSubagent, role }: ChangeClaimCall): string | null {
  const isAsPlanner = role === undefined || role === PLANNER_ROLE;
  if (!isFromSubagent || !isAsPlanner) return null;
  return `only a planner's own session uses ${CHANGE_CLAIM_TOOL}, and a subagent made this call: a subagent reports to the agent that started it`;
}

export function changeClaim(store: Store, actor: Actor, input: unknown, context: OperationContext): ClaimAnswer | ClaimEnd | ClaimList {
  const { action, ...given } = validateInput<ChangeClaimInput>(CHANGE_CLAIM_TOOL, changeClaimSchema, input);
  const needs = FIELDS[action];
  const extra = Object.keys(given).filter((field) => !(needs as readonly string[]).includes(field));
  if (extra.length > 0) throw new HandlerError("invalid_input", `${CHANGE_CLAIM_TOOL} ${action} does not take ${extra.join(", ")}`);
  const missing = needs.filter((field) => given[field] === undefined);
  if (missing.length > 0) throw new HandlerError("invalid_input", `${CHANGE_CLAIM_TOOL} ${action} needs ${missing.join(" and ")}`);
  const claims = changeClaims(store, actor, signsOf(context.projectDir, context), context.sessionNames);
  const { change = "", why = "" } = given;
  const id = change.toUpperCase();
  switch (action) {
    case "claim":
      return claims.claim(id);
    case "done":
      return claims.done(id);
    case "give_up":
      return claims.giveUp(id, why);
    case "list":
      return claims.list();
  }
}

// decision_link: adds or removes one link on a decision or a note already recorded.
import type { Actor, DecisionLink, DecisionLinkKind, Store } from "../../record/index.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, ISSUE_REF, NOT_BLANK, RECORD_ID, validateInput } from "../input.ts";
import { addEntryLinks, authorsNotRecorded, ENTRY_LINK_KIND, ENTRY_LINK_TARGET, requireMayLink } from "./entry-links.ts";
import { recordWrite, resolveLinkTarget } from "./operations.ts";

const ACTIONS = ["add", "remove"] as const;
export type DecisionLinkRequest = { action: (typeof ACTIONS)[number]; id: string; kind: DecisionLinkKind; target: string; reason?: string };
/** The entry with the live links on it and pointing at it. */
export type LinkedEntryAnswer = { id: string; links: DecisionLink[]; authorNotRecorded?: string };

export const decisionLinkSchema: InputSchema = {
  type: "object",
  properties: {
    action: { type: "string", description: "A removed link stays in the history.", enum: ACTIONS },
    id: { type: "string", description: "The decision or note the link is on.", pattern: RECORD_ID },
    kind: { ...ENTRY_LINK_KIND, description: "What id does to target." },
    target: { type: "string", description: ENTRY_LINK_TARGET, pattern: ISSUE_REF },
    reason: { type: "string", description: "Why, in one line; add only.", pattern: NOT_BLANK },
  },
  required: ["action", "id", "kind", "target"],
  additionalProperties: false,
};

/** The call's input, checked. */
export function decisionLinkRequest(input: unknown): DecisionLinkRequest {
  const request = validateInput<DecisionLinkRequest>("decision_link", decisionLinkSchema, input);
  if ((request.action === "add") !== (request.reason !== undefined)) {
    throw new HandlerError("invalid_input", request.action === "add" ? "decision_link needs reason to add a link: say why in one line" : "decision_link takes no reason to remove a link; leave reason out");
  }
  return request;
}

export function decisionLink(store: Store, actor: Actor, input: unknown): LinkedEntryAnswer {
  const { id, kind, target, reason } = decisionLinkRequest(input);
  requireMayLink(store, actor);
  const targetId = resolveLinkTarget(store, target);
  if (reason === undefined) recordWrite(() => store.decisionLinks.remove(actor, id, kind, targetId));
  else recordWrite(() => addEntryLinks(store, actor, id, [{ kind, targetId, reason }]));
  return { id, links: store.decisionLinks.touching([id]), ...(reason === undefined ? {} : authorsNotRecorded(store, [{ kind, targetId }])) };
}

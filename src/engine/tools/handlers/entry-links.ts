// The links of a decision or a note as the tools take and give them: issue_note writes them with the entry, decision_link adds and
// removes them on one already recorded, and issue_get shows them. The rules on them are the record's (record/decision-links.ts).
import { type Actor, DECISION_LINK_KINDS, type DecisionLink, type DecisionLinkKind, isConsultant, type Store } from "../../record/index.ts";
import { HandlerError } from "../errors.ts";
import { ISSUE_REF, NOT_BLANK } from "../input.ts";

/** One link as a tool's input names it. */
export type EntryLinkInput = { kind: DecisionLinkKind; target: string; reason: string };

export const ENTRY_LINK_KIND = { type: "string", enum: DECISION_LINK_KINDS } as const;
/** What a link's target is, for each kind. */
export const ENTRY_LINK_TARGET = "replaces, narrows, conflicts_with: a decision's or note's id. waits_on: an issue. applies_to: an issue, task or pull request. Id or owner/repo#N.";
export const ENTRY_LINK_ITEM = {
  type: "object",
  properties: { kind: ENTRY_LINK_KIND, target: { type: "string", pattern: ISSUE_REF }, reason: { type: "string", pattern: NOT_BLANK } },
  required: ["kind", "target", "reason"],
  additionalProperties: false,
} as const;

/** Whether the role may link no entry: a consultant advises, and what replaces or narrows a decision is the planner's to say. */
export const linksNothing = (store: Store, actor: Actor): boolean => actor.kind === "agent" && isConsultant(store, actor.role);

export function requireMayLink(store: Store, actor: Actor): void {
  if (linksNothing(store, actor)) throw new HandlerError("refused", "a consultant links no decision or note: it says in a note what it found, and the planner records the link. Nothing was written.");
}

/** Adds the links to an entry, each target by its record id; one the record refuses throws. */
export function addEntryLinks(store: Store, actor: Actor, entryId: string, links: readonly { kind: DecisionLinkKind; targetId: string; reason: string }[]): void {
  for (const link of links) store.decisionLinks.add(actor, entryId, link);
}

/** Says which entries that these links replace or narrow have no recorded author, so the user may have decided them; nothing with none. */
export function authorsNotRecorded(store: Store, links: readonly { kind: DecisionLinkKind; targetId: string }[]): { authorNotRecorded?: string } {
  const unknown = links.filter(({ kind, targetId }) => (kind === "replaces" || kind === "narrows") && store.decisionLinks.lacksAuthor(targetId)).map(({ targetId }) => targetId);
  return unknown.length === 0 ? {} : { authorNotRecorded: `The author of ${[...new Set(unknown)].join(", ")} is not recorded, so it may be the user's: ask them if you are not sure they agree.` };
}

/** Each entry with its live links, both those on it and those pointing at it, oldest first; one with none has no `links`. */
export function withEntryLinks<T extends { id: string }>(store: Store, entries: readonly T[]): (T & { links?: DecisionLink[] })[] {
  const all = store.decisionLinks.touching(entries.map(({ id }) => id));
  return entries.map((entry) => {
    const links = all.filter(({ entryId, targetId }) => entryId === entry.id || targetId === entry.id);
    return links.length === 0 ? entry : { ...entry, links };
  });
}

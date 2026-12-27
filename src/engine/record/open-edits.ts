// What still waits of the edits somebody else made on the remote of the user's texts: an open one for the user's answer, and an outcome
// they ticked for a confirmation, as somebody else's tick alone does not close an issue. Reads only.
import { isOpenEdit, type RemoteEdit } from "./remote-edits.ts";
import { newlyMet, requiredOutcomes } from "./required-outcomes.ts";
import type { Store } from "./store.ts";

/** Whether a change of the user's own to the same text is still to land, whose answer is the edit's too. */
export const isMetByChange = (store: Store, { issueId, field }: Pick<RemoteEdit, "issueId" | "field">): boolean => issueId !== null && store.pendingChanges.live(issueId).some((change) => change.field === field);

/** Every edit that waits for the user's answer by itself, the oldest first; not one that a change of theirs asks about. */
export const openEdits = (store: Store): RemoteEdit[] => store.remoteEdits.inState("open").filter((edit) => isOpenEdit(edit) && !isMetByChange(store, edit));

/** The issue or the pull request a text is on. */
export function placeOfEdit(store: Store, { issueId, commentId }: Pick<RemoteEdit, "issueId" | "commentId">): { issueId: string } | { pullRequestId: string } {
  if (issueId !== null) return { issueId };
  const { pull_request_id, issue_id } = store.mirror.rowOf("comment", commentId!)!;
  return typeof pull_request_id === "string" ? { pullRequestId: pull_request_id } : { issueId: String(issue_id) };
}

/** An edit of an issue's body by somebody else, with the required outcomes it ticked that nobody confirmed. */
export type UnconfirmedTick = { edit: RemoteEdit; outcomes: string[] };

/** The edits whose ticks an issue's body still shows and nobody confirmed, the oldest first. An outcome ticked again by a later text is that text's. */
export function unconfirmedTicks(store: Store, issueId: string): UnconfirmedTick[] {
  const edits = store.remoteEdits.tickedOn(issueId);
  if (edits.length === 0) return [];
  const texts = store.history(issueId).flatMap(({ id, data }) => (typeof data.body === "string" ? [{ id, body: data.body }] : []));
  /** Each outcome in force as met, by the event that ticked it last. */
  const tickedAt = new Map<string, string>();
  texts.forEach(({ id, body }, at) => {
    if (at > 0) for (const outcome of newlyMet(texts[at - 1]!.body, body)) tickedAt.set(outcome, id);
  });
  const met = new Set(requiredOutcomes(texts.at(-1)?.body ?? "")?.met);
  return edits.flatMap((edit) => {
    const settledAt = store.history(edit.id).findLast(({ data }) => data.state === "ticked")!.id;
    // The body it brought in is the first one taken after it.
    const taken = texts.find(({ id }) => id > settledAt)?.id;
    const outcomes = [...met].filter((outcome) => taken !== undefined && tickedAt.get(outcome) === taken);
    return outcomes.length === 0 ? [] : [{ edit, outcomes }];
  });
}

/** Those a close was held back for, across the open issues, the oldest first. */
export function ticksHoldingClose(store: Store): UnconfirmedTick[] {
  const held = store.remoteEdits.inState("ticked").filter(({ why }) => why !== null);
  return [...new Set(held.map(({ issueId }) => issueId!))]
    .filter((issueId) => store.getIssue(issueId)!.state === "open")
    .flatMap((issueId) => unconfirmedTicks(store, issueId))
    .filter(({ edit }) => edit.why !== null)
    .toSorted((a, b) => (a.edit.id < b.edit.id ? -1 : 1));
}

/** Who made these edits, each login once; "somebody" where the remote does not say. */
export function editedBy(edits: readonly Pick<RemoteEdit, "editors">[]): string {
  const logins = [...new Set(edits.flatMap(({ editors }) => editors?.map(({ login }) => login) ?? []).filter((login) => login !== null))];
  return logins.length === 0 ? "somebody" : logins.join(", ");
}

/** Who ticked, as `editedBy` names them. */
export const tickedBy = (ticks: readonly UnconfirmedTick[]): string => editedBy(ticks.map(({ edit }) => edit));

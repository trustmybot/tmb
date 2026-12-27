// What still waits of the edits somebody else made on the remote of the user's texts: an open one for the user's answer, and an outcome
// they ticked for a confirmation, as somebody else's tick alone does not close an issue. Reads only.
import { isOpenEdit, type RemoteEdit, type TextEditor } from "./remote-edits.ts";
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

/** A required outcome that waits for a confirmation, and the edit that ticked it, null where the remote does not say which one did. */
export type TickedOutcome = { outcome: string; tickedBy: TextEditor | null };
/** An edit of an issue's body with the required outcomes ticked in it, by somebody else or by nobody known, that nobody confirmed. */
export type UnconfirmedTick = { edit: RemoteEdit; outcomes: TickedOutcome[] };

/** The edits whose ticks an issue's body still shows and nobody confirmed, the oldest first. An outcome ticked again by a later text is that text's, and one the user ticked needs no confirmation. */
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
    const outcomes = [...met]
      .filter((outcome) => taken !== undefined && tickedAt.get(outcome) === taken)
      .map((outcome) => ({ outcome, tickedBy: tickerOf(edit, outcome) }))
      .filter(({ tickedBy }) => tickedBy?.yours !== true);
    return outcomes.length === 0 ? [] : [{ edit, outcomes }];
  });
}

/** The edit of a `ticked` row that ticked an outcome; null where the remote does not say. */
function tickerOf({ editors }: RemoteEdit, outcome: string): TextEditor | null {
  const by = editors?.find(({ ticked }) => ticked?.includes(outcome));
  return by === undefined ? null : { login: by.login, at: by.at, yours: by.yours };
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

/** Who else made these edits, each login once; "somebody" where the remote does not say. */
export function editedBy(edits: readonly Pick<RemoteEdit, "editors">[]): string {
  const logins = [...new Set(edits.flatMap(({ editors }) => editors?.filter(({ yours }) => !yours).map(({ login }) => login) ?? []).filter((login) => login !== null))];
  return logins.length === 0 ? "somebody" : logins.join(", ");
}

/** The one who stands for an edit where one login is named: the newest who is not the user, so that no text somebody else had a part in passes for the user's own. */
export const mainEditor = (editors: readonly TextEditor[] | null): TextEditor | null => editors?.find(({ yours }) => !yours) ?? editors?.[0] ?? null;

/** Who ticked, each login once; "somebody" for a tick the remote names nobody for. */
export const tickedBy = (ticks: readonly UnconfirmedTick[]): string => [...new Set(ticks.flatMap(({ outcomes }) => outcomes.map((each) => each.tickedBy?.login ?? "somebody")))].join(", ");

/** An editor as the user is told of them, who is `own` themselves. */
export const editorName = ({ login, yours }: TextEditor, own: "you" | "the user" = "you"): string => (yours ? own : (login ?? "an account GitHub no longer names"));

/**
 * Said beside an edited text whose newest edit is the user's own, as keeping theirs then replaces their own words too; null of any other. `by` is what
 * replaces them: the text from before the edits, or a change of the user's. For the user, or for an agent that asks them.
 */
export function ownNewestNote(editors: readonly TextEditor[], by: "text" | "change", own: "you" | "the user" = "you"): string | null {
  if (editors[0]?.yours !== true) return null;
  const isSame = (one: TextEditor, other: TextEditor | undefined) => one.login === other?.login && one.yours === other.yours;
  const turns = editors.filter((editor, at) => !isSame(editor, editors[at - 1])).reverse();
  const told = turns.map((editor, at) => `${at === 0 ? "" : "then "}${editorName(editor, own)} ${at === 0 ? "edited it " : ""}at ${editor.at}`).join(", ");
  const before = turns.length === 1 ? "it" : turns.length === 2 ? "both" : "them all";
  const [whose, keeping] = own === "you" ? ["your", "keeping yours"] : ["the user's", "keeping mine"];
  return `${told}. The newest edit is ${whose} own: ${keeping} replaces it too, with ${by === "text" ? `the text from before ${before}` : `${whose} change`}`;
}

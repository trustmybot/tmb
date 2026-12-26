// A field of an issue as the remote holds it: when two values say the same, the token that stands for one, and the kept conflicts that
// follow it. The writer compares by these and the fold keeps a conflict's value by them, so a token means one thing wherever it was made.
import { type FieldValue, followBody, heldByEdit, type MirroredRow, mergeOnto, namesKey, type PendingChange, priorityIn, readOwnAttribution, type RemoteIssueConflict, type RemoteIssueField, type StateWithStatus, type Store, textKey, valueToken } from "../engine/index.ts";
import { changeTime, newestChange } from "./change-accounts.ts";
import type { RemoteIssue, TimelineItem } from "./types.ts";

/** The issue number in an issue's address on the remote. */
const NUMBER_IN_URL = /\/(?:issues|pull)\/(\d+)$/;
export function numberInUrl(url: string | null): number | null {
  const found = url === null ? null : NUMBER_IN_URL.exec(url);
  return found === null ? null : Number(found[1]);
}

/** The row's column the timeline names each field's change by: a state's, as GitHub's timeline names no change of a status. */
export const COLUMN_OF: Partial<Record<RemoteIssueField, string>> = { title: "title", state: "state", milestone: "milestone_id", labels: "labels", assignees: "assignees", priority: "priority" };

/** A field's value as one text, equal for two values that say the same on GitHub: a list in any order and letter case, a body whatever its line endings and trailing white space. */
export function keyOf(field: RemoteIssueField, value: FieldValue): string {
  if (value === null) return "null";
  if (typeof value !== "string") return "state" in value ? JSON.stringify([value.state, value.status ?? null]) : namesKey(value as readonly string[]);
  switch (field) {
    case "title":
    case "body":
      return JSON.stringify(textKey(field, value));
    case "type":
    case "priority":
      return JSON.stringify(value.toLowerCase());
    default:
      return JSON.stringify(value);
  }
}

/** The token that stands for one value of one field of the issue at `url`. */
export const tokenOf = (url: string, field: RemoteIssueField, value: FieldValue): string => valueToken(url, field, keyOf(field, value));

/** A body without the attribution line the account's own post ends with. */
export const textOf = (held: RemoteIssue, body: string, logins: ReadonlySet<string> | null): string => readOwnAttribution({ author: held.author, body }, logins)?.text ?? body;

/** What the remote holds of a field, in the record's words: a milestone by its remote id, a state with its status. */
export function valueIn(held: RemoteIssue, field: RemoteIssueField): FieldValue {
  if (field === "state") return { state: held.state, status: held.status };
  return field === "milestone" ? held.milestoneRemoteId : field === "priority" ? priorityIn(held.fields ?? {}) : held[field as "title"];
}

/** The value the remote holds of a field as a person is shown it: a milestone by `title`, a body without the account's attribution line; when it was set since `after` and by whom, by the timeline, or else the issue's update time; and its token. The timeline says nothing of a status, so a state's change counts only where the state is not the one of `replaced`, the value that stood there before. */
export function theirsIn(url: string, held: RemoteIssue, field: RemoteIssueField, title: string | null, logins: ReadonlySet<string> | null, timeline: readonly TimelineItem[] | undefined, after: unknown, replaced: FieldValue | undefined): Omit<RemoteIssueConflict, "field"> {
  const value = valueIn(held, field);
  const stored = field === "body" ? textOf(held, held.body, logins) : value;
  const column = COLUMN_OF[field];
  const stateBefore = stateIn(replaced);
  const isOnTimeline = field !== "state" || (stateBefore !== undefined && stateBefore !== held.state);
  const made = column === undefined || !isOnTimeline ? null : newestChange({ [column]: field === "state" ? held.state : value }, timeline, after, held.remoteUpdatedAt);
  return {
    theirs: field === "milestone" && value !== null ? (title ?? value) : stored,
    changedAt: made === null ? held.remoteUpdatedAt : changeTime(made, held.remoteUpdatedAt),
    changedBy: made?.account ?? null,
    token: tokenOf(url, field, stored),
  };
}

/** Whether the remote's answer leaves out the status of an issue that is `known` to have one: then it says nothing of the state with its status. A remote with no statuses never names one, so there is nothing it leaves out. */
export const isStatusUnsaid = (held: RemoteIssue, known: unknown): boolean => held.statusLeftOut === true && typeof known === "string";

/** The state a value of the field `state` says, kept as a text by an older tmb; undefined when it says none. */
const stateIn = (value: FieldValue | undefined): string | undefined => (typeof value === "string" ? value : ((value as StateWithStatus | null | undefined)?.state ?? undefined));

const syncer = { kind: "tmb", source: "syncer" } as const;

/**
 * What a read of an issue that began at `began` says of its pending changes. A conflict that waits for the Human follows it: `theirs` and
 * its token become the remote's value now, which is guarded as one shown, and a list or a body is merged with it, but for a text that is somebody's edit the user has not answered. One in conflict with such an edit
 * waits to be sent again once the remote shows the value it was made over. Then each guard it was read since is told so. A read that began
 * before a guard was set, or at a time not known, says nothing of that value. `before` is the row as it was until this read.
 */
export function followRead(store: Store, row: MirroredRow, before: MirroredRow, held: RemoteIssue, logins: ReadonlySet<string> | null, timeline: readonly TimelineItem[] | undefined, began: string | null): void {
  const leftOut: RemoteIssueField[] = [...(held.fields === null ? (["priority"] as const) : []), ...(isStatusUnsaid(held, before.status) ? (["state"] as const) : [])];
  for (const change of store.pendingChanges.live(row.id)) {
    const field = change.field as RemoteIssueField;
    const guard = store.remoteGuards.get(row.id, field);
    if (change.state !== "conflict" || (guard !== null && !(began !== null && began > guard.setAt)) || leftOut.includes(field)) continue;
    const url = String(row.remote_url ?? "");
    const { theirs: value, ...theirs } = theirsIn(url, held, field, milestoneTitle(store, held.milestoneRemoteId), logins, timeline, before.remote_updated_at, change.theirs?.value ?? change.base);
    if (theirs.token === (change.theirs === null ? change.base !== undefined && tokenOf(url, field, change.base) : change.theirs.token)) continue;
    // One kept out of reach was merged with the value shown last, less what the user's own lost sends made of it.
    const isGuarded = change.theirs !== null && change.base !== undefined && tokenOf(url, field, change.base) !== change.theirs.token;
    if (isMadeOver(change, theirs.token, url) && isTextField(field) && store.remoteEdits.isPutBack({ issueId: row.id }, field, change.theirs?.token ?? null) && guard?.sent !== true) {
      store.pendingChanges.update(syncer, change.id, { state: "waiting", why: null, theirs: null });
      if (guard !== null) store.remoteGuards.remove(row.id, field, guard.setAt);
      continue;
    }
    const merged = heldByEdit(store, row.id, field) !== null ? null : mergeOnto(store, { ...change, theirs: null }, value, { isGuarded });
    store.pendingChanges.update(syncer, change.id, { ...(merged === null ? {} : { value: merged.value, base: value }), theirs: { value, ...theirs } });
    if (guard === null || guard.sent) store.remoteGuards.set(row.id, field, { setAt: began ?? new Date().toISOString(), sent: false, read: false });
  }
  if (began === null) return;
  store.remoteGuards.readSince(row.id, began, ...leftOut);
  followBody(store, syncer, row.id, held.body, began);
}

const isTextField = (field: RemoteIssueField): field is "title" | "body" => field === "title" || field === "body";
/** Whether a token stands for the very value a change was made over. */
const isMadeOver = ({ field, base }: PendingChange, token: string | null, url: string): boolean => base !== undefined && tokenOf(url, field as RemoteIssueField, base) === token;

const milestoneTitle = (store: Store, remoteId: string | null): string | null => (remoteId === null ? null : ((store.mirror.findMirrored("milestone", remoteId)?.title as string | undefined) ?? null));

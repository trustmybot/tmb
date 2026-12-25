// A field of an issue as the remote holds it: when two values say the same, the token that stands for one, and the kept conflicts that
// follow it. The writer compares by these and the fold keeps a conflict's value by them, so a token means one thing wherever it was made.
import { createHash } from "node:crypto";
import { type MirroredRow, namesKey, PRIORITY_FIELD, priorityIn, readOwnAttribution, type RemoteIssueField, type Store } from "../engine/index.ts";
import { fieldChange, newestChange } from "./change-accounts.ts";
import type { RemoteIssue, TimelineItem } from "./types.ts";

type PendingChange = ReturnType<Store["pendingChanges"]["live"]>[number];

/** A blank title on the remote still makes an issue the record can show. */
export const UNTITLED = "(untitled)";

export type FieldValue = string | readonly string[] | null;

/** The row's column the timeline names each field's change by. */
export const COLUMN_OF: Partial<Record<RemoteIssueField, string>> = { title: "title", state: "state", milestone: "milestone_id", labels: "labels", assignees: "assignees", priority: "priority" };

/** A field's value as one text, equal for two values that say the same on GitHub: a list in any order and letter case, a body whatever its line endings and trailing white space. */
export function keyOf(field: RemoteIssueField, value: FieldValue): string {
  if (value === null) return "null";
  if (typeof value !== "string") return namesKey(value);
  switch (field) {
    case "title":
      return JSON.stringify(value.trim() === "" ? UNTITLED : value.trim());
    case "body":
      return JSON.stringify(value.replace(/\r\n?/g, "\n").trimEnd());
    case "type":
    case "priority":
      return JSON.stringify(value.toLowerCase());
    default:
      return JSON.stringify(value);
  }
}

/** The token that stands for one value of one field of the issue at `url`. */
export const tokenOf = (url: string, field: RemoteIssueField, value: FieldValue): string => createHash("sha256").update(JSON.stringify([url, field, keyOf(field, value)])).digest("hex").slice(0, 16);

/** A body without the attribution line the account's own post ends with. */
export const textOf = (held: RemoteIssue, body: string, logins: ReadonlySet<string> | null): string => readOwnAttribution({ author: held.author, body }, logins)?.text ?? body;

/** What the remote holds of a field, in the record's words: a milestone by its remote id. */
export const valueIn = (held: RemoteIssue, field: RemoteIssueField): FieldValue => (field === "milestone" ? held.milestoneRemoteId : field === "priority" ? priorityIn(held.fields ?? {}) : (held[field] as FieldValue));

const syncer = { kind: "tmb", source: "syncer" } as const;

/**
 * Brings each conflict that waits for the Human up to what a sync just read: `theirs` and its token become the remote's value now, and
 * `shownToken` keeps the one the Human was shown before, so an edit with no answer never counts as made over the newer one. `before` is
 * the row as it was until this read.
 */
export function followConflicts(store: Store, row: MirroredRow, before: MirroredRow, held: RemoteIssue, logins: ReadonlySet<string> | null, timeline: readonly TimelineItem[] | undefined): void {
  for (const change of store.pendingChanges.live(row.id)) {
    const field = change.field as RemoteIssueField;
    // The priority has a rule of its own, as the issue's time says nothing of it.
    if (change.state !== "conflict" || field === "priority") continue;
    const { theirs } = change;
    // A list read before the refusal that showed `theirs` may be folded after it.
    if (theirs?.changedAt != null && Date.parse(held.remoteUpdatedAt) < Date.parse(theirs.changedAt)) continue;
    const url = String(row.remote_url ?? "");
    const value = valueIn(held, field);
    const stored = field === "body" ? textOf(held, held.body, logins) : value;
    const token = tokenOf(url, field, stored);
    const known = knownToken(url, change);
    if (token === known) continue;
    const column = COLUMN_OF[field];
    const made = column === undefined ? null : newestChange({ [column]: value }, timeline, before.remote_updated_at, held.remoteUpdatedAt);
    store.pendingChanges.update(syncer, change.id, {
      theirs: { value: field === "milestone" ? milestoneTitle(store, held.milestoneRemoteId) : stored, changedAt: made?.at ?? held.remoteUpdatedAt, changedBy: made?.account ?? null, token },
      shownToken: change.shownToken ?? known ?? NOTHING_SHOWN,
    });
  }
  if (held.fields !== null) followPriorityConflict(store, row, priorityIn(held.fields), timeline);
}

/** The token of no value, where nothing was shown. */
const NOTHING_SHOWN = "";
/** The token of the remote's value a conflict holds, or of the base it was asked over; null when it holds neither. */
const knownToken = (url: string, { field, base, theirs }: PendingChange): string | null =>
  theirs !== null ? theirs.token : base === undefined ? null : tokenOf(url, field as RemoteIssueField, base);

/**
 * `followConflicts` for the priority alone, whose value now is `value`: it is dated by its field's own events, and by nothing where the timeline
 * names none. A read older than the change the conflict shows is left out.
 */
export function followPriorityConflict(store: Store, row: MirroredRow, value: string | null, timeline: readonly TimelineItem[] | undefined): void {
  const change = store.pendingChanges.live(row.id).find(({ field, state }) => field === "priority" && state === "conflict");
  if (change === undefined) return;
  const url = String(row.remote_url ?? "");
  const token = tokenOf(url, "priority", value);
  const known = knownToken(url, change);
  if (token === known) return;
  const made = fieldChange(PRIORITY_FIELD, value, timeline);
  const shownAt = change.theirs?.changedAt ?? null;
  if (made !== null && shownAt !== null && Date.parse(made.at) < Date.parse(shownAt)) return;
  store.pendingChanges.update(syncer, change.id, { theirs: { value, changedAt: made?.at ?? null, changedBy: made?.account ?? null, token }, shownToken: change.shownToken ?? known ?? NOTHING_SHOWN });
}

const milestoneTitle = (store: Store, remoteId: string | null): string | null => (remoteId === null ? null : ((store.mirror.findMirrored("milestone", remoteId)?.title as string | undefined) ?? remoteId));

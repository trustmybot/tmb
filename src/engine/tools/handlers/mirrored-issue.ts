// What a change to a mirrored issue sends to its remote, and what the record takes of the answer. The Human's edit and the syncer's
// later try of one that waited both go through here, so the record reads the same whichever of them sent it.
import { type Actor, attributionColumns, attributionOf, type MirroredRow, readAttribution, readOwnAttribution, type Store, writeAttribution } from "../../record/index.ts";
import { loginsOf, settingsByRepo } from "../../workspace/index.ts";
import { namesKey, recordableStatus, type RemoteIssueAnswer, type RemoteIssueEdit, type RemoteIssueField } from "./common.ts";

export type TakenAnswer = Extract<RemoteIssueAnswer, { ok: true }>;

/** The account in force for the issue's repo, as the syncer's fold reads a post's attribution line by it. */
export const accountOf = (store: Store, row: MirroredRow) => settingsByRepo(store)(row.repo_id).account;

/**
 * A new body as it is sent. The stored text lost its attribution line, so the body carries it again, unless it ends with its own. A row
 * holds a line only of a post by the project's account, so none with no account set.
 */
export function sentBody(store: Store, row: MirroredRow, body: string): string {
  const line = accountOf(store, row) ? attributionOf(row) : null;
  return line === null || readAttribution(body) !== null ? body : writeAttribution(body, line);
}

/** Writes what the remote holds of these fields after a change into the issue's row, as `actor`; nothing when the row already says it. */
export function recordAnswer(store: Store, actor: Actor, row: MirroredRow, fields: ReadonlySet<RemoteIssueField>, answer: TakenAnswer): void {
  const held = answer.issue;
  const after: Record<string, unknown> = {};
  if (fields.has("title")) after.title = held.title;
  if (fields.has("body")) {
    const read = readOwnAttribution(held, loginsOf(accountOf(store, row)));
    after.body = read?.text ?? held.body;
    if (read !== null) Object.assign(after, attributionColumns(read));
  }
  if (fields.has("state") || fields.has("status")) Object.assign(after, { state: held.state, state_reason: held.stateReason, ...recordableStatus(held) });
  if (fields.has("milestone")) after.milestone_id = held.milestoneRemoteId === null ? null : (store.mirror.findMirrored("milestone", held.milestoneRemoteId)?.id ?? null);
  // Labels, type and assignees are stored as the syncer's fold stores them: the remote's own lists and name.
  if (fields.has("labels") && held.labels !== undefined) after.labels = held.labels;
  if (fields.has("assignees") && held.assignees !== undefined) after.assignees = held.assignees;
  if (fields.has("type") && held.type !== undefined) after.type = held.type;
  // Read again after the wait: a poll may have brought the same change in meanwhile.
  const now = store.mirror.rowOf("issue", row.id) ?? row;
  // A list is stored as JSON text, so it is compared by what it says.
  const same = (stored: unknown, value: unknown) => (Array.isArray(value) ? typeof stored === "string" && stored === JSON.stringify(value) : (stored ?? null) === value);
  const data = Object.fromEntries(Object.entries(after).filter(([column, value]) => !same(now[column], value)));
  // A status always goes with its category, in one event.
  if (data.status !== undefined) data.status_category = after.status_category;
  // The remote's time moves only when the record missed nothing before the write, so the next sync still takes the issue as changed (issue-status.ts).
  const nothingUnread = answer.remoteUpdatedAtBeforeWrite !== undefined && answer.remoteUpdatedAtBeforeWrite === now.remote_updated_at;
  if (Object.keys(data).length > 0) store.mirror.updateMirrored(actor, "issue", row.id, { ...data, ...(nothingUnread ? { remote_updated_at: held.remoteUpdatedAt } : {}) });
}

/** A field the remote answered without taking its change: `names` is what it holds instead, null when its answer leaves the field out. */
export type NotTaken = { field: "status" | "labels" | "assignees" | "type"; names: readonly string[] | null };

/** The fields of `edit` the remote did not take, though it answered with no error: it drops a change to labels, assignees or type when the account has no push access. */
export function notTaken(edit: RemoteIssueEdit, held: TakenAnswer["issue"]): NotTaken[] {
  const found: NotTaken[] = [];
  if (edit.status !== undefined && recordableStatus(held).status !== edit.status) found.push({ field: "status", names: held.status === null ? [] : [held.status] });
  const compare = (field: NotTaken["field"], asked: readonly string[], answered: readonly string[] | undefined) => {
    if (namesKey(answered ?? []) !== namesKey(asked)) found.push({ field, names: answered ?? null });
  };
  const named = (type: string | null) => (type === null ? [] : [type]);
  if (edit.labels !== undefined) compare("labels", edit.labels, held.labels);
  if (edit.assignees !== undefined) compare("assignees", edit.assignees, held.assignees);
  if (edit.type !== undefined) compare("type", named(edit.type), held.type === undefined ? undefined : named(held.type));
  return found;
}

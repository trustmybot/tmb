// Which login made a change the syncer folded: the item's timeline on the remote says who changed what and when, where a
// list gives only the new value. Used by the fold for each change, and by the `change-accounts` backfill for the events
// written before the timeline was read. Sends nothing.
import { type MirrorKind, PRIORITY_FIELD, type Store } from "../engine/index.ts";
import type { TimelineItem } from "./types.ts";

/** The timeline kinds that make each column what the event sets it to. */
const KINDS_OF: Readonly<Record<string, (value: unknown) => readonly string[]>> = {
  state: (value) => [value === "open" ? "reopened" : String(value)],
  title: () => ["renamed_title"],
  labels: () => ["labeled", "unlabeled"],
  assignees: () => ["assigned", "unassigned"],
  milestone_id: (value) => [value == null ? "demilestoned" : "milestoned"],
  requested_reviewers: () => ["review_requested", "review_request_removed"],
  requested_teams: () => ["review_requested", "review_request_removed"],
  draft: (value) => [value ? "convert_to_draft" : "ready_for_review"],
  locked: (value) => [value ? "locked" : "unlocked"],
  priority: (value) => (value == null ? ["issue_field_removed"] : ["issue_field_added", "issue_field_changed"]),
  pinned: (value) => [value ? "pinned" : "unpinned"],
};
/** The columns whose change a timeline item may name the login of. */
export const NAMED_COLUMNS: readonly string[] = Object.keys(KINDS_OF);

/** How much later than the issue's `updated_at` GitHub dates the timeline event of the same change of an issue field, measured on 2026-12-24. */
const FIELD_EVENT_DELAY_MS = { least: 2000, most: 3000 };
const isFieldChange = ({ kind }: TimelineItem): boolean => kind.startsWith("issue_field_");
/** When a timeline item's change was made, by the clock of the issue's `updated_at`. */
const madeAt = (item: TimelineItem): number => Date.parse(item.at) - (isFieldChange(item) ? FIELD_EVENT_DELAY_MS.least : 0);
/** Whether a change of an issue field set this value; one that does not say what it set matches none. */
export const didSet = ({ value }: TimelineItem, wanted: string | null): boolean => value !== undefined && (value?.trim().toLowerCase() ?? null) === (wanted?.trim().toLowerCase() ?? null);

/** When a change was made, as the remote's `updated_at` of the item tells time, which was `updatedAt` once the change was in it. */
export function changeTime(item: TimelineItem, updatedAt: string): string {
  if (!isFieldChange(item)) return item.at;
  const made = madeAt(item);
  return made < Date.parse(updatedAt) ? new Date(made).toISOString().replace(".000Z", "Z") : updatedAt;
}

/**
 * The newest timeline item that matches a changed column, made later than `after`, the remote time the
 * row held before, null on a first read, and not later than `until`, the remote time the change was read at: a later
 * one made a change that is not in what was read. A change of an issue field counts only where it names the priority's and set the value
 * read. Its event is later than `until`, so it need only be no later than `readAt`, when the remote was read; left out, the timeline was read
 * with the value. Null when none matches.
 */
export function newestChange(changed: Record<string, unknown>, timeline: readonly TimelineItem[] | undefined, after: unknown, until: unknown, readAt?: string): TimelineItem | null {
  const kinds = new Set(Object.entries(changed).flatMap(([column, value]) => KINDS_OF[column]?.(value) ?? []));
  const [from, to] = [after, until].map((time) => Date.parse(String(time)));
  const lastFieldEvent = readAt === undefined ? Infinity : Math.max(Date.parse(readAt), to! + FIELD_EVENT_DELAY_MS.most);
  let newest: TimelineItem | null = null;
  for (const item of kinds.size === 0 ? [] : (timeline ?? [])) {
    const isField = isFieldChange(item);
    if (isField && (item.field !== PRIORITY_FIELD || !didSet(item, changed.priority as string | null))) continue;
    if (!kinds.has(item.kind) || madeAt(item) <= from! || Date.parse(item.at) > (isField ? lastFieldEvent : to!)) continue;
    if (newest === null || madeAt(item) >= madeAt(newest)) newest = item;
  }
  return newest;
}

/**
 * The newest change of the priority since `after`, the issue's `updated_at` at a time it held `value`; null when the timeline names none.
 * The event of the change that set that value may itself be later than `after`: it, and any before it, is no change since.
 */
export function priorityChangeSince(value: string | null, timeline: readonly TimelineItem[] | undefined, after: string): TimelineItem | null {
  const since = (timeline ?? []).filter((item) => item.field === PRIORITY_FIELD && Date.parse(item.at) > Date.parse(after));
  const own = since.findLastIndex((item) => didSet(item, value) && Date.parse(item.at) <= Date.parse(after) + FIELD_EVENT_DELAY_MS.most);
  return since.slice(own + 1).at(-1) ?? null;
}

/**
 * The login of the newest matching change (newestChange); null when none matches, or the match names no login: it is never guessed.
 */
export function accountOfChange(changed: Record<string, unknown>, timeline: readonly TimelineItem[] | undefined, after: unknown, until: unknown, readAt?: string): string | null {
  return newestChange(changed, timeline, after, until, readAt)?.account ?? null;
}

/** Names the login of each change the syncer folded into this row with none, where the timeline has a match, by the rule a fold uses. Returns each login named, with the remote time its event carries. */
export function nameHeldChanges(store: Store, kind: MirrorKind, id: string, timeline: readonly TimelineItem[]): { login: string; at: string | null }[] {
  const named: { login: string; at: string | null }[] = [];
  const accounts: Record<string, string> = {};
  let held: unknown = null;
  let pinRead = false;
  for (const { id: eventId, type, data, actor, at } of store.history(id)) {
    const firstPin = !pinRead && "pinned" in data && !("remote_updated_at" in data);
    const after = firstPin ? null : held;
    held = data.remote_updated_at ?? held;
    pinRead ||= "pinned" in data;
    if (type !== "updated" || actor.kind !== "tmb" || actor.source !== "syncer" || actor.remote != null) continue;
    const account = accountOfChange(data, timeline, after, held ?? at, at);
    if (account === null) continue;
    accounts[eventId] = account;
    named.push({ login: account, at: typeof data.remote_updated_at === "string" ? data.remote_updated_at : null });
  }
  if (Object.keys(accounts).length > 0) store.mirror.nameAccounts(kind, id, accounts);
  return named;
}

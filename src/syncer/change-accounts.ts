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

/**
 * The newest timeline item that matches a changed column, made later than `after`, the remote time the
 * row held before, null on a first read, and not later than `until`, the remote time the change was read at: a later
 * one made a change that is not in what was read. A change of an issue field counts only where it names the priority's. Null when none matches.
 */
export function newestChange(changed: Record<string, unknown>, timeline: readonly TimelineItem[] | undefined, after: unknown, until: unknown): TimelineItem | null {
  const kinds = new Set(Object.entries(changed).flatMap(([column, value]) => KINDS_OF[column]?.(value) ?? []));
  const [from, to] = [after, until].map((time) => Date.parse(String(time)));
  let newest: TimelineItem | null = null;
  for (const item of kinds.size === 0 ? [] : (timeline ?? [])) {
    const at = Date.parse(item.at);
    if (item.kind.startsWith("issue_field_") && item.field !== PRIORITY_FIELD) continue;
    if (!kinds.has(item.kind) || at <= from! || at > to!) continue;
    if (newest === null || at >= Date.parse(newest.at)) newest = item;
  }
  return newest;
}

/**
 * The newest event that gave an issue field the value it holds, null for none; one whose event names no value counts by its kind. No time
 * of the issue bounds it: GitHub leaves an issue's `updated_at` as it was when only a field changes. Null when the timeline names none.
 */
export function fieldChange(field: string, value: string | null, timeline: readonly TimelineItem[] | undefined): TimelineItem | null {
  const kinds = value === null ? ["issue_field_removed"] : ["issue_field_added", "issue_field_changed"];
  return (timeline ?? []).findLast((item) => item.field === field && kinds.includes(item.kind) && (item.value === undefined || item.value?.toLowerCase() === value?.toLowerCase())) ?? null;
}

/** The later of two changes; null when neither is there. */
export const laterOf = (one: TimelineItem | null, other: TimelineItem | null): TimelineItem | null => (one === null || (other !== null && Date.parse(other.at) > Date.parse(one.at)) ? other : one);

/** The change of what a fold wrote into a row: the newest matching one (newestChange), the priority's by its own events (fieldChange). */
export function changeRead({ priority, ...changed }: Record<string, unknown>, timeline: readonly TimelineItem[] | undefined, after: unknown, until: unknown): TimelineItem | null {
  return laterOf(newestChange(changed, timeline, after, until), priority === undefined ? null : fieldChange(PRIORITY_FIELD, priority as string | null, timeline));
}

/**
 * The login of the newest matching change (newestChange); null when none matches, or the match names no login: it is never guessed.
 */
export function accountOfChange(changed: Record<string, unknown>, timeline: readonly TimelineItem[] | undefined, after: unknown, until: unknown): string | null {
  return newestChange(changed, timeline, after, until)?.account ?? null;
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
    const account = accountOfChange(data, timeline, after, held ?? at);
    if (account === null) continue;
    accounts[eventId] = account;
    named.push({ login: account, at: typeof data.remote_updated_at === "string" ? data.remote_updated_at : null });
  }
  if (Object.keys(accounts).length > 0) store.mirror.nameAccounts(kind, id, accounts);
  return named;
}

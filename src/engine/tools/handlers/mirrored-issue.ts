// What a change to a mirrored issue sends to its remote, and what the record takes of the answer. The Human's edit and the syncer's
// later try of one that waited both go through here, so the record reads the same whichever of them sent it.
import { isDeepStrictEqual } from "node:util";
import { type Actor, attributionColumns, type AttributionColumns, attributionOf, type FieldValue, isLive as isLiveChange, isReplaced, isPutBackUnderWay, isSameText, isSending, ISSUE_PRIORITIES, type MirroredRow, outcomeState, type PendingChange, PRIORITY_FIELD, priorityIn, readAttribution, readOwnAttribution, type RemoteEdit, type StateWithStatus, type Store, SYNCER, type TextField, type TextOwner, writeAttribution } from "../../record/index.ts";
import { keptBackfills } from "../../session/index.ts";
import { attributionOn, loginsOf, settingsByRepo } from "../../workspace/index.ts";
import { isMergedField, isSameMerged, type Merged, type MergedField, mergeValue, putOn, showsChange, unlessHeld } from "./value-merge.ts";
import { namesKey, recordableStatus, type RemoteIssueAnswer, type RemoteIssueEdit, type RemoteIssueField, wantedState, type WrittenValue } from "./common.ts";

export type TakenAnswer = Extract<RemoteIssueAnswer, { ok: true }>;

/** The account in force for the issue's repo, as the syncer's fold reads a post's attribution line by it. */
const accountOf = (store: Store, row: MirroredRow) => settingsByRepo(store)(row.repo_id).account;

/** Whether `after` is the row a transferred issue came back as in another repository: GitHub gives it another id and keeps its time. A duplicate a person marked was not made in another repository in the same second. */
export const isMovedTo = (before: MirroredRow, after: MirroredRow): boolean =>
  before.remote_gone_at !== null && after.remote_id !== null && String(before.remote).toLowerCase() !== String(after.remote).toLowerCase() && before.remote_created_at === after.remote_created_at;

/** Whether tmb posted an issue, also where that was before the issue was transferred: the fold links its new row to the old one as `duplicate_of` (Folder.replaced). */
function wasPosted(store: Store, issueId: string, passed: readonly string[] = []): boolean {
  if (store.pendingPosts.lastSent({ issueId }) !== null) return true;
  const row = store.mirror.rowOf("issue", issueId);
  if (row === null || row.remote_id === null) return false;
  return (store.getIssue(issueId)?.links ?? []).some((link) => {
    const before = link.kind === "duplicate_of" && link.issueId === issueId && !passed.includes(link.targetId) ? store.mirror.rowOf("issue", link.targetId) : null;
    return before !== null && isMovedTo(before, row) && wasPosted(store, before.id, [...passed, issueId]);
  });
}

/** The logins whose posts are read as the account's own on an issue `author` opened, of those in force: one tmb posted is its own, whoever gh was signed in as. `issueId` is null for one the record does not hold. */
export function loginsOnIssue(store: Store, issueId: string | null, author: string | null, logins: ReadonlySet<string> | null): ReadonlySet<string> | null {
  if (issueId === null || author === null || logins?.has(author.toLowerCase()) === true) return logins;
  return wasPosted(store, issueId) ? new Set([...(logins ?? []), author.toLowerCase()]) : logins;
}

export const loginsOnRow = (store: Store, row: MirroredRow): ReadonlySet<string> | null => loginsOnIssue(store, row.id, typeof row.remote_author === "string" ? row.remote_author : null, loginsOf(accountOf(store, row)));

/** The logins whose texts on `remote` are the user's: `logins`, those of the `account` setting, else the one gh was seen signed in as there; null while neither is known. */
export const userLogins = (store: Store, remote: string, logins: ReadonlySet<string> | null): ReadonlySet<string> | null => logins ?? loginsOf(keptBackfills(store, remote).account);

/**
 * The logins whose edits of the text of an issue or a comment are the user's own, where that text is the user's; null where it is somebody
 * else's. `logins` are those of `userLogins`. A note or a decision with a place on the remote was posted by tmb, so it is the user's whoever gh was signed in as.
 */
export function loginsOfText(store: Store, kind: "issue" | "comment", row: MirroredRow, logins: ReadonlySet<string> | null): ReadonlySet<string> | null {
  if (logins === null) return null;
  if (kind === "comment" && row.kind !== "comment") {
    const sender = store.pendingPosts.lastSent({ commentId: row.id })?.sent?.sender;
    return typeof sender === "string" ? new Set([...logins, sender.toLowerCase()]) : logins;
  }
  const author = typeof row.remote_author === "string" ? row.remote_author : null;
  const own = kind === "issue" ? loginsOnIssue(store, row.id, author, logins) : logins;
  return author !== null && own?.has(author.toLowerCase()) === true ? own : null;
}

/** A text of an issue or a comment as the remote shows it. `address` is the item's there, `remoteUpdatedAt` its update time. */
export type ShownText = { field: TextField; theirs: string; attribution: AttributionColumns; address: string; remoteUpdatedAt: string | null };

/**
 * The one rule for a text the remote shows, whichever way it came in: answers whether the row keeps its own. It does where that text is the
 * user's and the remote's is another one: who made that edit is asked first, and until then it is noted (`remote_edits`). It takes the remote's
 * where that is what a send of the user's own asked for whose answer never came. `row` names the text's writer, and `logins` are those of `userLogins`.
 */
export function keepsText(store: Store, kind: "issue" | "comment", row: MirroredRow, logins: ReadonlySet<string> | null, { theirs, ...shown }: ShownText): boolean {
  const owner: TextOwner = kind === "issue" ? { issueId: row.id } : { commentId: row.id };
  const isTaken = loginsOfText(store, kind, row, logins) === null || (kind === "issue" && isOwnSend(store, row.id, shown.field, theirs));
  if (!isTaken) return store.remoteEdits.arrive(SYNCER, owner, { ...shown, theirs, inForce: String(row[shown.field] ?? "") });
  store.remoteEdits.end(SYNCER, owner, shown.field);
  return false;
}

/** Whether a text of an issue on the remote is another than the user's own in the record, so that somebody else may have made it; never one of a text that is not the user's. */
export function mayBeOthers(store: Store, row: MirroredRow, field: TextField, theirs: string): boolean {
  return ownLogins(store, row) !== null && !isSameText(field, String(row[field] ?? ""), theirs) && !isOwnSend(store, row.id, field, theirs);
}

/** The logins whose edits of an issue's title and body are the user's own; null where the issue is somebody else's. */
export const ownLogins = (store: Store, row: MirroredRow): ReadonlySet<string> | null => loginsOfText(store, "issue", row, userLogins(store, String(row.remote), loginsOf(accountOf(store, row))));

/** Whether a text is one that a send of the user's own asked for and whose answer never came. */
const isOwnSend = (store: Store, issueId: string, field: TextField, text: string): boolean =>
  store.remoteGuards.get(issueId, field)?.sent === true && store.pendingChanges.list(issueId).some((change) => change.field === field && change.sendingUntil !== null && isSameText(field, String(change.value), text));

/**
 * Takes the remote's text of an edit into its row with its attribution, by an event that names `login`, who made it. `began` is from when the
 * remote showed that text, null where it is not known. Answers the row as it was.
 */
export function takeEdit(store: Store, edit: RemoteEdit, login: string | null, began: string | null): MirroredRow {
  const { field, theirs, attribution, issueId, commentId, remoteUpdatedAt } = edit;
  const [kind, id] = issueId === null ? (["comment", commentId!] as const) : (["issue", issueId] as const);
  const before = store.mirror.rowOf(kind, id)!;
  store.mirror.takeEditedText({ ...SYNCER, ...(login === null ? {} : { remote: login }) }, kind, id, field === "title" ? { title: theirs } : { body: theirs, ...attribution }, remoteUpdatedAt);
  if (kind === "issue" && field === "body" && began !== null) followBody(store, SYNCER, id, theirs, began);
  return before;
}

export const isTextField = (field: string): field is TextField => field === "title" || field === "body";

/** Why no change to a text of the user's is sent while the text they kept is on its way back to the remote, which could land after it; null when it is not. */
export function heldByPutBack(store: Store, issueId: string, field: string, now: number = Date.now()): string | null {
  const edit = isTextField(field) ? store.remoteEdits.liveOf({ issueId }, field) : null;
  return edit === null || !isPutBackUnderWay(edit, now) ? null : `the ${field} you kept is being put back on GitHub now, so it waits until that is over`;
}

/** Why no change to a text of the user's is sent while the remote holds another one that they have not answered; null when nothing holds it. */
export function heldByEdit(store: Store, issueId: string, field: string): string | null {
  const edit = isTextField(field) ? store.remoteEdits.liveOf({ issueId }, field) : null;
  return edit === null || edit.state === "kept" ? null : `GitHub holds another ${field}, which may be somebody else's edit, so it waits until that is settled`;
}

/**
 * A new body as it is sent. The stored text lost its attribution line, so the body carries it again, unless it ends with its own; none
 * with no account set. With the repo's `attribution` false the body is sent with no line, its own taken off.
 */
export function sentBody(store: Store, row: MirroredRow, body: string): string {
  const own = readAttribution(body);
  if (!attributionOn(settingsByRepo(store)(row.repo_id))) return own?.text ?? body;
  const line = accountOf(store, row) ? attributionOf(row) : null;
  // A planner's own with no family known has no line to write.
  if (line === null || own !== null || (line.decidedBy === "planner" && line.family === null)) return body;
  return writeAttribution(body, line);
}

/** The title and the body the remote shows, each with the columns a row takes it by. */
export function textsOf(store: Store, row: MirroredRow, { title, body, author }: TakenAnswer["issue"]): { field: TextField; theirs: string; attribution: AttributionColumns; columns: Record<string, unknown> }[] {
  const read = readOwnAttribution({ author, body }, loginsOnRow(store, row));
  const attribution = attributionColumns(read);
  const text = read?.text ?? body;
  return [
    { field: "title", theirs: title, attribution: attributionColumns(null), columns: { title } },
    { field: "body", theirs: text, attribution, columns: { body: text, ...(read === null ? {} : attribution) } },
  ];
}

/**
 * Writes what the remote holds of these fields after a change into the issue's row, as `actor`; nothing when the row already says it. A title
 * or a body is the user's only where it is the very one `asked` for; any other is one the remote showed, for `keepsText` to say.
 */
export function recordAnswer(store: Store, actor: Actor, row: MirroredRow, fields: ReadonlySet<RemoteIssueField>, answer: TakenAnswer, asked: Pick<RemoteIssueEdit, TextField> = {}): void {
  const held = answer.issue;
  const after: Record<string, unknown> = {};
  if (fields.has("state") || fields.has("status")) Object.assign(after, { state: held.state, state_reason: held.stateReason, ...recordableStatus(held) });
  if (fields.has("milestone")) after.milestone_id = held.milestoneRemoteId === null ? null : (store.mirror.findMirrored("milestone", held.milestoneRemoteId)?.id ?? null);
  // Labels, type and assignees are stored as the syncer's fold stores them: the remote's own lists and name.
  if (fields.has("labels") && held.labels !== undefined) after.labels = held.labels;
  if (fields.has("assignees") && held.assignees !== undefined) after.assignees = held.assignees;
  if (fields.has("type") && held.type !== undefined) after.type = held.type;
  // Read again after the wait: a poll may have brought the same change in meanwhile.
  const now = store.mirror.rowOf("issue", row.id) ?? row;
  if (fields.has("priority") && held.fields !== undefined) Object.assign(after, priorityColumns(now, held.fields));
  const logins = userLogins(store, String(now.remote), loginsOf(accountOf(store, now)));
  for (const { field, columns, ...text } of textsOf(store, now, held)) {
    const isAsked = fields.has(field) && asked[field] !== undefined && isSameText(field, asked[field], text.theirs);
    // The user's own text took the place of whatever edit stood there.
    if (isAsked) store.remoteEdits.end(SYNCER, { issueId: row.id }, field);
    const isKept = !isAsked && keepsText(store, "issue", now, logins, { field, ...text, address: String(now.remote_url ?? ""), remoteUpdatedAt: held.remoteUpdatedAt });
    if (fields.has(field) && !isKept) Object.assign(after, columns);
  }
  // An open issue that was reopened before this write, which only its reason tells: somebody else did, whoever wrote now.
  const before = answer.wrote?.find(({ field }) => field === "state")?.before.value as StateWithStatus | undefined;
  if (answer.wrote !== undefined && after.state === "open" && after.state_reason === "reopened" && now.state === "open" && now.state_reason !== "reopened" && before?.state !== "closed") {
    store.mirror.updateMirrored(SYNCER, "issue", row.id, { state_reason: after.state_reason });
    now.state_reason = after.state_reason;
  }
  // A list or an object is stored as JSON text, so it is compared by what it says.
  const same = (stored: unknown, value: unknown) => (typeof value === "object" && value !== null ? typeof stored === "string" && isDeepStrictEqual(JSON.parse(stored), value) : (stored ?? null) === value);
  const data = Object.fromEntries(Object.entries(after).filter(([column, value]) => !same(now[column], value)));
  // A status always goes with its category, in one event.
  if (data.status !== undefined) data.status_category = after.status_category;
  // The remote's time moves only when the record missed nothing before the write, so the next sync still takes the issue as changed (issue-status.ts).
  // Neither does it where the answer shows another body than the record: somebody changed it right before the write.
  const isBodyRead = fields.has("body") || answer.wrote === undefined || isSameBody(held.body, String(now.body ?? ""));
  const nothingUnread = answer.remoteUpdatedAtBeforeWrite !== undefined && answer.remoteUpdatedAtBeforeWrite === now.remote_updated_at && isBodyRead;
  if (Object.keys(data).length > 0) store.mirror.updateMirrored(actor, "issue", row.id, { ...data, ...(nothingUnread ? { remote_updated_at: held.remoteUpdatedAt } : {}) });
}

/** Whether two bodies say the same on the remote: whatever their line endings, their trailing white space and the attribution line of the account's post. */
export const isSameBody = (one: string, other: string): boolean => isSameText("body", one, other);

/** Whether two values the record stores of a field say the same; a list in any order. */
function isSameStored(one: FieldValue, other: FieldValue): boolean {
  const key = (value: FieldValue) => (value === null || typeof value === "string" ? JSON.stringify(value) : "length" in value ? namesKey(value) : JSON.stringify([value.state, value.status ?? null]));
  return key(one) === key(other);
}

/**
 * A value tmb itself wrote is not somebody else's change. Once a write of tmb's landed, each waiting change of a field it set, on its way or
 * not, takes the value now held as the one it replaces. It does where the Human asked for it after one of the changes the write `sent`: they
 * had seen the value that one replaced, though the record may not have read it. It does too where the value it was to replace until then is
 * the one the write replaced; else somebody changed the field in between, and the change is judged against its own base as ever. A change in
 * conflict stays the Human's to answer. One of a list or a body asked for later is first merged with what the write found on the remote
 * (`followOwnMerge`). `wasGuarded` says of a field whether its value was guarded before that write. An answer that says what it wrote shows the body too, as a read that began at `began` (`followBody`).
 */
export function followOwnWrite(store: Store, actor: Actor, issueId: string, { issue, wrote }: TakenAnswer, sent: readonly PendingChange[], began: string, wasGuarded: (field: string) => boolean = () => false): void {
  for (const change of store.pendingChanges.live(issueId)) {
    const { id, field, state, base, theirs } = change;
    const written = wrote?.find((each) => each.field === field);
    if (written === undefined || state === "conflict") continue;
    const { before, after } = written;
    const landed = sent.find((each) => each.field === field && each.id < id);
    const isLater = landed !== undefined;
    if (isLater && isMergedField(field)) {
      followOwnMerge(store, actor, change, written, issue.remoteUpdatedAt, { isGuarded: wasGuarded(field), before: landed.id, isWhole: landed.theirs?.token === before.token });
      continue;
    }
    // With a token the change waits to replace the value the Human answered, not its base.
    if (theirs !== null && theirs.token !== null) {
      if (isLater || theirs.token === before.token) store.pendingChanges.update(actor, id, { base: after.value, theirs: { value: after.value, changedAt: issue.remoteUpdatedAt, changedBy: null, token: after.token } });
    } else if (isLater || (base !== undefined && isSameStored(base, before.value))) store.pendingChanges.update(actor, id, { base: after.value });
  }
  const own = sent.find(({ field }) => field === "body");
  if (wrote !== undefined || own !== undefined) followBody(store, actor, issueId, issue.body, began, own?.id);
}

/** The value a change replaces: with a token, the one the Human answered, else its base. */
export const replacedBy = ({ base, theirs }: Pick<PendingChange, "base" | "theirs">): FieldValue | undefined => (theirs !== null && theirs.token !== null ? theirs.value : base);

/**
 * The merge of an edit with the value the record holds, and the edit as the user made it: the value `typed` over `given`, and `over`, the
 * value their change starts from, which is older than `given` where that is a change of their own.
 */
export type TypedEdit = Merged & { typed: FieldValue; given: FieldValue; over: FieldValue };

/**
 * An edit typed over `given` as one made over `held`, the value the record has now. Where `given` is a change of the user's own, what the
 * record does not show of it yet is put on `held` first (`ownChange`). One in conflict, or a body git cannot merge, keeps the text as typed,
 * and `over` is the value it is then to replace.
 */
export function mergeTyped(store: Store, issueId: string, field: MergedField, { given, mine, held }: { given: FieldValue; mine: FieldValue; held: FieldValue }): TypedEdit {
  if (isSameMerged(field, given, held)) return { value: mine, isConflict: false, typed: mine, given, over: given };
  const own = ownChange(store, issueId, field, given, held);
  const shown = (own?.unread ?? []).reduce<Merged | null>((value, part) => (value === null || value.isConflict ? value : putOn(field, part.base, part.value, value.value)), { value: held, isConflict: false });
  const merged = shown === null || shown.isConflict ? null : mergeValue(field, given, mine, shown.value);
  return { ...unlessHeld(field, merged ?? { value: mine, isConflict: true }, held), typed: mine, given, over: own?.from ?? given };
}

/** A change as it is now, and as each of its events left it. */
type KeptChange = { now: PendingChange; versions: { eventId: string; change: PendingChange }[] };
/** What a change made of the value it replaced, or a part of that, and whether a value shows it. */
type ChangePart = { base: FieldValue; value: FieldValue; isIn: (value: FieldValue | undefined) => boolean };

/**
 * The newest change of the user's that held the value `given` at any time, typed or merged: the value it replaced when it did, and the parts
 * of it that the record is still to take. Null where there is none, where it was taken back or refused, and where no part is left.
 */
function ownChange(store: Store, issueId: string, field: MergedField, given: FieldValue, held: FieldValue): { from: FieldValue | undefined; unread: ChangePart[] } | null {
  const changes = store.pendingChanges.list(issueId).filter((change) => change.field === field).map((now) => ({ now, versions: store.pendingChanges.versions(now.id) }));
  const at = changes.findLastIndex(({ now, versions }, index) => versions.some(({ change }) => isSameMerged(field, change.value, given)) && isWished(now, changes.slice(index + 1).map((newer) => newer.now)));
  if (at === -1) return null;
  const { now, versions } = changes[at]!;
  const isUnanswered = now.state === "waiting" || now.state === "conflict";
  const unread = partsOf(field, changes[at]!).filter((part) => !part.isIn(held) && (isUnanswered || !isTakenOff(store, field, changes, at, part)));
  return unread.length === 0 ? null : { from: replacedBy(versions.findLast(({ change }) => isSameMerged(field, change.value, given))!.change), unread };
}

/** The parts a change is judged by: each name of a list by itself, a body as a whole. A body shows it too where it is a text the change held. */
function partsOf(field: MergedField, { now, versions }: KeptChange): ChangePart[] {
  const base = replacedBy(now);
  if (base === undefined) return [];
  if (!isList(base) || !isList(now.value)) {
    // Each look runs git, and a value is what one change left and the next replaced.
    const seen = new Map<FieldValue, boolean>();
    const look = (value: FieldValue) => versions.some(({ change }) => isSameMerged(field, change.value, value)) || showsChange(field, base, now.value, value);
    return [{ base, value: now.value, isIn: (value) => value !== undefined && (seen.get(value) ?? seen.set(value, look(value)).get(value)!) }];
  }
  const without = (names: readonly string[], others: readonly string[]) => names.filter((name) => !hasName(others, name));
  const named = (name: string, isAdded: boolean): ChangePart => ({ base: isAdded ? [] : [name], value: isAdded ? [name] : [], isIn: (value) => value !== undefined && isList(value) && hasName(value, name) === isAdded });
  return [...without(now.value, base).map((name) => named(name, true)), ...without(base, now.value).map((name) => named(name, false))];
}

const isWithdrawn = (change: PendingChange): boolean => change.state === "refused" || (change.state === "discarded" && !isReplaced(change));

/** Whether the user still wants a change: not one refused or taken back, itself or in the newer one that took its place. */
function isWished(change: PendingChange, newer: readonly PendingChange[]): boolean {
  if (!isReplaced(change)) return isLiveChange(change) || change.state === "applied";
  const at = newer.findIndex(({ state }) => state !== "refused");
  return at === -1 || newer[at]!.state === "applied_in_part" || isWished(newer[at]!, newer.slice(at + 1));
}

/**
 * Whether the record showed a part of the change `at` since it was last asked for, so that it was taken off there on purpose. Not where a
 * newer edit of the user's took it out that was typed over a value without it. What only a late answer took out of the record is still on
 * the remote, whose value every edit is merged with.
 */
function isTakenOff(store: Store, field: MergedField, changes: readonly KeptChange[], at: number, { isIn }: ChangePart): boolean {
  const newer = changes.slice(at + 1).filter((each) => !isWithdrawn(each.now));
  const added = newer.findLastIndex((each) => !isIn(replacedBy(each.now)) && isIn(each.now.value));
  const since = (newer[added] ?? changes[at]!).versions[0]!.eventId;
  if (!store.history(changes[at]!.now.issueId).some(({ id, data }) => id > since && field in data && isIn(data[field] as FieldValue))) return false;
  const takesOut = (change: PendingChange) => isIn(replacedBy(change)) && !isIn(change.value);
  return !newer.slice(added + 1).some((each) => takesOut(each.now) && !takesOut(each.versions[0]!.change));
}

/** The mark of a change that no run is sending any more. One whose run was killed before it sent anything has none: a send guards the value with the same mark. */
export const sentUntil = (store: Store, { issueId, field, state, sendingUntil }: PendingChange): string | null =>
  state !== "sending" || store.remoteGuards.get(issueId, field)?.setAt === sendingUntil ? sendingUntil : null;

/**
 * A change merged with the value the remote holds; null where it cannot be. The one rule for the base: a change is merged from the value it was
 * made over (`replacedBy`), and what the user's own older sends made of the remote's value since is no change of somebody else's, so it is
 * taken out of `held` first, the newest send first. Names are told apart one by one. A text is only where it is exactly what such a send asked
 * for or replaced: any other is not merged, and the user is asked about their own text as a whole, which is then to replace all of `held`.
 * So it is where such a send stood for somebody else's text, which a merge would bring back as the user's. `from` is the base of what the merge gives.
 * Where the value is not guarded, no such send is in doubt. Only sends older than `before` count.
 */
export function mergeOnto(store: Store, change: PendingChange, held: FieldValue, { isGuarded, before = change.id }: { isGuarded: boolean; before?: string }): (Merged & { from: FieldValue }) | null {
  const { field, value } = change;
  const base = replacedBy(change);
  if (!isMergedField(field) || base === undefined) return null;
  const whole = () => ({ value, isConflict: !isSameMerged(field, value, held), from: held });
  let theirs = held;
  for (const older of isGuarded ? unseenSends(store, change, before) : []) {
    const replaced = replacedBy(older);
    const isExact = replaced !== undefined && [older.value, replaced].some((each) => isSameMerged(field, each, theirs));
    if (field === "body" && !isExact) return whole();
    const without = replaced === undefined ? null : mergeValue(field, older.value, theirs, replaced);
    if (without === null) return null;
    theirs = without.value;
  }
  if (field === "body" && theirs !== held && mayBeOthers(store, store.mirror.rowOf("issue", change.issueId)!, field, String(theirs))) return whole();
  const merged = mergeValue(field, base, value, theirs);
  return merged && { ...merged, from: theirs };
}

/** The user's older sends of the value that the remote may hold and the value `change` was made over does not show, the newest first. */
function unseenSends(store: Store, change: PendingChange, before: string): PendingChange[] {
  const { issueId, field, theirs, askedAt, baseUpdatedAt } = change;
  const base = replacedBy(change);
  const token = theirs?.token ?? null;
  const shown = token === null ? null : store.pendingChanges.shownWith(issueId, field, token);
  if (base === undefined || (token !== null && shown === null)) return [];
  const unseen: PendingChange[] = [];
  for (const older of store.pendingChanges.list(issueId).reverse()) {
    if (older.field !== field || older.id >= before) continue;
    // The value a conflict showed was read once every send before it was over.
    if (shown !== null && older.id <= shown.changeId) break;
    const until = sentUntil(store, older);
    if (until === null) continue;
    if (shown === null) {
      const isAnswered = (older.state === "applied" || older.state === "applied_in_part") && until <= askedAt;
      const isRead = older.baseUpdatedAt !== baseUpdatedAt && baseUpdatedAt !== null && Date.parse(until) < Date.parse(baseUpdatedAt);
      if (isAnswered || isRead) break;
    }
    const landed = mergeValue(field, replacedBy(older), older.value, base);
    if (landed === null || landed.isConflict || !isSameMerged(field as MergedField, landed.value, base)) unseen.push(older);
  }
  return unseen;
}

/**
 * A list or a body the Human asked for after the change a write of tmb's sent, once that write landed at `landedAt`. It takes the place of
 * that change, and not of what the write found on the remote and merged in: it is brought onto that value, and then replaces the one the
 * write left. One asked for over a value the record read after the write landed has seen both, and one that cannot be merged is
 * left for the next sync to compare, so nothing of the remote's is replaced unseen. A text of somebody else's that the write replaced whole, as
 * the user chose (`isWhole`), is not merged in.
 */
function followOwnMerge(store: Store, actor: Actor, change: PendingChange, { before, after }: WrittenValue, landedAt: string, { isWhole, ...sends }: { isGuarded: boolean; before: string; isWhole: boolean }): void {
  const { id, issueId, field, base, baseUpdatedAt, theirs } = change;
  const isAnswered = theirs !== null && theirs.token !== null;
  const isLandingRead = !isAnswered && base != null && isMergedField(field) && !isSameMerged(field, base, before.value) && baseUpdatedAt !== null && Date.parse(baseUpdatedAt) >= Date.parse(landedAt);
  const isOthers = isWhole && field === "body" && ownLogins(store, store.mirror.rowOf("issue", issueId)!) !== null;
  const merged = isLandingRead ? null : isOthers ? { value: change.value, isConflict: false } : mergeOnto(store, change, before.value, sends);
  if (merged === null) return;
  const held = { value: after.value, changedAt: landedAt, changedBy: null, token: after.token };
  if (!merged.isConflict) return store.pendingChanges.update(actor, id, { value: merged.value, base: after.value, ...(isAnswered ? { theirs: held } : {}) });
  store.pendingChanges.update(actor, id, { value: merged.value, base: after.value, theirs: held, state: "conflict", why: BOTH_CHANGED });
  store.remoteGuards.set(issueId, field, { setAt: new Date().toISOString(), sent: false, read: false });
}
/** Why a change waits for the Human where no earlier send of tmb's plays a part. */
export const BOTH_CHANGED = "GitHub's value was changed too, so it waits for your answer";

/**
 * What a read of the issue that began at `began` and showed `body` says of the ticks the Human asked for, by their marks (`mayHaveLanded`). One they
 * still ask for that the record takes from it has settled the outcomes, whatever becomes of it later. Once an outcome is unticked, one whose send
 * was over by then settled nothing that holds now, so its mark goes; so does that of one asked for before `own`, the change whose write
 * landed, whatever the clock did. While the record still shows every outcome settled, the marks stay as they settled them.
 */
export function followBody(store: Store, actor: Actor, issueId: string, body: string, began: string, own = ""): void {
  const isSettled = (text: string): boolean => outcomeState(text).state === "settled";
  const shown = String(store.mirror.rowOf("issue", issueId)?.body ?? "");
  if (isSettled(shown)) {
    const asked = store.pendingChanges.newest(issueId).find(({ field }) => field === "body");
    if (asked?.sendingUntil === null && isSameBody(asked.value as string, shown)) store.pendingChanges.update(actor, asked.id, { sendingUntil: began });
  } else if (!isSettled(body)) {
    for (const change of store.pendingChanges.list(issueId)) {
      const { id, field, value, sendingUntil } = change;
      if (field === "body" && isSettled(value as string) && sendingUntil !== null && (sendingUntil < began || (id < own && !isSending(change, Date.now())))) store.pendingChanges.update(actor, id, { sendingUntil: null });
    }
  }
}

/** Whether a write changed the value the remote holds. */
export const hasMoved = ({ before, after }: WrittenValue): boolean => !isSameStored(before.value, after.value);

/**
 * Whether the remote took a part of `edit`, a value it now holds otherwise: this write changed what it holds, or it holds a part of it,
 * from before the write or not, that the `older` change would undo. So an older change is never sent over what the Human asked for later,
 * while one the remote took nothing of leaves it. A list's parts are its names, a state with its status has those two, and any other value
 * has none.
 */
export function isTakenInPart(edit: FieldValue, older: FieldValue, written: WrittenValue): boolean {
  if (hasMoved(written)) return true;
  const held = written.after.value;
  if (isList(edit) && isList(older) && isList(held)) {
    return held.some((name) => hasName(edit, name) && !hasName(older, name));
  }
  if (!isPair(edit) || !isPair(older) || !isPair(held)) return false;
  return (["state", "status"] as const).some((part) => edit[part] !== undefined && edit[part] === held[part] && older[part] !== undefined && older[part] !== edit[part]);
}
const isList = (value: FieldValue): value is readonly string[] => Array.isArray(value);
const hasName = (list: readonly string[], name: string): boolean => list.some((each) => each.toLowerCase() === name.toLowerCase());
const isPair = (value: FieldValue): value is StateWithStatus => typeof value === "object" && value !== null && !isList(value);

/**
 * The `priority` and the `fields` of a row whose remote now holds the fields `held`, one always with the other: of `fields` only the
 * `Priority` moves, so what else changed there still comes in with a sync. Nothing for a priority off tmb's list, which only the syncer may write.
 */
function priorityColumns(row: MirroredRow, held: Readonly<Record<string, string>>): { priority?: string | null; fields?: Record<string, unknown> } {
  const priority = priorityIn(held);
  if (priority !== null && !(ISSUE_PRIORITIES as readonly string[]).includes(priority)) return {};
  if (typeof row.fields !== "string") return { priority, fields: held };
  const { [PRIORITY_FIELD]: _before, ...others } = JSON.parse(row.fields) as Record<string, unknown>;
  return { priority, fields: priority === null ? others : { ...others, [PRIORITY_FIELD]: held[PRIORITY_FIELD] } };
}

/** A field the remote answered without taking its change: `names` is what it holds instead, in the words a person is shown, null when its answer leaves the field out. An agent can read them, so of a title or a body, which may be a stranger's, they say only that it is another. */
export type NotTaken = { field: RemoteIssueField; names: readonly string[] | null };

/** The most characters of a text a conflict's refusal repeats; a longer one, or one of several lines, is cut to its first line. */
const SHOWN_TEXT_MAX = 100;
/** A text as a conflict's refusal shows it to the Human: a long one, or one of several lines, by its first line and length. */
export function shownText(text: string): string {
  const [first = ""] = text.split(/\r?\n/);
  return first === text && text.length <= SHOWN_TEXT_MAX ? JSON.stringify(text) : `${JSON.stringify(first.slice(0, SHOWN_TEXT_MAX))}... (${text.length} characters)`;
}

/**
 * The fields of `edit` the remote did not take, though it answered with no error: it drops a change to the milestone, labels, assignees or
 * type when the account has no push access. Every field an edit can name is compared, the status before its state.
 */
export function notTaken(store: Store, edit: RemoteIssueEdit, held: TakenAnswer["issue"]): NotTaken[] {
  const found: NotTaken[] = [];
  const named = (value: string | null) => (value === null ? [] : [value]);
  const refuse = (field: RemoteIssueField, names: NotTaken["names"]) => void found.push({ field, names });
  if (edit.status !== undefined && recordableStatus(held).status !== edit.status) refuse("status", held.statusLeftOut ? null : named(held.status));
  const state = wantedState(edit)?.state;
  if (state !== undefined && held.state !== state) refuse("state", [held.state]);
  if (edit.title !== undefined && held.title.trim() !== edit.title.trim()) refuse("title", ["another title"]);
  if (edit.body !== undefined && !isSameBody(held.body, edit.body)) refuse("body", held.body === "" ? [] : ["another description"]);
  const milestone = edit.milestone === null ? null : edit.milestone?.remoteId;
  if (milestone !== undefined && held.milestoneRemoteId !== milestone) {
    const title = held.milestoneRemoteId === null ? undefined : store.mirror.findMirrored("milestone", held.milestoneRemoteId)?.title;
    refuse("milestone", named(typeof title === "string" ? title : held.milestoneRemoteId));
  }
  const compare = (field: RemoteIssueField, asked: readonly string[], answered: readonly string[] | undefined) => {
    if (answered === undefined) refuse(field, null);
    else if (namesKey(answered) !== namesKey(asked)) refuse(field, answered);
  };
  if (edit.labels !== undefined) compare("labels", edit.labels, held.labels);
  if (edit.assignees !== undefined) compare("assignees", edit.assignees, held.assignees);
  if (edit.type !== undefined) compare("type", named(edit.type), held.type === undefined ? undefined : named(held.type));
  if (edit.priority !== undefined) compare("priority", named(edit.priority), held.fields === undefined ? undefined : named(priorityIn(held.fields)));
  return found;
}

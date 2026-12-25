// A change of the Human's to a mirrored issue that its remote did not take at once is kept until it is settled: the syncer tries a
// waiting one again after it read the issues, the remote's newer change wins over it, and one that is newer than the remote's waits
// for the Human. Nothing here sends a value the Human did not type, sends a field twice at a time, or leaves a change with no row
// that says what became of it.
import { dirname } from "node:path";
import { GH_TIMEOUT_MS, messageOf } from "../../platform/index.ts";
import { type Actor, changeUnit, HUMAN, type MirroredRow, type NewPendingChange, outcomeState, type PendingChange, type Store, SYNCER } from "../../record/index.ts";
import { loginsOf, readSettings, settingsOf, syncOf } from "../../workspace/index.ts";
import { HandlerError, type ShownPendingChange } from "../errors.ts";
import type { BeforeSend, RemoteIssueBase, RemoteIssueConflict, RemoteIssueEdit, RemoteIssueField, RemoteIssueTarget, RemoteIssueWriter } from "./common.ts";
import { BIDIRECTIONAL_FIELDS, fieldsNotSent } from "./fields-sent.ts";
import { closeBlockingTasks, closeIssuesIfDone } from "./issue-close.ts";
import { accountOf, notTaken, recordAnswer, sentBody, type TakenAnswer } from "./mirrored-issue.ts";

type Value = PendingChange["value"];

/** How long a send that has started may still reach the remote: the time limit of the three requests it makes at most, the priority's being apart, and one more. */
export const SENDING_MS = 4 * GH_TIMEOUT_MS;

const list = (fields: readonly string[]): string => fields.join(", ");

/** The values an edit asks for, by field, as a row keeps them; `body` as it was typed. */
function valuesOf(edit: RemoteIssueEdit): Map<RemoteIssueField, Value> {
  const { title, body, state, status, milestone, type, labels, assignees, priority } = edit;
  const values = { title, body, state, status, milestone: milestone === null ? null : milestone?.remoteId, type, labels, assignees, priority };
  return new Map(Object.entries(values).flatMap(([field, value]) => (value === undefined ? [] : [[field as RemoteIssueField, value]])));
}

/** The issue's live changes to any of `fields`, a state with its status. */
const liveOf = (store: Store, issueId: string, fields: Iterable<string>): PendingChange[] => {
  const units = new Set([...fields].map(changeUnit));
  return store.pendingChanges.live(issueId).filter((change) => units.has(changeUnit(change.field)));
};

const isSending = (change: PendingChange, now: number): boolean => change.sendingUntil !== null && Date.parse(change.sendingUntil) > now;

/** Refuses an edit, or an answer, while an earlier change of the same field is on its way to the remote: whichever landed last would win unseen. */
function refuseWhileSending(changes: readonly PendingChange[], issueId: string): void {
  const sending = changes.filter((change) => isSending(change, Date.now()));
  if (sending.length === 0) return;
  throw new HandlerError("refused", `issue ${issueId} was not changed: an earlier change to its ${list(sending.map(({ field }) => field))} is being sent to GitHub now. Try again in a minute.`);
}

/** Marks these fields' live changes as being sent; false, with nothing marked, when one already is. */
function startSending(store: Store, actor: Actor, changes: readonly PendingChange[], now: number): boolean {
  if (changes.some((change) => isSending(change, now))) return false;
  const sendingUntil = new Date(now + SENDING_MS).toISOString();
  for (const { id } of changes) store.pendingChanges.update(actor, id, { sendingUntil });
  return true;
}

/** The Human's edit of a mirrored issue, as its waiting changes see it: `base` is what the record holds of each field now, and `claimed` is set once its own send started. */
export type HumanEdit = { row: MirroredRow; edit: RemoteIssueEdit; base: RemoteIssueBase; actor: Actor; claimed?: true };

/** For the Human's own send: holds the syncer off an earlier change of the same fields, and is held off by a send of one. */
export const claimForEdit = (store: Store, asked: HumanEdit): BeforeSend => () => {
  const started = store.transaction(() => startSending(store, asked.actor, liveOf(store, asked.row.id, valuesOf(asked.edit).keys()), Date.now()));
  if (started) asked.claimed = true;
  return started;
};

/** Ends the claim of a send the remote refused for good, so the earlier changes wait on as they were. */
export function releaseClaim(store: Store, { row, edit, actor, claimed }: HumanEdit): void {
  if (claimed) store.transaction(() => liveOf(store, row.id, valuesOf(edit).keys()).forEach(({ id }) => store.pendingChanges.update(actor, id, { sendingUntil: null })));
}

/**
 * Keeps an edit the remote did not take: every field waits for `why`, but one in conflict, with its state or status beside it, which
 * waits for the Human. It takes the place of an earlier change to the same field.
 */
export function keepEdit(store: Store, { row, edit, base, actor, claimed }: HumanEdit, why: string, conflicts: readonly RemoteIssueConflict[] = []): void {
  const values = valuesOf(edit);
  const askedAt = new Date().toISOString();
  const baseUpdatedAt = readAt(row);
  const inConflict = new Map(conflicts.map((conflict) => [changeUnit(conflict.field), conflict.field]));
  store.transaction(() => {
    const earlier = liveOf(store, row.id, values.keys());
    if (!claimed) refuseWhileSending(earlier, row.id);
    for (const [field, value] of values) {
      const change: NewPendingChange = { issueId: row.id, field, value, base: base[field], baseUpdatedAt, askedAt, state: "waiting", why, theirs: null };
      const conflict = conflicts.find((each) => each.field === field);
      const beside = inConflict.get(changeUnit(field));
      if (conflict !== undefined) Object.assign(change, { state: "conflict", why: null, theirs: theirsOf(conflict) });
      else if (beside !== undefined) Object.assign(change, { state: "conflict", why: goesWith(beside) });
      else {
        const held = heldBack(store, row, change);
        if (held !== null && conflicts.length === 0) change.why = `${why}; and ${held}`;
      }
      store.pendingChanges.keep(actor, change);
    }
    for (const { id, field } of earlier) if (!values.has(field as RemoteIssueField)) store.pendingChanges.update(actor, id, { state: "discarded", why: `a newer change of its ${changeUnit(field)} took its place` });
  });
}

const MOVED = "the issue moved to ";
const sameValue = (one: Value, other: Value): boolean => JSON.stringify(one) === JSON.stringify(other);
/** The remote's time of the issue as the record last read it. */
const readAt = (row: MirroredRow): string | null => (typeof row.remote_updated_at === "string" && row.remote_updated_at.trim() !== "" ? row.remote_updated_at : null);
const goesWith = (field: string): string => `it goes with its ${field}`;
const theirsOf = ({ theirs, changedAt, changedBy, token }: RemoteIssueConflict): PendingChange["theirs"] => ({ value: theirs, changedAt, changedBy, token });

/** Settles the issue's waiting changes of the fields the remote now holds as the Human asked, with the value it took; one of a field it did not take stays as it was. */
export function settleEdit(store: Store, asked: HumanEdit, untaken: readonly string[]): void {
  const { row, edit, base, actor, claimed } = asked;
  const values = valuesOf(edit);
  const earlier = liveOf(store, row.id, values.keys());
  if (!claimed) refuseWhileSending(earlier, row.id);
  for (const { id, field, value: before } of earlier) {
    const value = values.get(field as RemoteIssueField);
    if (untaken.includes(field)) store.pendingChanges.update(actor, id, { sendingUntil: null });
    else if (value !== undefined) {
      if (!sameValue(before, value)) store.pendingChanges.keep(actor, { issueId: row.id, field: field as RemoteIssueField, value, base: base[field as RemoteIssueField], baseUpdatedAt: readAt(row), askedAt: new Date().toISOString(), state: "waiting", why: null, theirs: null });
      store.pendingChanges.update(actor, id, { state: "applied", why: null, sendingUntil: null });
    }
    else store.pendingChanges.update(actor, id, { state: "discarded", why: `a newer change of its ${changeUnit(field)} took its place`, sendingUntil: null });
  }
}

/** The live changes the Human takes back by keeping the remote's value of `fields`, a state with its status; refused while one of them is being sent. */
export function changesTakenBack(store: Store, issueId: string, fields: Iterable<string>): PendingChange[] {
  const changes = liveOf(store, issueId, fields);
  refuseWhileSending(changes, issueId);
  return changes;
}

/** Settles changes the Human took back, each still live and not on its way to the remote since. */
export function takeBack(store: Store, actor: Actor, changes: readonly PendingChange[]): void {
  for (const { id } of changes) {
    const now = store.pendingChanges.get(id);
    if (now !== null && !isSending(now, Date.now())) store.pendingChanges.update(actor, id, { state: "discarded", why: "the Human kept GitHub's value" });
  }
}

/** A change as an answer gives it. */
export function shownChange(store: Store, { id, field, value, base, state, why, askedAt, theirs }: PendingChange): ShownPendingChange {
  // The remote's id names a milestone the record holds, as an edit takes no other.
  const shown = (held: Value): Value => (field === "milestone" && typeof held === "string" ? ((store.mirror.findMirrored("milestone", held)?.title as string | undefined) ?? held) : held);
  return {
    id,
    field,
    value: shown(value),
    ...(base === undefined ? {} : { base: shown(base) }),
    state,
    ...(why === null ? {} : { why }),
    askedAt,
    ...(theirs === null ? {} : { theirs: theirs.value, theirsChangedAt: theirs.changedAt, theirsChangedBy: theirs.changedBy, ...(theirs.token === null ? {} : { token: theirs.token }) }),
  };
}

/** The issue's live changes as an answer gives them; with `fields`, only those of them, a state with its status. */
export function shownPending(store: Store, issueId: string, fields?: Iterable<string>): ShownPendingChange[] {
  const changes = fields === undefined ? store.pendingChanges.live(issueId) : liveOf(store, issueId, fields);
  return changes.map((change) => shownChange(store, change));
}

/** Why no sync may send this change now, in plain words; null when one may. Read from the settings in force at the time of the send. */
function heldBack(store: Store, row: MirroredRow, { field, value }: Pick<PendingChange, "field" | "value">): string | null {
  const settings = readSettings(store);
  const repo = store.repoNameById(String(row.repo_id));
  if (!syncOf(settingsOf(settings, repo)).issues.enabled) return `issue sync is off for ${repo === null ? "this project" : `the repo ${repo}`}, so no sync sends it`;
  if ((BIDIRECTIONAL_FIELDS as readonly string[]).includes(field)) {
    const blocked = fieldsNotSent(dirname(store.folder), settings, repo, String(row.remote));
    if (blocked !== null) return `${blocked.why} tmb does not send its ${field}; ${blocked.ways} to send it`;
  }
  if (field === "state" && value === "closed") {
    const busy = closeBlockingTasks(store, row.id);
    if (busy.length > 0) return `${busy.length === 1 ? "a task" : `${busy.length} tasks`} on the issue ${busy.length === 1 ? "is" : "are"} not finished, so it is not closed yet`;
  }
  return null;
}

/** Whether to go on with the poll's other waiting changes: not once the remote could not answer, until the time it named, if any. */
type SendOutcome = { goOn: true } | { goOn: false; waitUntil: string | null };
const GO_ON: SendOutcome = { goOn: true };

/**
 * Tries every waiting change to an issue mirrored from `remote` again, as the syncer after it read that remote's issues. Each is compared
 * with the value the record held when it was asked for, and sent only while the settings in force allow it. Asks the remote nothing when
 * none waits. Answers the time the remote asked to wait until, null when it did not. A change in conflict is the Human's, and is not sent.
 * Never throws: a change it failed on waits, and says why.
 */
export async function sendPendingChanges(store: Store, remote: string, writer: RemoteIssueWriter, clock: () => Date = () => new Date()): Promise<string | null> {
  for (const issueId of store.pendingChanges.issuesWaiting(remote)) {
    const outcome = await new IssueSend(store, issueId, writer, clock).run();
    if (!outcome.goOn) return outcome.waitUntil;
  }
  return null;
}

/** One try of one issue's waiting changes. */
class IssueSend {
  /** The changes this run marked as being sent. */
  private readonly claimed = new Set<string>();

  constructor(
    private readonly store: Store,
    private readonly issueId: string,
    private readonly writer: RemoteIssueWriter,
    private readonly clock: () => Date,
  ) {}

  async run(): Promise<SendOutcome> {
    try {
      return await this.sendWaiting();
    } catch (error) {
      try {
        // What was marked as being sent stays marked: the write may have reached the remote.
        this.note(this.store.pendingChanges.live(this.issueId).filter(({ state }) => state === "waiting"), { why: `tmb failed to send it: ${messageOf(error)}` });
      } catch {
        // The record cannot be written now, so the changes stay as they are for the next sync.
      }
      return GO_ON;
    }
  }

  private async sendWaiting(): Promise<SendOutcome> {
    const row = this.store.mirror.rowOf("issue", this.issueId)!;
    const waiting = this.waiting();
    if (row.remote_gone_at !== null) {
      this.toHuman(waiting, "the issue is gone from GitHub, deleted or out of reach, so the change cannot be sent");
      return GO_ON;
    }
    return this.send(row, this.allowed(row, waiting));
  }

  /** The issue's changes to send: waiting, and with no send of one under way. */
  private waiting(): PendingChange[] {
    const now = this.clock().getTime();
    return this.store.pendingChanges.live(this.issueId).filter((change) => change.state === "waiting" && !isSending(change, now));
  }

  /** Those the settings and the issue's tasks allow now; each other one says why it waits. A state held back holds its status back. */
  private allowed(row: MirroredRow, changes: readonly PendingChange[]): PendingChange[] {
    const held = new Map<string, string>();
    for (const change of changes) {
      const why = heldBack(this.store, row, change);
      if (why !== null) held.set(changeUnit(change.field), why);
    }
    return changes.filter((change) => {
      const why = held.get(changeUnit(change.field));
      if (why !== undefined) this.store.pendingChanges.update(SYNCER, change.id, { why });
      return why === undefined;
    });
  }

  /** Sends these changes in one write and settles each; what a conflict or a refusal of one leaves of the others is sent after it. */
  private async send(row: MirroredRow, changes: readonly PendingChange[]): Promise<SendOutcome> {
    if (changes.length === 0) return GO_ON;
    const edit = this.editOf(row, changes);
    const answer = await this.writer(this.targetOf(row, changes), edit, (held) => this.start(row, changes, held.remote));
    if (answer.ok) {
      const { left } = answer;
      if (left === undefined) {
        await this.taken(row, changes, edit, answer);
        return GO_ON;
      }
      const untaken = changes.filter(({ field }) => field === left.field);
      if (left.temporary) this.note(untaken, { why: left.why, sendingUntil: null });
      else this.toHuman(untaken, left.why);
      await this.taken(row, changes.filter(({ field }) => field !== left.field), { ...edit, [left.field]: undefined }, answer);
      return left.temporary ? { goOn: false, waitUntil: left.waitUntil ?? null } : GO_ON;
    }
    if (answer.stopped) {
      // Another run sends it, the Human changed it, or a setting did; the last says so here.
      this.allowed(row, this.waiting().filter(({ why }) => !why?.startsWith(MOVED)));
      return GO_ON;
    }
    if (answer.conflicts !== undefined && answer.conflicts.length > 0) return this.send(row, this.settleConflicts(changes, answer.conflicts));
    if (answer.temporary) {
      this.note(changes, { why: answer.why, sendingUntil: null });
      return { goOn: false, waitUntil: answer.waitUntil ?? null };
    }
    const units = [...new Set(changes.map(({ field }) => changeUnit(field)))];
    if (units.length === 1) {
      this.toHuman(changes, answer.why);
      return GO_ON;
    }
    // One of them is refused and the answer does not say which, so each is tried by itself.
    this.note(changes, { sendingUntil: null });
    for (const unit of units) {
      const outcome = await this.send(row, changes.filter(({ field }) => changeUnit(field) === unit));
      if (!outcome.goOn) return outcome;
    }
    return GO_ON;
  }

  private editOf(row: MirroredRow, changes: readonly PendingChange[]): RemoteIssueEdit {
    const edit: Record<string, unknown> = Object.fromEntries(changes.map(({ field, value }) => [field, value]));
    if (typeof edit.body === "string") edit.body = sentBody(this.store, row, edit.body);
    if (typeof edit.milestone === "string") edit.milestone = { remoteId: edit.milestone };
    return edit as RemoteIssueEdit;
  }

  /** The issue's address now, and what the record held of each field when its change was asked for. */
  private targetOf(row: MirroredRow, changes: readonly PendingChange[]): RemoteIssueTarget {
    const base = Object.fromEntries(changes.flatMap(({ field, base: held }) => (held === undefined ? [] : [[field, held]]))) as RemoteIssueBase;
    // The oldest, so the remote's timeline is read back to when the first of them was asked for.
    const remoteUpdatedAt = changes.map((change) => change.baseUpdatedAt).reduce((a, b) => (a === null || b === null ? null : a < b ? a : b));
    return { remote: String(row.remote), url: String(row.remote_url ?? ""), remoteUpdatedAt, base, logins: loginsOf(accountOf(this.store, row)) };
  }

  /** Right before the write: whether each change still waits as it was read, the settings still allow it, and no other run sends it. Then marks them as being sent. */
  private start(row: MirroredRow, changes: readonly PendingChange[], heldOn: string): boolean {
    return this.store.transaction(() => {
      if (heldOn.toLowerCase() !== String(row.remote).toLowerCase()) {
        this.note(changes, { why: `${MOVED}${heldOn} on GitHub, so the change is sent once tmb syncs its issues from there` });
        return false;
      }
      if (!changes.every((change) => this.isUnchanged(change)) || changes.some((change) => heldBack(this.store, row, change) !== null)) return false;
      if (!startSending(this.store, SYNCER, changes, this.clock().getTime())) return false;
      for (const { id } of changes) this.claimed.add(id);
      return true;
    });
  }

  /** The remote answered the write: the issue's row takes what it holds, in the Human's name, and each change is settled, all at once. */
  private async taken(row: MirroredRow, changes: readonly PendingChange[], edit: RemoteIssueEdit, answer: TakenAnswer): Promise<void> {
    const before = this.store.getIssue(this.issueId)!;
    this.store.transaction(() => {
      recordAnswer(this.store, HUMAN, row, new Set(changes.map(({ field }) => field as RemoteIssueField)), answer);
      const untaken = new Map(notTaken(edit, answer.issue).map(({ field, names }) => [field as string, names]));
      for (const change of changes) {
        const names = untaken.get(change.field);
        if (names === undefined) this.note([change], { state: "applied", why: null, sendingUntil: null });
        else if (names === null) this.note([change], { why: `GitHub's answer leaves out its ${change.field}, so it is not known whether it took the change`, sendingUntil: null });
        else this.toHuman([change], `GitHub did not take the change and holds ${list(names) || "none"}: your account may have no push access there`);
      }
    });
    const settled = (body: string): boolean => outcomeState(body).state === "settled";
    const after = this.store.getIssue(this.issueId)!;
    if (!settled(before.body) && settled(after.body)) await closeIssuesIfDone(this.store, SYNCER, [this.issueId], this.writer);
  }

  /** Settles the changes in conflict: the remote's stands when it was made after the change was asked for, or may have been, and else the Human is asked. Returns the others. */
  private settleConflicts(changes: readonly PendingChange[], conflicts: readonly RemoteIssueConflict[]): PendingChange[] {
    const byUnit = new Map<string, RemoteIssueConflict[]>();
    for (const conflict of conflicts) byUnit.set(changeUnit(conflict.field), [...(byUnit.get(changeUnit(conflict.field)) ?? []), conflict]);
    this.store.transaction(() => {
      for (const change of changes) {
        const against = byUnit.get(changeUnit(change.field));
        if (against === undefined) continue;
        // GitHub's times have whole seconds, so a change asked for within the same second may be the older one.
        const isOlder = against.some(({ changedAt }) => Date.parse(changedAt) >= Math.floor(Date.parse(change.askedAt) / 1000) * 1000);
        const own = against.find(({ field }) => field === change.field);
        const beside = own === undefined ? goesWith(against[0]!.field) : null;
        const why = beside ?? (isOlder ? "GitHub's change is newer, so its value stands" : "your change is newer than GitHub's, so it waits for your answer");
        this.note([change], { state: isOlder ? "superseded" : "conflict", why, theirs: own === undefined ? null : theirsOf(own), sendingUntil: null });
      }
    });
    return changes.filter(({ field }) => !byUnit.has(changeUnit(field)));
  }

  /** Leaves changes the remote will not take as they are to the Human, with why; no sync sends them again. */
  private toHuman(changes: readonly PendingChange[], why: string): void {
    this.note(changes, { state: "conflict", why, sendingUntil: null });
  }

  /** Writes what became of these changes; not of one the Human replaced, took back or is sending since this run read it. */
  private note(changes: readonly PendingChange[], update: Parameters<Store["pendingChanges"]["update"]>[2]): void {
    this.store.transaction(() => {
      for (const change of changes.filter((each) => this.isUnchanged(each))) this.store.pendingChanges.update(SYNCER, change.id, update);
    });
    if (update.sendingUntil === null) for (const { id } of changes) this.claimed.delete(id);
  }

  /** Whether a change still waits as this run read it, with no other run sending it. */
  private isUnchanged({ id, askedAt, value }: PendingChange): boolean {
    const now = this.store.pendingChanges.get(id);
    return now !== null && now.state === "waiting" && now.askedAt === askedAt && sameValue(now.value, value) && (this.claimed.has(id) || !isSending(now, this.clock().getTime()));
  }
}

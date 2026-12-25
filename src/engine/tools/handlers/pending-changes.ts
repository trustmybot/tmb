// A change of the Human's to a mirrored issue that its remote did not take at once is kept until it is settled: the syncer tries a
// waiting one again after it read the issues, the remote's newer change wins over it, and one that is newer than the remote's waits
// for the Human. Nothing here sends a value the Human did not type, sends a field twice at a time, or leaves a change with no row
// that says what became of it.
//
// The one rule for every send, at once or later: a value goes to GitHub only while the row still asks for it, and only over the value the
// Human was last shown, with no change of GitHub's since a send that may have arrived. The row holds all three at the moment GitHub is
// asked: it is settled as `discarded` before anything else of a call that takes it back; `theirs` with its token is the value shown, or
// answered; `sentAfter` marks a send whose answer never came. The writer compares by them (syncer/writer.ts), and nothing else decides.
import { dirname } from "node:path";
import { GH_TIMEOUT_MS, messageOf } from "../../platform/index.ts";
import { type Actor, changeUnit, HUMAN, type MirroredRow, type NewPendingChange, outcomeState, type PendingChange, type Store, SYNCER } from "../../record/index.ts";
import { loginsOf, readSettings, settingsOf, syncOf } from "../../workspace/index.ts";
import { HandlerError, type ShownPendingChange } from "../errors.ts";
import type { BeforeSend, RemoteIssueBase, RemoteIssueConflict, RemoteIssueEdit, RemoteIssueField, RemoteIssueTarget, RemoteIssueWriter, UnheardSend } from "./common.ts";
import { BIDIRECTIONAL_FIELDS, fieldsNotSent } from "./fields-sent.ts";
import { closeBlockingTasks, closeIssuesIfDone } from "./issue-close.ts";
import { accountOf, notTaken, type NotTaken, recordAnswer, sentBody, type TakenAnswer } from "./mirrored-issue.ts";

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

/** The changes a send marked, by id, each with the `sentAfter` it had before. */
type Claimed = Map<string, string | null>;

/**
 * Marks these fields' live changes as being sent: until when, and GitHub's update time of the issue right before, or for the priority
 * GitHub's own clock, so a run that dies from here on leaves the send in doubt and not unsaid. Null, with nothing marked, when one is being sent already.
 */
function startSending(store: Store, actor: Actor, changes: readonly PendingChange[], { updatedAt, readAt }: Parameters<BeforeSend>[0], now: number): Claimed | null {
  if (changes.some((change) => isSending(change, now))) return null;
  const sendingUntil = new Date(now + SENDING_MS).toISOString();
  for (const { id, field } of changes) store.pendingChanges.update(actor, id, { sendingUntil, sentAfter: field === "priority" ? readAt : updatedAt });
  return new Map(changes.map((change) => [change.id, change.sentAfter]));
}

/** What a marked change holds once its send ended with GitHub not having taken it: the mark is gone, unless GitHub may have taken it unheard. */
function afterSend({ id, field, sentAfter }: PendingChange, claimed: Claimed | undefined, unheard: UnheardSend | undefined): Pick<PendingChange, "sendingUntil" | "sentAfter"> {
  if (unheard !== undefined && (unheard.fields as readonly string[]).includes(field)) return { sendingUntil: null, sentAfter: unheard.after };
  return { sendingUntil: null, sentAfter: claimed?.has(id) ? claimed.get(id)! : sentAfter };
}

/**
 * The Human's edit of a mirrored issue, as its waiting changes see it: `base` is what the record holds of each field now, `given` the
 * tokens the Human answered with, and `claimed` the earlier changes its own send marked, set once that send started.
 */
export type HumanEdit = { row: MirroredRow; edit: RemoteIssueEdit; base: RemoteIssueBase; given?: Readonly<Record<string, unknown>>; actor: Actor; claimed?: Claimed };

/** By field of this edit with a conflict that waits and no token given for it, the token of the value that conflict last showed the Human. */
export function lastShown(store: Store, issueId: string, edit: RemoteIssueEdit, given: Readonly<Record<string, unknown>> = {}): Record<string, string> {
  const conflicts = liveOf(store, issueId, valuesOf(edit).keys()).filter(({ state, field }) => state === "conflict" && !Object.hasOwn(given, field));
  return Object.fromEntries(conflicts.flatMap(({ field, theirs, shownToken }) => (theirs?.token == null ? [] : [[field, shownToken ?? theirs.token]])));
}

/** For the Human's own send: holds the syncer off an earlier change of the same fields, and is held off by a send of one. */
export const claimForEdit = (store: Store, asked: HumanEdit): BeforeSend => (held) => {
  const claimed = store.transaction(() => startSending(store, asked.actor, liveOf(store, asked.row.id, valuesOf(asked.edit).keys()), held, Date.now()));
  if (claimed !== null) asked.claimed = claimed;
  return claimed !== null;
};

/** Ends the claim of a send the remote refused for good, so the earlier changes wait on as they were. */
export function releaseClaim(store: Store, { row, edit, actor, claimed }: HumanEdit): void {
  if (claimed) store.transaction(() => liveOf(store, row.id, valuesOf(edit).keys()).forEach((change) => store.pendingChanges.update(actor, change.id, afterSend(change, claimed, undefined))));
}

/**
 * Keeps an edit the remote did not take: every field waits for `why`, but one in conflict, with its state or status beside it, which
 * waits for the Human. It takes the place of an earlier change to the same field. With the token of an earlier conflict's value, that value
 * stays on the row as the one to replace; with no such token, and GitHub not asked, the earlier conflict is still unanswered and stays one.
 */
export function keepEdit(store: Store, { row, edit, base, given = {}, actor, claimed }: HumanEdit, why: string, { conflicts = [], unheard }: { conflicts?: readonly RemoteIssueConflict[]; unheard?: UnheardSend } = {}): void {
  const values = valuesOf(edit);
  const askedAt = new Date().toISOString();
  const baseUpdatedAt = readAt(row);
  const inConflict = new Map(conflicts.map((conflict) => [changeUnit(conflict.field), conflict.field]));
  store.transaction(() => {
    const earlier = liveOf(store, row.id, values.keys());
    if (!claimed) refuseWhileSending(earlier, row.id);
    for (const [field, value] of values) {
      const before = earlier.find((each) => each.field === field);
      const sentAfter = before === undefined ? (unheard?.fields.includes(field) ? unheard.after : null) : afterSend(before, claimed, unheard).sentAfter;
      const change: NewPendingChange = { issueId: row.id, field, value, base: base[field], baseUpdatedAt, askedAt, state: "waiting", why, theirs: null, sentAfter };
      const shown = before?.theirs ?? null;
      const answered = shown !== null && shown.token !== null && Object.hasOwn(given, field) && given[field] === shown.token;
      if (answered) change.theirs = shown;
      const conflict = conflicts.find((each) => each.field === field);
      const beside = inConflict.get(changeUnit(field));
      if (conflict !== undefined) Object.assign(change, { state: "conflict", why: null, theirs: theirsOf(conflict), sentAfter: null });
      else if (beside !== undefined) Object.assign(change, { state: "conflict", why: goesWith(beside), sentAfter: null });
      else if (before?.state === "conflict" && shown !== null && !answered && !claimed && conflicts.length === 0) {
        Object.assign(change, { state: "conflict", why: `${why}; and GitHub's value is not the one you were shown, so it waits for your answer`, theirs: shown, shownToken: before.shownToken, sentAfter: null });
      } else {
        const held = heldBack(store, row, change);
        if (held !== null) change.why = `${why}; and ${held}`;
        else if (conflicts.length > 0) change.why = `${why}, and ${NEXT_SYNC}`;
      }
      store.pendingChanges.keep(actor, change);
    }
    for (const { id, field } of earlier) if (!values.has(field as RemoteIssueField)) store.pendingChanges.update(actor, id, { state: "discarded", why: `a newer change of its ${changeUnit(field)} took its place` });
  });
}

const NEXT_SYNC = "the next sync sends it";
/** What becomes of the issue's waiting changes of these fields, in plain words, with the fields of each: the next sync sends them, or why none does. */
export function outlooks(store: Store, row: MirroredRow, fields: Iterable<string>): { fields: string[]; sent: boolean; text: string }[] {
  const waiting = liveOf(store, row.id, fields).filter(({ state }) => state === "waiting");
  const byReason = Map.groupBy(waiting, (change) => heldBack(store, row, change));
  return [...byReason].map(([why, changes]) => ({ fields: changes.map(({ field }) => field), sent: why === null, text: why ?? NEXT_SYNC }));
}

const MOVED = "the issue moved to ";
const sameValue = (one: Value, other: Value): boolean => JSON.stringify(one) === JSON.stringify(other);
/** The remote's time of the issue as the record last read it. */
const readAt = (row: MirroredRow): string | null => (typeof row.remote_updated_at === "string" && row.remote_updated_at.trim() !== "" ? row.remote_updated_at : null);
const goesWith = (field: string): string => `it goes with its ${field}`;
const theirsOf = ({ theirs, changedAt, changedBy, token }: RemoteIssueConflict): PendingChange["theirs"] => ({ value: theirs, changedAt, changedBy, token });

/** Settles the issue's waiting changes of the fields the remote now holds as the Human asked, with the value it took; one of a field it did not take stays as it was. */
export function settleEdit(store: Store, asked: HumanEdit, untaken: readonly NotTaken[]): void {
  const { row, edit, base, actor, claimed } = asked;
  const values = valuesOf(edit);
  const earlier = liveOf(store, row.id, values.keys());
  if (!claimed) refuseWhileSending(earlier, row.id);
  for (const change of earlier) {
    const { id, field, value: before } = change;
    const value = values.get(field as RemoteIssueField);
    const refused = untaken.find((each) => each.field === field);
    // With no names the answer left the field out, so the send stays in doubt.
    if (refused !== undefined) store.pendingChanges.update(actor, id, refused.names === null ? { sendingUntil: null } : afterSend(change, claimed, undefined));
    else if (value !== undefined) {
      if (!sameValue(before, value)) store.pendingChanges.keep(actor, { issueId: row.id, field: field as RemoteIssueField, value, base: base[field as RemoteIssueField], baseUpdatedAt: readAt(row), askedAt: new Date().toISOString(), state: "waiting", why: null, theirs: null });
      store.pendingChanges.update(actor, id, { state: "applied", why: null, sendingUntil: null, sentAfter: null });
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

/**
 * Settles changes the Human took back, all or none, before anything else of the call is done, so no process sends one from here on.
 * Refuses, with nothing settled, when another process began to send one since they were read, sent it, or the Human replaced it.
 */
export function takeBack(store: Store, actor: Actor, changes: readonly PendingChange[]): void {
  store.transaction(() => {
    const now = changes.map(({ id }) => store.pendingChanges.get(id)!);
    if (now.length > 0) refuseWhileSending(now, now[0]!.issueId);
    const moved = now.filter(({ state, askedAt }, at) => state === "applied" || askedAt !== changes[at]!.askedAt);
    if (moved.length > 0) throw new HandlerError("refused", `issue ${moved[0]!.issueId} was not changed: your earlier change to its ${list(moved.map(({ field }) => field))} was sent to GitHub or replaced just now. Look at the issue again.`);
    for (const { id, sentAfter } of now) {
      const why = sentAfter === null ? "the Human kept GitHub's value" : "the Human kept GitHub's value; an earlier send of it may have reached GitHub";
      store.pendingChanges.update(actor, id, { state: "discarded", why });
    }
  });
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
    // While it waits for GitHub, the value it is to replace is answered already, so there is nothing to choose.
    ...(theirs === null || state === "waiting" ? {} : { theirs: theirs.value, theirsChangedAt: theirs.changedAt, theirsChangedBy: theirs.changedBy, ...(theirs.token === null ? {} : { token: theirs.token }) }),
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
  private readonly claimed: Claimed = new Map();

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
    const answer = await this.writer(this.targetOf(row, changes), edit, (held) => this.start(row, changes, held));
    if (answer.ok) {
      const { left } = answer;
      if (left === undefined) {
        await this.taken(row, changes, edit, answer);
        return GO_ON;
      }
      const untaken = changes.filter(({ field }) => field === left.field);
      if (left.temporary) this.unsent(untaken, left.unheard, left.why);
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
      this.unsent(changes, answer.unheard, answer.why);
      return { goOn: false, waitUntil: answer.waitUntil ?? null };
    }
    const units = [...new Set(changes.map(({ field }) => changeUnit(field)))];
    if (units.length === 1) {
      this.toHuman(changes, answer.why);
      return GO_ON;
    }
    // One of them is refused and the answer does not say which, so each is tried by itself.
    this.unsent(changes, undefined);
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

  /** The issue's address now, what the record held of each field when its change was asked for, the value the Human answered to replace, and the sends in doubt. */
  private targetOf(row: MirroredRow, changes: readonly PendingChange[]): RemoteIssueTarget {
    const base = Object.fromEntries(changes.flatMap(({ field, base: held }) => (held === undefined ? [] : [[field, held]]))) as RemoteIssueBase;
    // The oldest, so the remote's timeline is read back to when the first of them was asked for.
    const remoteUpdatedAt = changes.map((change) => change.baseUpdatedAt).reduce((a, b) => (a === null || b === null ? null : a < b ? a : b));
    const shown = Object.fromEntries(changes.flatMap(({ field, theirs }) => (theirs?.token == null ? [] : [[field, theirs.token]])));
    const sentAfter = Object.fromEntries(changes.flatMap(({ field, sentAfter: after }) => (after === null ? [] : [[field, after]])));
    return { remote: String(row.remote), url: String(row.remote_url ?? ""), remoteUpdatedAt, base, shown, sentAfter, logins: loginsOf(accountOf(this.store, row)) };
  }

  /** Right before the write: whether each change still waits as it was read, the settings still allow it, and no other run sends it. Then marks them as being sent. */
  private start(row: MirroredRow, changes: readonly PendingChange[], held: Parameters<BeforeSend>[0]): boolean {
    const heldOn = held.remote;
    return this.store.transaction(() => {
      if (heldOn.toLowerCase() !== String(row.remote).toLowerCase()) {
        this.note(changes, { why: `${MOVED}${heldOn} on GitHub, so the change is sent once tmb syncs its issues from there` });
        return false;
      }
      if (!changes.every((change) => this.isUnchanged(change)) || changes.some((change) => heldBack(this.store, row, change) !== null)) return false;
      const claimed = startSending(this.store, SYNCER, changes, held, this.clock().getTime());
      claimed?.forEach((before, id) => this.claimed.set(id, before));
      return claimed !== null;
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
        if (names === undefined) this.note([change], { state: "applied", why: null, sendingUntil: null, sentAfter: null });
        // The mark of the send stays: GitHub may have taken it.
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
        const doubted = against.every(({ inDoubt }) => inDoubt === true);
        // GitHub's times have whole seconds, so a change asked for within the same second may be the older one.
        const isOlder = against.some(({ changedAt, inDoubt }) => inDoubt !== true && changedAt !== null && Date.parse(changedAt) >= Math.floor(Date.parse(change.askedAt) / 1000) * 1000);
        const undated = against.some(({ changedAt }) => changedAt === null);
        const own = against.find(({ field }) => field === change.field);
        const beside = own === undefined ? goesWith(against[0]!.field) : null;
        const why = beside ?? (isOlder ? "GitHub's change is newer, so its value stands" : doubted ? "an earlier send of it may have reached GitHub and been changed back since, so it waits for your answer" : undated ? "GitHub does not say when its own was made, so it waits for your answer" : "your change is newer than GitHub's, so it waits for your answer");
        this.note([change], { state: isOlder ? "superseded" : "conflict", why, theirs: own === undefined ? null : theirsOf(own), sendingUntil: null, sentAfter: null });
      }
    });
    return changes.filter(({ field }) => !byUnit.has(changeUnit(field)));
  }

  /** Leaves changes the remote will not take as they are to the Human, with why; no sync sends them again. */
  private toHuman(changes: readonly PendingChange[], why: string): void {
    this.note(changes, { state: "conflict", why, sendingUntil: null, sentAfter: null });
  }

  /** Ends a send GitHub did not say it took: each change waits on, in doubt where GitHub may have taken it. */
  private unsent(changes: readonly PendingChange[], unheard: UnheardSend | undefined, why?: string): void {
    for (const change of changes) this.note([change], { ...(why === undefined ? {} : { why }), ...afterSend(change, this.claimed, unheard) });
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

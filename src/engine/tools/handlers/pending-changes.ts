// A change of the Human's to a mirrored issue that its remote did not take at once is kept until it is settled: the syncer tries a
// waiting one again after it read the issues, the remote's newer change wins over it, and one that is newer than the remote's waits
// for the Human. Nothing here sends a value the Human did not type, sends a field twice at a time, or leaves a change with no row
// that says what became of it. An issue's state and its status are one value, under the field `state`.
//
// Of two writes at a time, one that ends touches only the changes as they were when it began (`changesAtEnd`): a newer one stays, and an
// older write that did not land is not kept beside it. And a value tmb itself wrote is not somebody else's change: a waiting change then
// replaces that value, if it was to replace the one the write replaced (`followOwnWrite`).
//
// The one rule for a value tmb cannot be sure of guesses nothing. A guard (record/remote-guards.ts) stands on a value of an issue from
// right before a write of it is sent, and stays when no answer said what became of it; and from when a conflict over it is shown. While
// it stands, a write needs the token of the value GitHub holds at that moment: with none, or one given before a send that was lost, a
// value GitHub holds already is made and not sent, and any other is a conflict; but while the send is still under way, the change only
// waits for its end, as what GitHub holds may be what that send wrote. It goes when GitHub's answer to a write names the value,
// or once no live change of the value is left and the record read the issue by a read that began after the send was over.
// `IssueWrite.check` alone decides by it, for an edit, an answer and a sync, and sets it for the send. What settles, replaces or takes
// back a pending change never touches it.
import { dirname } from "node:path";
import { GH_TIMEOUT_MS, messageOf } from "../../platform/index.ts";
import { type Actor, changeField, changeLabel, HUMAN, type MirroredRow, type NewPendingChange, outcomeState, type PendingChange, priorityIn, type RemoteGuard, type StateWithStatus, type Store, SYNCER } from "../../record/index.ts";
import { loginsOf, readSettings, settingsOf, syncOf } from "../../workspace/index.ts";
import { HandlerError, type ShownPendingChange } from "../errors.ts";
import { type BeforeSend, type HumanEditTarget, type RemoteIssueBase, type RemoteIssueConflict, type RemoteIssueEdit, type RemoteIssueField, type RemoteIssueWriter, type SendCheck, wantedState } from "./common.ts";
import { BIDIRECTIONAL_FIELDS, fieldsNotSent } from "./fields-sent.ts";
import { closeBlockingTasks, closeIssuesIfDone } from "./issue-close.ts";
import { accountOf, followOwnWrite, notTaken, type NotTaken, recordAnswer, sentBody, type TakenAnswer } from "./mirrored-issue.ts";

type Value = PendingChange["value"];

/** How long a send that has started may still reach the remote: the time limit of the three requests it makes at most, the priority's being apart, and one more. */
export const SENDING_MS = 4 * GH_TIMEOUT_MS;

const list = (fields: readonly string[]): string => fields.join(", ");
const labels = (changes: readonly PendingChange[]): string => list(changes.map(changeLabel));

/** The values an edit asks for, by field, as a row keeps them; `body` as it was typed. */
function valuesOf(edit: RemoteIssueEdit): Map<RemoteIssueField, Value> {
  const { title, body, milestone, type, labels, assignees, priority } = edit;
  const values = { title, body, state: wantedState(edit), milestone: milestone === null ? null : milestone?.remoteId, type, labels, assignees, priority };
  return new Map(Object.entries(values).flatMap(([field, value]) => (value === undefined ? [] : [[field as RemoteIssueField, value]])));
}

/** The issue's live changes to any of `fields`. */
const liveOf = (store: Store, issueId: string, fields: Iterable<string>): PendingChange[] => {
  const kept = new Set([...fields].map(changeField));
  return store.pendingChanges.live(issueId).filter(({ field }) => kept.has(field));
};

const isSending = (change: PendingChange, now: number): boolean => change.sendingUntil !== null && Date.parse(change.sendingUntil) > now;

/** Whether a change is still the one read earlier: not replaced since by a newer edit of the field, which keeps the row's id. */
const isSameChange = (now: PendingChange, read: PendingChange): boolean => now.id === read.id && now.askedAt === read.askedAt && sameValue(now.value, read.value);

/** Refuses an edit, or an answer, while an earlier change of the same field is on its way to the remote: whichever landed last would win unseen. */
function refuseWhileSending(changes: readonly PendingChange[], issueId: string): void {
  const sending = changes.filter((change) => isSending(change, Date.now()));
  if (sending.length === 0) return;
  throw new HandlerError("refused", `issue ${issueId} was not changed: an earlier change to its ${labels(sending)} is being sent to GitHub now. Try again in a minute.`);
}

/** What the remote said of a write: it named the value it now holds, gave no answer that says, or did not take it. */
type Heard = "named" | "nothing" | "refused";
const heardOf = ({ named, unheard }: { named?: true; unheard?: true }): Heard => (named ? "named" : unheard ? "nothing" : "refused");

/** One write of an issue's values to its remote, by the Human's own call or by a sync: the guards and marks it sets, and how they end. */
class IssueWrite {
  /** Whether the write was sent. */
  started = false;
  /** Whether it was called off as another write of one of its values, of which no change is kept, is on its way. */
  isBehind = false;
  /** The changes marked as being sent by this write, each with the mark it set. */
  private readonly marked = new Map<string, string>();
  private readonly guards = new Map<string, { setAt: string; before: RemoteGuard | null }>();
  /** When this write was made, by `clock` and by the clock that only goes forward. */
  private readonly made: { at: number; ticks: number };

  constructor(
    private readonly store: Store,
    private readonly issueId: string,
    private readonly actor: Actor,
    private readonly clock: () => Date = () => new Date(),
  ) {
    this.made = { at: clock().getTime(), ticks: performance.now() };
  }

  /** The time a guard is set from: now, and never earlier than a time the clock showed since this write was made, as it may have been put back. */
  private guardTime(): number {
    const now = this.clock().getTime();
    const least = this.made.at + Math.floor(performance.now() - this.made.ticks);
    return now < least ? least + 1 : now;
  }

  /** Whether another write than this one is sending the change now. */
  isSentByOther(change: PendingChange): boolean {
    return isSending(change, this.clock().getTime()) && change.sendingUntil !== this.marked.get(change.id);
  }

  /**
   * The one check every write goes through, right before it is sent: the fields in conflict, or false when another write of one of the
   * live `changes`, or of one of the values, is under way: what GitHub holds may be that write's own value, so nobody is asked about it. With none, and with fields to send, it guards those and marks the changes, in the same transaction, both
   * until the time the send is given runs out: a run that is killed says no other end, and no read before that ends the guard. A
   * token counts for one send: after one that was lost, the value is shown again, though it reads as the one the token stands for.
   */
  check(changes: readonly PendingChange[], { differing, sending }: SendCheck): readonly RemoteIssueField[] | false {
    return this.store.transaction(() => {
      if (changes.some((change) => this.isSentByOther(change))) return false;
      const now = this.clock().toISOString();
      this.isBehind = differing.some(({ field }) => {
        const guard = this.store.remoteGuards.get(this.issueId, field);
        return guard !== null && guard.sent && guard.setAt > now && guard.setAt !== this.guards.get(field)?.setAt;
      });
      if (this.isBehind) return false;
      const inConflict = differing.filter(({ field, over }) => {
        const guard = this.store.remoteGuards.get(this.issueId, field);
        return over === null || (guard !== null && (over === "base" || guard.sent));
      });
      if (inConflict.length > 0 || sending.length === 0) return inConflict.map(({ field }) => field);
      const setAt = new Date(this.guardTime() + SENDING_MS).toISOString();
      for (const field of sending) {
        this.guards.set(field, { setAt, before: this.store.remoteGuards.get(this.issueId, field) });
        this.store.remoteGuards.set(this.issueId, field, { setAt, sent: true, read: false });
      }
      for (const { id } of changes) {
        this.store.pendingChanges.update(this.actor, id, { sendingUntil: setAt });
        this.marked.set(id, setAt);
      }
      this.started = true;
      return [];
    });
  }

  /**
   * The write is over. Where the remote said nothing of a field, its guard stands from now on, whatever became of the row meanwhile. The one
   * this write set goes where the remote named the value, and gives way to what it stood in for where the remote refused.
   */
  end(heard: (field: string) => Heard): void {
    this.store.transaction(() => {
      const over = new Date(this.guardTime()).toISOString();
      for (const [field, { setAt, before }] of this.guards) {
        const guard = this.store.remoteGuards.get(this.issueId, field);
        const isOwn = guard?.setAt === setAt;
        if (heard(field) === "nothing") {
          // A later time is that of another process's send, which holds.
          this.store.remoteGuards.set(this.issueId, field, { setAt: guard !== null && !isOwn && guard.setAt > over ? guard.setAt : over, sent: true, read: false });
        } else if (isOwn) {
          const instead = heard(field) === "refused" ? (before ?? this.shownMeanwhile(field, over)) : null;
          if (instead === null) this.store.remoteGuards.remove(this.issueId, field, setAt);
          else this.store.remoteGuards.set(this.issueId, field, instead);
        }
      }
      for (const [id, mark] of this.marked) {
        if (this.store.pendingChanges.get(id)?.sendingUntil === mark) this.store.pendingChanges.update(this.actor, id, { sendingUntil: null });
      }
    });
    this.guards.clear();
    this.marked.clear();
  }

  /** The guard of a conflict another process showed while this write was under way, which left this write's guard in place. */
  private shownMeanwhile(field: string, at: string): RemoteGuard | null {
    const isShown = this.store.pendingChanges.live(this.issueId).some((change) => change.field === field && change.state === "conflict" && change.theirs !== null);
    return isShown ? { setAt: at, sent: false, read: false } : null;
  }
}

/** Guards a value whose conflict is shown from here on. The guard of a send that is still under way stays: what was shown may be what that send is about to replace. */
function guardShown(store: Store, issueId: string, field: string, at: Date): void {
  const guard = store.remoteGuards.get(issueId, field);
  const setAt = at.toISOString();
  if (guard?.sent && guard.setAt > setAt) return;
  store.remoteGuards.set(issueId, field, { setAt, sent: false, read: false });
}
/** Whether the answer to a send of this value never came, and nobody was shown what GitHub holds since. */
const isUnheard = (store: Store, issueId: string, field: string): boolean => store.remoteGuards.get(issueId, field)?.sent === true;

/** What the record holds of each of `fields`, for the writer to compare with the remote; nothing of a row whose remote time was never read. A field an older sync did not store reads as none, which matches the remote only where it holds none too. */
function recordBase(store: Store, row: MirroredRow, fields: Iterable<RemoteIssueField>): RemoteIssueBase {
  if (readAt(row) === null) return {};
  const asked = new Set(fields);
  const textOrNull = (value: unknown) => (typeof value === "string" ? value : null);
  const base: RemoteIssueBase = {};
  if (asked.has("title")) base.title = String(row.title);
  if (asked.has("body")) base.body = textOrNull(row.body) ?? "";
  if (asked.has("state")) base.state = { state: String(row.state), status: textOrNull(row.status) };
  if (asked.has("type")) base.type = textOrNull(row.type);
  // GitHub's own value, as the row's priority may be one set in tmb before the issue was mirrored.
  if (asked.has("priority") && typeof row.fields === "string") base.priority = priorityIn(JSON.parse(row.fields) as Record<string, unknown>);
  if (asked.has("milestone")) base.milestone = row.milestone_id == null ? null : (textOrNull(store.mirror.rowOf("milestone", String(row.milestone_id))?.remote_id) ?? undefined);
  if (asked.has("labels") && typeof row.labels === "string") base.labels = JSON.parse(row.labels) as string[];
  if (asked.has("assignees") && typeof row.assignees === "string") base.assignees = JSON.parse(row.assignees) as string[];
  return base;
}

/** What a change of these fields is compared by, whoever sends it. */
const addressOf = (store: Store, row: MirroredRow) => ({ remote: String(row.remote), url: String(row.remote_url ?? ""), logins: loginsOf(accountOf(store, row)) });

/** The Human's edit of a mirrored issue: `target` is what it is compared by, the record's values or those whose token was given, `write` its own send, `askedAt` when it was asked for, and `earlier` the live changes of its fields as they were then. */
export type HumanEdit = { row: MirroredRow; edit: RemoteIssueEdit; target: HumanEditTarget; actor: Actor; write: IssueWrite; askedAt: string; earlier: readonly PendingChange[] };

/** An edit made now; `given` holds the tokens of the values it replaces, by field, the state's under `state` or `status`. */
export function humanEdit(store: Store, actor: Actor, row: MirroredRow, edit: RemoteIssueEdit, given: Readonly<Record<string, unknown>> | undefined): HumanEdit {
  const shown = given && Object.fromEntries(Object.entries(given).map(([field, token]) => [changeField(field), token]));
  const shownState = shown?.state === undefined ? undefined : liveOf(store, row.id, ["state"])[0]?.theirs?.value;
  const target = { ...addressOf(store, row), remoteUpdatedAt: readAt(row), base: recordBase(store, row, valuesOf(edit).keys()), shown, shownState };
  return { row, edit, target, actor, write: new IssueWrite(store, row.id, actor), askedAt: new Date().toISOString(), earlier: liveOf(store, row.id, valuesOf(edit).keys()) };
}

/**
 * The live changes of an edit's fields once its write is over: `own` are those as they were when it began, which it may settle or replace,
 * and `others` those made or replaced since, or being sent by another write, which stay as they are. Refuses an edit that was never sent
 * while one of its own is being sent.
 */
function changesAtEnd(store: Store, { row, edit, write, earlier }: HumanEdit): { own: PendingChange[]; others: PendingChange[] } {
  const now = liveOf(store, row.id, valuesOf(edit).keys());
  const same = now.filter((change) => earlier.some((read) => isSameChange(change, read)));
  if (!write.started) refuseWhileSending(same, row.id);
  const own = same.filter((change) => !write.isSentByOther(change));
  return { own, others: now.filter((change) => !own.includes(change)) };
}

/** For the Human's own send: holds the syncer off an earlier change of the same fields, and is held off by a send of one. */
export const checkEdit = (store: Store, { row, edit, write }: HumanEdit): BeforeSend => (check) => {
  store.remoteGuards.endRead(row.id);
  return write.check(liveOf(store, row.id, valuesOf(edit).keys()), check);
};

/** Ends an edit's write that the remote did not take: `answer` is its refusal, or what it left. */
export const endEdit = ({ write }: HumanEdit, answer: { named?: true; unheard?: true }): void => write.end(() => heardOf(answer));

/**
 * Keeps an edit the remote did not take, once its write is ended: every field waits for `why`, but one in conflict, which waits for the
 * Human and is guarded. It takes the place of an earlier change to the same field. With the token of an earlier conflict's value, that
 * value stays on the row as the one to replace; with no such token, and GitHub not asked, the earlier conflict is still unanswered and
 * stays one. A field whose change was made or replaced since the edit began is not kept: that change waits, and the fields are answered.
 */
export function keepEdit(store: Store, asked: HumanEdit, why: string, conflicts: readonly RemoteIssueConflict[] = []): RemoteIssueField[] {
  const { row, edit, target: { base, shown = {} }, actor, write, askedAt } = asked;
  const now = new Date();
  return store.transaction(() => {
    const { own, others } = changesAtEnd(store, asked);
    const [unkept, kept] = [true, false].map((isUnkept) => [...valuesOf(edit)].filter(([field]) => others.some((each) => each.field === field) === isUnkept)) as [[RemoteIssueField, Value][], [RemoteIssueField, Value][]];
    for (const [field, value] of kept) {
      const before = own.find((each) => each.field === field);
      const theirs = before?.theirs ?? null;
      const isAnswered = theirs !== null && theirs.token !== null && shown[field] === theirs.token;
      const change: NewPendingChange = { issueId: row.id, field, value, base: base[field as keyof RemoteIssueBase], baseUpdatedAt: readAt(row), askedAt, state: "waiting", why, theirs: isAnswered ? theirs : null };
      const conflict = conflicts.find((each) => each.field === field);
      if (conflict !== undefined) {
        Object.assign(change, { state: "conflict", why: null, theirs: theirsOf(conflict) });
        guardShown(store, row.id, field, now);
      } else if (before?.state === "conflict" && theirs !== null && !isAnswered && !write.started && conflicts.length === 0) {
        Object.assign(change, { state: "conflict", why: `${why}; and GitHub's value is not the one you were shown, so it waits for your answer`, theirs });
      } else {
        const held = heldBack(store, row, change);
        if (held !== null) change.why = `${why}; and ${held}`;
        else if (conflicts.length > 0) change.why = `${why}, and ${NEXT_SYNC}`;
      }
      store.pendingChanges.keep(actor, change);
    }
    return unkept.map(([field]) => field);
  });
}

/** What the Human is told of the fields of an edit that was not kept, as another change of them waits. */
export function notKept(edit: RemoteIssueEdit, fields: readonly RemoteIssueField[]): string {
  const values = valuesOf(edit);
  return `Your change to its ${list(fields.map((field) => changeLabel({ field, value: values.get(field)! })))} is not kept: another change of yours to it was made while this one was on its way, and that one waits.`;
}

const NEXT_SYNC = "the next sync sends it";
/** What becomes of the issue's waiting changes of these fields, in plain words, with the fields of each: the next sync sends them, or asks first, or why none does. */
export function outlooks(store: Store, row: MirroredRow, fields: Iterable<string>): { fields: string[]; sent: boolean; text: string }[] {
  const waiting = liveOf(store, row.id, fields).filter(({ state }) => state === "waiting");
  const unheard = "the next sync looks whether GitHub holds it, and asks you if not";
  const byReason = Map.groupBy(waiting, (change) => heldBack(store, row, change) ?? (isUnheard(store, row.id, change.field) ? unheard : NEXT_SYNC));
  return [...byReason].map(([text, changes]) => ({ fields: changes.map(changeLabel), sent: text === NEXT_SYNC || text === unheard, text }));
}

const MOVED = "the issue moved to ";
const sameValue = (one: Value, other: Value): boolean => JSON.stringify(one) === JSON.stringify(other);
/** The remote's time of the issue as the record last read it. */
const readAt = (row: MirroredRow): string | null => (typeof row.remote_updated_at === "string" && row.remote_updated_at.trim() !== "" ? row.remote_updated_at : null);
const theirsOf = ({ theirs, changedAt, changedBy, token }: RemoteIssueConflict): PendingChange["theirs"] => ({ value: theirs, changedAt, changedBy, token });
/** What a refused field holds on the remote, by the field its change is kept under. */
const untakenOf = (untaken: readonly NotTaken[], field: string): NotTaken | undefined => untaken.find((each) => changeField(each.field) === field);

/**
 * Settles the issue's changes of the fields the remote now holds as the Human asked, as they were when the edit began, with the value it took;
 * one of a field it did not take waits on as it was. One made since stays, and is to replace what this edit wrote.
 */
export function settleEdit(store: Store, asked: HumanEdit, untaken: readonly NotTaken[], answer: TakenAnswer): void {
  const { row, edit, target: { base }, actor, askedAt } = asked;
  const values = valuesOf(edit);
  for (const { id, field, value: before } of changesAtEnd(store, asked).own) {
    if (untakenOf(untaken, field) !== undefined) continue;
    const value = values.get(field as RemoteIssueField)!;
    if (!sameValue(before, value)) store.pendingChanges.keep(actor, { issueId: row.id, field, value, base: base[field as keyof RemoteIssueBase], baseUpdatedAt: readAt(row), askedAt, state: "waiting", why: null, theirs: null });
    store.pendingChanges.update(actor, id, { state: "applied", why: null });
  }
  followOwnWrite(store, actor, row.id, answer, askedAt);
}

/** What an answer to a write says of a field: no more than a refusal of the priority says of it, and nothing where it leaves the field out. */
const heardIn = (left: Extract<TakenAnswer["left"], object> | undefined, untaken: readonly NotTaken[]) => (field: string): Heard =>
  field === left?.field ? heardOf(left) : untakenOf(untaken, field)?.names === null ? "nothing" : "named";
/** Ends the write of an edit the remote answered. */
export const endTaken = ({ write }: HumanEdit, { left }: TakenAnswer, untaken: readonly NotTaken[]): void => write.end(heardIn(left, untaken));

/** The live changes the Human takes back by keeping the remote's value of `fields`; refused while one of them is being sent. */
export function changesTakenBack(store: Store, issueId: string, fields: Iterable<string>): PendingChange[] {
  const changes = liveOf(store, issueId, fields);
  refuseWhileSending(changes, issueId);
  return changes;
}

/**
 * Settles changes the Human took back, all or none, before anything else of the call is done, so no process sends one from here on.
 * Refuses, with nothing settled, when another process began to send one since they were read, sent it, or the Human replaced it.
 * Answers what the call says of them, null of none.
 */
export function takeBack(store: Store, actor: Actor, changes: readonly PendingChange[]): string | null {
  return store.transaction(() => {
    const now = changes.map(({ id }) => store.pendingChanges.get(id)!);
    if (now.length === 0) return null;
    const { issueId } = now[0]!;
    refuseWhileSending(now, issueId);
    const moved = now.filter(({ state, askedAt }, at) => state === "applied" || askedAt !== changes[at]!.askedAt);
    if (moved.length > 0) throw new HandlerError("refused", `issue ${issueId} was not changed: your earlier change to its ${labels(moved)} was sent to GitHub or replaced just now. Look at the issue again.`);
    const inDoubt = now.filter(({ field }) => isUnheard(store, issueId, field));
    for (const change of now) {
      const why = inDoubt.includes(change) ? "the Human kept GitHub's value; an earlier send of it may have reached GitHub" : "the Human kept GitHub's value";
      store.pendingChanges.update(actor, change.id, { state: "discarded", why });
    }
    const said = `Your earlier change to its ${labels(now)} is dropped, as you asked.`;
    if (inDoubt.length === 0) return said;
    const off = syncOff(store, store.mirror.rowOf("issue", issueId)!);
    const next = off === null ? "the next sync shows what GitHub holds" : `${off}, so look on GitHub for what it holds`;
    return `${said} GitHub may already hold ${inDoubt.length === now.length ? "it" : `your ${labels(inDoubt)}`}, as the answer to a send of it never came: ${next}.`;
  });
}

/** A change as an answer gives it. */
export function shownChange(store: Store, { id, issueId, field, value, base, state, why, askedAt, theirs }: PendingChange): ShownPendingChange {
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
    ...(isUnheard(store, issueId, field) ? { inDoubt: true } : {}),
  };
}

/** The issue's live changes as an answer gives them; with `fields`, only those of them. */
export function shownPending(store: Store, issueId: string, fields?: Iterable<string>): ShownPendingChange[] {
  const changes = fields === undefined ? store.pendingChanges.live(issueId) : liveOf(store, issueId, fields);
  return changes.map((change) => shownChange(store, change));
}

/** That the issue's repo has issue sync off, in plain words; null when it is on. */
function syncOff(store: Store, row: MirroredRow): string | null {
  const repo = store.repoNameById(String(row.repo_id));
  return syncOf(settingsOf(readSettings(store), repo)).issues.enabled ? null : `issue sync is off for ${repo === null ? "this project" : `the repo ${repo}`}`;
}

/** Why no sync may send this change now, in plain words; null when one may. Read from the settings in force at the time of the send. */
function heldBack(store: Store, row: MirroredRow, { field, value }: Pick<PendingChange, "field" | "value">): string | null {
  const settings = readSettings(store);
  const repo = store.repoNameById(String(row.repo_id));
  const off = syncOff(store, row);
  if (off !== null) return `${off}, so no sync sends it`;
  if ((BIDIRECTIONAL_FIELDS as readonly string[]).includes(field)) {
    const blocked = fieldsNotSent(dirname(store.folder), settings, repo, String(row.remote));
    if (blocked !== null) return `${blocked.why} tmb does not send its ${field}; ${blocked.ways} to send it`;
  }
  if (field === "state" && (value as StateWithStatus).state === "closed" && row.state !== "closed") {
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
  private readonly write: IssueWrite;

  constructor(
    private readonly store: Store,
    private readonly issueId: string,
    private readonly writer: RemoteIssueWriter,
    private readonly clock: () => Date,
  ) {
    this.write = new IssueWrite(store, issueId, SYNCER, clock);
  }

  async run(): Promise<SendOutcome> {
    try {
      return await this.sendWaiting();
    } catch (error) {
      try {
        // What was marked as being sent stays marked, and its value guarded: the write may have reached the remote.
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
      this.note(waiting, { state: "conflict", why: "the issue is gone from GitHub, deleted or out of reach, so the change cannot be sent" });
      return GO_ON;
    }
    return this.send(row, this.allowed(row, waiting));
  }

  /** The issue's changes to send: waiting, and with no send of one under way. */
  private waiting(): PendingChange[] {
    const now = this.clock().getTime();
    return this.store.pendingChanges.live(this.issueId).filter((change) => change.state === "waiting" && !isSending(change, now));
  }

  /** Those the settings and the issue's tasks allow now; each other one says why it waits. */
  private allowed(row: MirroredRow, changes: readonly PendingChange[]): PendingChange[] {
    return changes.filter((change) => {
      const why = heldBack(this.store, row, change);
      if (why !== null) this.store.pendingChanges.update(SYNCER, change.id, { why });
      return why === null;
    });
  }

  /** Sends these changes in one write and settles each; what a conflict or a refusal of one leaves of the others is sent after it. It goes on only with fewer changes than it had, so it ends. */
  private async send(row: MirroredRow, changes: readonly PendingChange[]): Promise<SendOutcome> {
    if (changes.length === 0) return GO_ON;
    const edit = this.editOf(row, changes);
    const answer = await this.writer(this.targetOf(row, changes), edit, (check) => this.check(row, changes, check));
    if (answer.ok) {
      await this.taken(row, changes, edit, answer);
      return answer.left?.temporary ? { goOn: false, waitUntil: answer.left.waitUntil ?? null } : GO_ON;
    }
    this.write.end(() => heardOf(answer));
    if (answer.stopped) {
      // Another run sends it, the Human changed it, or a setting did; the last says so here.
      this.allowed(row, this.waiting().filter(({ why }) => !why?.startsWith(MOVED)));
      return GO_ON;
    }
    if (answer.conflicts !== undefined && answer.conflicts.length > 0) {
      const left = this.settleConflicts(changes, answer.conflicts);
      if (left.length < changes.length) return this.send(row, left);
      if (changes.length === 1) {
        this.note(changes, { why: `GitHub reported a conflict on the issue's ${list(answer.conflicts.map(({ field }) => field))}, which this change to its ${changes[0]!.field} does not name, so the change was not sent` });
        return GO_ON;
      }
    } else if (answer.temporary) {
      this.note(changes, { why: answer.why });
      return { goOn: false, waitUntil: answer.waitUntil ?? null };
    } else if (changes.length === 1) {
      this.note(changes, { state: "conflict", why: answer.why });
      return GO_ON;
    }
    // One of them is refused, or met a conflict, and the answer does not say which, so each is tried by itself.
    for (const change of changes) {
      const outcome = await this.send(row, [change]);
      if (!outcome.goOn) return outcome;
    }
    return GO_ON;
  }

  /** What the changes are compared by: the value the record held when each was asked for, or the one the Human answered to replace. */
  private targetOf(row: MirroredRow, changes: readonly PendingChange[]): HumanEditTarget {
    return {
      ...addressOf(this.store, row),
      // The oldest, so the remote's timeline is read back to when the first of them was asked for.
      remoteUpdatedAt: changes.map((change) => change.baseUpdatedAt).reduce((a, b) => (a === null || b === null ? null : a < b ? a : b)),
      base: Object.fromEntries(changes.flatMap(({ field, base }) => (base === undefined ? [] : [[field, base]]))) as RemoteIssueBase,
      shown: Object.fromEntries(changes.flatMap(({ field, theirs }) => (theirs?.token == null ? [] : [[field, theirs.token]]))),
      shownState: changes.find(({ field, theirs }) => field === "state" && theirs?.token != null)?.theirs?.value,
    };
  }

  private editOf(row: MirroredRow, changes: readonly PendingChange[]): RemoteIssueEdit {
    const edit: Record<string, unknown> = Object.assign({}, ...changes.map(({ field, value }) => (field === "state" ? value : { [field]: value })));
    if (typeof edit.body === "string") edit.body = sentBody(this.store, row, edit.body);
    if (typeof edit.milestone === "string") edit.milestone = { remoteId: edit.milestone };
    return edit as RemoteIssueEdit;
  }

  /** The write's check, once each change still waits as it was read, on the same remote, and the settings still allow it. */
  private check(row: MirroredRow, changes: readonly PendingChange[], check: SendCheck): ReturnType<BeforeSend> {
    return this.store.transaction(() => {
      if (check.remote.toLowerCase() !== String(row.remote).toLowerCase()) {
        this.note(changes, { why: `${MOVED}${check.remote} on GitHub, so the change is sent once tmb syncs its issues from there` });
        return false;
      }
      if (!changes.every((change) => this.isUnchanged(change) && this.isSameBase(change)) || changes.some((change) => heldBack(this.store, row, change) !== null)) return false;
      return this.write.check(changes, check);
    });
  }

  /** The remote answered the write: the issue's row takes what it holds, in the Human's name, and each change is settled, all at once. */
  private async taken(row: MirroredRow, changes: readonly PendingChange[], edit: RemoteIssueEdit, answer: TakenAnswer): Promise<void> {
    const before = this.store.getIssue(this.issueId)!;
    this.store.transaction(() => {
      const { left } = answer;
      const others = changes.filter(({ field }) => field !== left?.field);
      const untaken = notTaken(left === undefined ? edit : { ...edit, [left.field]: undefined }, answer.issue);
      this.write.end(heardIn(left, untaken));
      recordAnswer(this.store, HUMAN, row, new Set(others.map(({ field }) => field as RemoteIssueField)), answer);
      if (left !== undefined) this.note(changes.filter(({ field }) => field === left.field), { why: left.why, ...(left.temporary ? {} : { state: "conflict" }) });
      for (const change of others) {
        const refused = untakenOf(untaken, change.field);
        if (refused === undefined) this.note([change], { state: "applied", why: null });
        else if (refused.names === null) this.note([change], { why: `GitHub's answer leaves out its ${change.field}, so it is not known whether it took the change` });
        else this.note([change], { state: "conflict", why: `GitHub did not take the change and holds ${list(refused.names) || "none"}: your account may have no push access there` });
      }
      followOwnWrite(this.store, SYNCER, this.issueId, answer);
    });
    const settled = (body: string): boolean => outcomeState(body).state === "settled";
    const after = this.store.getIssue(this.issueId)!;
    const body = changes.find(({ field }) => field === "body");
    if (body === undefined || settled(before.body) || !settled(after.body) || this.isStateNamedSince(body.askedAt)) return;
    await closeIssuesIfDone(this.store, SYNCER, [this.issueId], this.writer);
  }

  /**
   * Whether the Human named the issue's state or status at `since` or later, in a change that waits, is in conflict or was sent. One the
   * remote took at once left no change, only the Human's own event of the issue; a sync's send writes such an event too, at its own time,
   * so one that a sync wrote for a change asked for earlier does not count.
   */
  private isStateNamedSince(since: string): boolean {
    const asked = this.store.pendingChanges.list(this.issueId).filter(({ field, state }) => changeField(field) === "state" && ["waiting", "conflict", "applied"].includes(state));
    if (asked.some(({ askedAt }) => askedAt >= since)) return true;
    const bySync = asked.flatMap(({ id, askedAt }) => {
      const applied = this.store.history(id).findLast(({ data, actor }) => data.state === "applied" && actor.kind === "tmb");
      return applied === undefined ? [] : [{ askedAt, id: applied.id }];
    });
    const named = this.store.history(this.issueId).filter(({ actor, at, data }) => actor.kind === "human" && at >= since && ("state" in data || "status" in data));
    return named.some((event) => !bySync.some((sent) => sent.askedAt <= event.at && event.id < sent.id));
  }

  /** Settles the changes in conflict: with no guard on the value, the remote's stands when it was made after the change was asked for, or may have been; else the Human is asked. Returns the others. */
  private settleConflicts(changes: readonly PendingChange[], conflicts: readonly RemoteIssueConflict[]): PendingChange[] {
    const against = new Map<string, RemoteIssueConflict>(conflicts.map((conflict) => [conflict.field, conflict]));
    this.store.transaction(() => {
      for (const change of changes) {
        const conflict = against.get(change.field);
        if (conflict === undefined || !this.isUnchanged(change) || !this.isSameBase(change)) continue;
        const guard = this.store.remoteGuards.get(this.issueId, change.field);
        // GitHub's times have whole seconds, so a change asked for within the same second may be the older one.
        const isOlder = guard === null && Date.parse(conflict.changedAt) >= Math.floor(Date.parse(change.askedAt) / 1000) * 1000;
        const why = guard === null ? "your change is newer than GitHub's" : guard.sent ? "an earlier send of it may have reached GitHub and been changed back since" : "GitHub's value is not one you chose to replace";
        this.note([change], { theirs: theirsOf(conflict), ...(isOlder ? { state: "superseded", why: "GitHub's change is newer, so its value stands" } : { state: "conflict", why: `${why}, so it waits for your answer` }) });
        if (!isOlder) guardShown(this.store, this.issueId, change.field, this.clock());
      }
    });
    return changes.filter(({ field }) => !against.has(field));
  }

  /** Writes what became of these changes; not of one the Human replaced, took back or is sending since this run read it. */
  private note(changes: readonly PendingChange[], update: Parameters<Store["pendingChanges"]["update"]>[2]): void {
    this.store.transaction(() => {
      for (const change of changes.filter((each) => this.isUnchanged(each))) this.store.pendingChanges.update(SYNCER, change.id, update);
    });
  }

  /** Whether a change is still to replace the value this run compared it by: a write of tmb's own that landed since moves it on. */
  private isSameBase({ id, base }: PendingChange): boolean {
    return sameValue(this.store.pendingChanges.get(id)?.base ?? null, base ?? null);
  }

  /** Whether a change still waits as this run read it, with no other run sending it. */
  private isUnchanged(change: PendingChange): boolean {
    const now = this.store.pendingChanges.get(change.id);
    return now !== null && now.state === "waiting" && isSameChange(now, change) && !this.write.isSentByOther(now);
  }
}

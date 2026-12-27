// A change of the Human's to a mirrored issue is in the record from before its remote is asked until it is settled: written as `sending` by
// the call that asks for it, which says at its end what became of it. The syncer sends one that waits after it read the issues, one whose
// run was killed among them. Nothing here sends a field twice at a time, or leaves a change with no row that says what became of it. An
// issue's state and its status are one value, under the field `state`.
//
// Neither side wins by time. Once the remote's issue is read, a list or a body is merged with what it holds (`IssueWrite.rebase`,
// value-merge.ts), and the merged value takes the typed one's place in the row, with the remote's as its base, before it is sent. What both
// sides changed differently waits for the Human, with nothing sent.
//
// A row ends by what GitHub did with it. The older changes of its value are over once GitHub took it, whole or in part (`isTakenInPart`), or
// once it is kept itself; of one GitHub took nothing of, the newest older one counts again (record/pending-changes.ts).
//
// A run knows a change as its own by the mark it set on it (`IssueWrite.holds`), and only moves on its own. It sends a change only while that
// is the newest of its value and still replaces the value it was compared with (`IssueWrite.check`). And a value tmb itself wrote is not
// somebody else's change: every live change that was to replace the one the write replaced then replaces that value (`followOwnWrite`).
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
import { messageOf } from "../../platform/index.ts";
import { type Actor, changeField, changeLabel, editorName, HUMAN, isBlankComment, isOpenEdit, isSameText, isSending, isTicksAlone, isUnderWay, mainEditor, mayBecome, mayHaveLanded, type MirroredRow, newlyMet, outcomeState, type PendingChange, type PendingChangeUpdate, priorityIn, type RemoteEdit, type RemoteEditJudgment, type RemoteGuard, REPLACED, SENDING_MS, type StateWithStatus, type Store, SYNCER, textToken } from "../../record/index.ts";
import { readSettings, settingsOf, syncOf } from "../../workspace/index.ts";
import { HandlerError, type ShownPendingChange } from "../errors.ts";
import { type ArrivedEdit, type BeforeSend, type HeldValues, type HumanEditTarget, type JudgeEdits, type Rebase, type RemoteIssueBase, type RemoteIssueConflict, type RemoteIssueEdit, type RemoteIssueField, type RemoteIssueState, type RemoteIssueWriter, type SendCheck, wantedState } from "./common.ts";
import { BIDIRECTIONAL_FIELDS, fieldsNotSent } from "./fields-sent.ts";
import { closeBlockingTasks, closeIssuesIfDone, isCloseDue, isCloseOutstanding } from "./issue-close.ts";
import { BOTH_CHANGED, followBody, followOwnWrite, hasMoved, heldByEdit, heldByPutBack, isTakenInPart, isTextField, loginsOnRow, mayBeOthers, mergeOnto, notTaken, type NotTaken, ownLogins, recordAnswer, sentBody, sentUntil, takeEdit, type TakenAnswer, textsOf, type TypedEdit } from "./mirrored-issue.ts";
import { askedSinceLeft, isOwedByPost, issuesLeft } from "./pending-posts.ts";
import { isMergedField, type Merged, type MergedField } from "./value-merge.ts";

type Value = PendingChange["value"];

const list = (fields: readonly string[]): string => fields.join(", ");
const labels = (changes: readonly PendingChange[]): string => list([...new Set(changes.map(changeLabel))]);

/** The values an edit asks for, by field, as a row keeps them; `body` as it was typed. */
function valuesOf(edit: RemoteIssueEdit): Map<RemoteIssueField, Value> {
  const { title, body, milestone, type, labels, assignees, priority } = edit;
  const values = { title, body, state: wantedState(edit), milestone: milestone === null ? null : milestone?.remoteId, type, labels, assignees, priority };
  return new Map(Object.entries(values).flatMap(([field, value]) => (value === undefined ? [] : [[field as RemoteIssueField, value]])));
}

/** Those of the changes that are to any of `fields`. */
function changesOf(changes: readonly PendingChange[], fields: Iterable<string>): PendingChange[] {
  const named = new Set([...fields].map(changeField));
  return changes.filter(({ field }) => named.has(field));
}

/** Refuses to take back a change that is on its way to the remote: whether it lands is not known yet. */
function refuseWhileSending(changes: readonly PendingChange[], issueId: string): void {
  const sending = changes.filter((change) => isSending(change, Date.now()));
  if (sending.length === 0) return;
  throw new HandlerError("refused", `issue ${issueId} was not changed: an earlier change to its ${labels(sending)} is being sent to GitHub now. Try again in a minute.`);
}

/** What the remote said of a write: it named the value it now holds, the one asked for or another, gave no answer that says, or did not take it. */
type Heard = "named" | "other" | "nothing" | "refused";
const heardOf = ({ named, unheard }: { named?: true; unheard?: true }): Heard => (named ? "named" : unheard ? "nothing" : "refused");

/** What a change asks for, and the value it is to replace. */
type Asked = Pick<PendingChange, "value" | "base" | "theirs">;

/** One write of an issue's values to its remote, by the Human's own call or by a sync: the guards and marks it sets, and how they end. */
class IssueWrite {
  /** Whether the write was sent. */
  started = false;
  /** Why the last check called it off, in plain words; null when it did not. */
  calledOff: string | null = null;
  /** Whether the remote held the body asked for when it was read, so that this write sends none. */
  private isBodyHeld = false;
  /** The changes this write marked anew, right before it was sent or as it ended, each with that mark. */
  private readonly marked = new Map<string, string | null>();
  private readonly guards = new Map<string, { setAt: string; before: RemoteGuard | null }>();
  /** The fields that were guarded before this write sent them. */
  private readonly guardedBefore = new Set<string>();
  /** The changes this write merged with what the remote holds: each as it asks since, and as the record has it, which differs while it is in conflict. */
  private readonly merged = new Map<string, { asked: Asked; recorded: Asked }>();
  /** Whether a text this write took from the remote leaves the issue to be closed. */
  isCloseDue = false;
  /** The issue as this write read it on the remote. */
  private read: RemoteIssueState | null = null;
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

  /** When this write was made, before it read anything of the remote. */
  get began(): string {
    return new Date(this.made.at).toISOString();
  }

  /** The time a guard is set from: now, and never earlier than a time the clock showed since this write was made, as it may have been put back. */
  private guardTime(): number {
    const now = this.clock().getTime();
    const least = this.made.at + Math.floor(performance.now() - this.made.ticks);
    return now < least ? least + 1 : now;
  }

  /** Whether a change is still as this write's run read or made it, with no other run sending it. */
  holds(change: PendingChange): boolean {
    const now = this.store.pendingChanges.get(change.id)!;
    return now.state === change.state && now.sendingUntil === this.markOf(change);
  }

  /** The mark a change has while it is this write's. */
  private markOf({ id, sendingUntil }: PendingChange): string | null {
    return this.marked.has(id) ? this.marked.get(id)! : sendingUntil;
  }

  /** Whether this write says what becomes of a change: one it holds, and one a newer change took the place of meanwhile only that it was made, whole or in part. */
  mayEnd(change: PendingChange, { state }: PendingChangeUpdate): boolean {
    const now = this.store.pendingChanges.get(change.id)!;
    return this.holds(change) || (now.state === "discarded" && mayBecome(now, state));
  }

  /** Whether a change this write holds is still the newest live one of its value. */
  isNewest({ id }: PendingChange): boolean {
    return this.store.pendingChanges.newest(this.issueId).some((change) => change.id === id);
  }

  /** Whether a change still asks for the value it was compared with, over the same one: a write of tmb's own that landed since moves it on. */
  hasSameBase(change: PendingChange): boolean {
    const now = this.store.pendingChanges.get(change.id)!;
    const { value, base, theirs } = this.merged.get(change.id)?.recorded ?? change;
    return sameValue(now.value, value) && sameValue(now.base ?? null, base ?? null) && now.theirs?.token === theirs?.token;
  }

  /** A change as it asks since this write merged it with what the remote holds. */
  asMerged(change: PendingChange): PendingChange {
    return { ...change, ...this.merged.get(change.id)?.asked };
  }

  /** What a conflict of a change writes of its merge: nothing where there was none, or where the record has moved on since. */
  mergeKept(change: PendingChange): Pick<PendingChangeUpdate, "value" | "base"> {
    const merged = this.merged.get(change.id);
    return merged === undefined || !this.hasSameBase(change) ? {} : { value: merged.asked.value, base: merged.asked.base };
  }

  /** Whether the value was guarded before this write sent it. */
  wasGuarded(field: string): boolean {
    return this.guardedBefore.has(field);
  }

  /** Whether another write of this value may still reach the remote, so what the remote holds may be that write's. */
  private isBehind(field: string, now: number): boolean {
    const guard = this.store.remoteGuards.get(this.issueId, field);
    return guard !== null && guard.sent && isUnderWay(guard.setAt, now) && guard.setAt !== this.guards.get(field)?.setAt;
  }

  /** Settles who made each text of `changes` that `issue` shows and the record does not, then brings them onto what the remote holds (`merge`). One nobody is named for yet stays noted, for the next poll to ask. */
  async rebase(changes: readonly PendingChange[], shown: HumanEditTarget["shown"], held: HeldValues, issue: RemoteIssueState, judge: JudgeEdits): ReturnType<Rebase> {
    this.read = issue;
    const arrived = this.arrived(changes, shown);
    if (arrived.length > 0) {
      const judgments = await judge(arrived);
      arrived.forEach(({ edit }, at) => this.settleArrived(edit, judgments[at] ?? null));
    }
    return this.merge(changes, held, shown);
  }

  /** Takes note of the texts that arrived, and answers those the remote is still to be asked about (`noteArrived`). */
  private arrived(changes: readonly PendingChange[], shown: HumanEditTarget["shown"]): ArrivedEdit[] {
    return this.store.transaction(() => {
      const row = this.store.mirror.rowOf("issue", this.issueId)!;
      const logins = ownLogins(this.store, row);
      const edits = changes.flatMap((change) => this.noteArrived(change, shown) ?? []);
      return logins === null ? [] : edits.filter(({ editors }) => editors === null).map((edit) => ({ edit, inForce: String(row[edit.field] ?? ""), logins }));
    });
  }

  /** The edit that the text the remote holds of a change's value is, noted now if it was not: one whose maker the user or the remote is still to tell. Null where the text is the record's, one the change asks for, or one the user chose to replace. */
  private noteArrived(change: PendingChange, shown: HumanEditTarget["shown"]): RemoteEdit | null {
    const { field } = change;
    if (!isTextField(field) || this.read === null) return null;
    const row = this.store.mirror.rowOf("issue", this.issueId)!;
    const address = String(row.remote_url ?? "");
    const { theirs, attribution } = textsOf(this.store, row, this.read).find((text) => text.field === field)!;
    if (isSameText(field, String(this.asMerged(change).value), theirs) || shown?.[field] === textToken(address, field, theirs) || !mayBeOthers(this.store, row, field, theirs)) return null;
    this.store.remoteEdits.arrive(SYNCER, { issueId: row.id }, { field, inForce: String(row[field] ?? ""), theirs, attribution, address, remoteUpdatedAt: this.read.remoteUpdatedAt });
    return liveEdit(this.store, row.id, field);
  }

  private settleArrived(edit: RemoteEdit, judgment: RemoteEditJudgment | null): void {
    if (judgment === null) return;
    this.store.transaction(() => {
      const before = settleRemoteEdit(this.store, edit, judgment, this.began);
      if (before !== null && isCloseDue(this.store, before)) this.isCloseDue = true;
    });
  }

  /**
   * Brings each list and body of `changes` onto the value the remote holds, in the record too, before anything is compared or sent. One in
   * conflict reaches the record only as that conflict, so a run killed before then leaves it to be merged anew. Not one whose `shown` token
   * stands for the value held, which it replaces whole as the Human chose, nor one `check` calls off, nor onto a text not known to be the user's own.
   */
  private merge(changes: readonly PendingChange[], held: HeldValues, shown: HumanEditTarget["shown"]): Awaited<ReturnType<Rebase>> {
    const edit: Record<string, unknown> = {};
    const base: Record<string, unknown> = {};
    const left = { ...shown };
    const inConflict: RemoteIssueField[] = [];
    const underWay: RemoteIssueField[] = [];
    for (const change of changes) {
      const field = change.field as RemoteIssueField;
      const theirs = held[field];
      if (theirs === undefined) continue;
      if (this.isBehind(field, this.clock().getTime())) underWay.push(field);
      // Merged with an edit nobody has answered, the change would bring it in unseen. The record may have changed since the remote was asked who made it.
      if (heldByEdit(this.store, this.issueId, field) !== null || this.noteArrived(change, shown) !== null) continue;
      if (shown !== undefined && shown[field] === theirs.token) continue;
      const known = this.asMerged(change);
      // One this write merged already is over a value read after every older send.
      const isGuarded = !this.merged.has(change.id) && this.store.remoteGuards.get(this.issueId, field) !== null;
      const merged = mergeOnto(this.store, known, theirs.value, { isGuarded });
      if (merged === null || !this.keepMerged(change, merged, theirs.value)) continue;
      edit[field] = field === "body" ? sentBody(this.store, this.store.mirror.rowOf("issue", this.issueId)!, merged.value as string) : merged.value;
      base[field] = theirs.value;
      // The token stood for the value it was merged from; one that never did still makes a conflict.
      if (known.theirs !== null && left[field] === known.theirs.token) delete left[field];
      if (merged.isConflict) inConflict.push(field);
    }
    return { edit, base, shown: shown && left, inConflict, underWay };
  }

  /** Keeps a merge, in the record too unless it is in conflict; false where this write may not send the change any more. */
  private keepMerged(change: PendingChange, { value, isConflict }: Merged, held: Value): boolean {
    return this.store.transaction(() => {
      if (!this.holds(change) || !this.isNewest(change) || !this.hasSameBase(change) || this.isBehind(change.field, this.clock().getTime())) return false;
      const asked: Asked = { value, base: held, theirs: null };
      if (!isConflict) this.store.pendingChanges.update(this.actor, change.id, asked);
      this.merged.set(change.id, { asked, recorded: isConflict ? (this.merged.get(change.id)?.recorded ?? change) : asked });
      return true;
    });
  }

  /**
   * The one check every write goes through, right before it is sent: the fields in conflict, or false when it is called off, for `calledOff`.
   * It is where one of the changes it sends is not this run's any more, a newer one of the value was made, or another write of one of the
   * values is under way or landed since the changes were compared: what GitHub holds may be that write's own value, so nobody is asked about
   * it. With none in conflict, and with fields to send, it guards those and marks the changes, in the same transaction, both until the time
   * the send is given runs out: a run that is killed says no other end, and no read before that ends the guard. A token counts for one
   * send: after one that was lost, the value is shown again, though it reads as the one the token stands for.
   */
  check(changes: readonly PendingChange[], { differing, sending, body }: SendCheck): readonly RemoteIssueField[] | false {
    this.isBodyHeld = !differing.some(({ field }) => field === "body");
    return this.store.transaction(() => {
      if (body !== undefined) followBody(this.store, this.actor, this.issueId, body, this.began);
      const sent = changes.filter(({ field }) => sending.length === 0 || (sending as readonly string[]).includes(field));
      const now = this.clock().getTime();
      const isBehind = differing.some(({ field }) => this.isBehind(field, now));
      /** Whether GitHub holds somebody's edit that waits for the user: their change is then in conflict with it. */
      const isEdited = ({ field, over }: SendCheck["differing"][number]): boolean => over === null && isOpenEdit(liveEdit(this.store, this.issueId, field) ?? NO_EDIT);
      const edited = differing.flatMap((each) => (each.over === "token" || isEdited(each) ? [] : (heldByEdit(this.store, this.issueId, each.field) ?? [])))[0];
      const putBack = sent.flatMap(({ field }) => heldByPutBack(this.store, this.issueId, field, now) ?? [])[0];
      if (!sent.every((change) => this.holds(change) && this.isNewest(change))) this.calledOff = "it was called off before it was sent";
      else if (isBehind) this.calledOff = UNDER_WAY;
      else if (putBack !== undefined) this.calledOff = putBack;
      else if (edited !== undefined) this.calledOff = edited;
      else this.calledOff = sent.every((change) => this.hasSameBase(change)) ? null : "another write of tmb's to it landed while this one was on its way";
      if (this.calledOff !== null) return false;
      const inConflict = differing.filter(({ field, over }) => {
        const guard = this.store.remoteGuards.get(this.issueId, field);
        return over === null || (guard !== null && (over === "base" || guard.sent));
      });
      if (inConflict.length > 0 || sending.length === 0) return inConflict.map(({ field }) => field);
      const setAt = new Date(this.guardTime() + SENDING_MS).toISOString();
      for (const field of sending) {
        const before = this.store.remoteGuards.get(this.issueId, field);
        this.guards.set(field, { setAt, before });
        if (before !== null) this.guardedBefore.add(field);
        this.store.remoteGuards.set(this.issueId, field, { setAt, sent: true, read: false });
      }
      for (const { id } of changes.filter((change) => this.holds(change))) {
        this.store.pendingChanges.update(this.actor, id, { sendingUntil: setAt });
        this.marked.set(id, setAt);
      }
      this.started = true;
      return [];
    });
  }

  /**
   * The write is over. Where the remote said nothing of a field, its guard stands from now on, whatever became of the row meanwhile. The one
   * this write set goes where the remote named the value, and gives way to what it stood in for where the remote refused. Each of its changes
   * then says whether a send of it may have reached the remote: this one, or an earlier one.
   */
  end(changes: readonly PendingChange[], heard: (field: string) => Heard): void {
    this.store.transaction(() => {
      const over = new Date(this.guardTime()).toISOString();
      for (const change of changes) {
        if (this.store.pendingChanges.get(change.id)!.sendingUntil !== this.markOf(change)) continue;
        // A body the remote held already is there as it is after a send that landed.
        const mayHoldIt = ["named", "nothing"].includes(heard(change.field)) && (this.guards.has(change.field) || (change.field === "body" && this.isBodyHeld));
        const sendingUntil = mayHoldIt ? this.clock().toISOString() : change.state === "sending" ? null : change.sendingUntil;
        this.store.pendingChanges.update(this.actor, change.id, { sendingUntil });
        this.marked.set(change.id, sendingUntil);
      }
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
    });
    this.guards.clear();
  }

  /** The guard of a conflict another process showed while this write was under way, which left this write's guard in place. */
  private shownMeanwhile(field: string, at: string): RemoteGuard | null {
    const isShown = this.store.pendingChanges.live(this.issueId).some((change) => change.field === field && change.state === "conflict" && change.theirs !== null);
    return isShown ? { setAt: at, sent: false, read: false } : null;
  }
}

const NO_EDIT = { state: "gone", editors: null } as const;
/** The live edit of one of the issue's texts on GitHub; null for any other field. */
const liveEdit = (store: Store, issueId: string, field: string): RemoteEdit | null => (isTextField(field) ? store.remoteEdits.liveOf({ issueId }, field) : null);

/** The text of an edit as a change is shown against it: with who else made it last, and when. */
function theirsOfEdit({ theirs, editors, token, remoteUpdatedAt, updatedAt }: RemoteEdit): NonNullable<PendingChange["theirs"]> {
  const editor = mainEditor(editors);
  return { value: theirs, changedAt: editor?.at ?? remoteUpdatedAt ?? updatedAt, changedBy: editor?.login ?? null, token };
}

/** The conflicts with GitHub's texts, each that is an edit in the record with who made it. */
export const withEditors = (store: Store, issueId: string, conflicts: readonly RemoteIssueConflict[]): RemoteIssueConflict[] =>
  conflicts.map((conflict) => {
    const edit = liveEdit(store, issueId, conflict.field);
    if (edit?.token !== conflict.token || !edit.editors?.length) return conflict;
    const { changedAt, changedBy } = theirsOfEdit(edit);
    return { ...conflict, changedAt, changedBy, editors: edit.editors, sure: edit.sure === true };
  });

/**
 * Makes one question of a change that waits and somebody's edit of the same text that is open: the change is in conflict with that text, unmerged,
 * and its answer settles both. One in conflict with that text already is told who made it. Not a change that waits to replace a text the
 * user was shown, nor one whose value a send may still reach. One that waits to replace a text the user's own was put back over since is made
 * over their own again.
 */
export function meetEdits(store: Store, actor: Actor, issueId: string, at: Date = new Date()): void {
  store.transaction(() => {
    for (const change of store.pendingChanges.outstanding(issueId, at.getTime())) {
      const { field, theirs: over } = change;
      if (change.state === "waiting" && over?.token != null && isTextField(field) && store.remoteEdits.isPutBack({ issueId }, field, over.token)) store.pendingChanges.update(actor, change.id, { theirs: null });
      const edit = liveEdit(store, issueId, field);
      if (edit === null || !isOpenEdit(edit) || isSendUnderWay(store, issueId, change.field, at.getTime())) continue;
      const theirs = theirsOfEdit(edit);
      if (change.state === "conflict") {
        if (change.theirs === null || change.theirs.token === edit.token) store.pendingChanges.update(actor, change.id, { theirs });
      } else if (change.theirs?.token == null) {
        const names = [...new Set(edit.editors!.filter(({ yours }) => !yours).map((editor) => editorName(editor)))].join(", ");
        const isOwnNewest = edit.editors![0]?.yours === true;
        store.pendingChanges.update(actor, change.id, { state: "conflict", why: `${names === "" ? "somebody else may have" : names} edited its ${change.field} on GitHub${isOwnNewest ? ", and you did last" : ""}, so it waits for your answer`, theirs });
        guardShown(store, issueId, change.field, at);
      }
    }
  });
}

/**
 * Settles an edit as the remote's answer on who made it says: one the user made, or somebody else's of the checkboxes alone of an issue's body or an ordinary comment, comes into its
 * row, and any other of theirs meets the change that waits (`meetEdits`). `began` is that of `takeEdit`. Answers the row as it was before it took the text, null where it took none.
 */
export function settleRemoteEdit(store: Store, edit: RemoteEdit, judgment: RemoteEditJudgment, began: string | null): MirroredRow | null {
  return store.transaction(() => {
    const { state } = judgment.state === "open" ? asTicks(store, edit, judgment) : judgment;
    // The user blanked their own comment: the record keeps its text, and the row ends as one with no edit, so the same blank is not asked about again.
    if (state === "taken" && isBlankComment(edit)) {
      store.remoteEdits.judge(SYNCER, edit, { state: "gone", editors: [], sure: true });
      return null;
    }
    if (!store.remoteEdits.judge(SYNCER, edit, { ...judgment, state })) return null;
    if (state === "open" && edit.issueId !== null) meetEdits(store, SYNCER, edit.issueId);
    return state === "taken" || state === "ticked" ? takeEdit(store, edit, mainEditor(judgment.editors)?.login ?? null, began) : null;
  });
}

/** An edit of somebody else's as it is settled: one of a body's checkboxes alone is taken unasked, `ticked` where a required outcome was ticked in it, unless the user ticked it. One of a note or a decision tmb posted asks like any other, and so does one that has another attribution line, which says whose decision the text is. */
function asTicks(store: Store, { issueId, commentId, field, theirs, attribution }: RemoteEdit, judgment: RemoteEditJudgment): Pick<RemoteEditJudgment, "state"> {
  if (field === "title") return judgment;
  const row = (issueId === null ? store.mirror.rowOf("comment", commentId!) : store.mirror.rowOf("issue", issueId))!;
  if (issueId === null && row.kind !== "comment") return judgment;
  const body = String(row.body ?? "");
  if (!isTicksAlone(body, theirs) || (row.decided_by ?? null) !== attribution.decided_by || (row.agent_family ?? null) !== attribution.agent_family) return judgment;
  const toConfirm = issueId === null ? [] : newlyMet(body, theirs).filter((outcome) => judgment.tickers?.get(outcome)?.yours !== true);
  return { state: toConfirm.length > 0 ? "ticked" : "taken" };
}

/** Guards a value whose conflict is shown from here on. The guard of a send that is still under way stays: what was shown may be what that send is about to replace. */
function guardShown(store: Store, issueId: string, field: string, at: Date): void {
  const guard = store.remoteGuards.get(issueId, field);
  const setAt = at.toISOString();
  if (guard?.sent && isUnderWay(guard.setAt, at.getTime())) return;
  store.remoteGuards.set(issueId, field, { setAt, sent: false, read: false });
}
/** Whether the answer to a send of this value never came, and nobody was shown what GitHub holds since. */
const isUnheard = (store: Store, issueId: string, field: string): boolean => store.remoteGuards.get(issueId, field)?.sent === true;

/** Whether a write of this value may still reach the remote at `now`, whatever became of the change that asked for it. */
function isSendUnderWay(store: Store, issueId: string, field: string, now: number): boolean {
  const guard = store.remoteGuards.get(issueId, field);
  return guard !== null && guard.sent && isUnderWay(guard.setAt, now);
}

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
const addressOf = (store: Store, row: MirroredRow) => ({ remote: String(row.remote), url: String(row.remote_url ?? ""), logins: loginsOnRow(store, row), isStatusRead: store.mirror.isStatusMirrored(row.id) });

/** The Human's edit of a mirrored issue: `target` is what it is compared by, the record's values or those whose token was given, `write` its own send, and `changes` its rows, one a value. */
export type HumanEdit = { row: MirroredRow; edit: RemoteIssueEdit; target: HumanEditTarget; actor: Actor; write: IssueWrite; changes: readonly PendingChange[] };

/**
 * Keeps the state with its status a call names though the issue shows it already, as one that was made: while the remote may hold a body of the
 * Human's the record has not read, the outcomes are settled or a close of tmb's own is outstanding, it is their word on the state, by which that close is
 * judged (`isKeptOpen`). Else writes nothing.
 *
 * `askedAt` here and below is the time of the call, read once in it: all that one call keeps has that time, which says that it is one act.
 */
export function nameShownState(store: Store, actor: Actor, row: MirroredRow, named: StateWithStatus | undefined, askedAt: string): void {
  if (named === undefined) return;
  const live = store.pendingChanges.live(row.id);
  // Set back while a send is under way, it is kept as a change already.
  if (live.some(({ field, value }) => field === "state" && sameValue(value, named))) return;
  if (!store.pendingChanges.list(row.id).some((change) => change.field === "body" && mayHaveLanded(change)) && !isCloseOutstanding(store, row.id) && outcomeState(String(row.body ?? "")).state !== "settled") return;
  store.pendingChanges.keep(actor, { issueId: row.id, field: "state", value: named, base: recordBase(store, row, ["state"]).state, baseUpdatedAt: readAt(row), askedAt, state: "applied", why: "the issue showed it already", theirs: null });
}

/** The edits of a call that named the value they were typed over. */
export type TypedEdits = Partial<Record<MergedField, TypedEdit>>;

/**
 * Keeps a change by the steps a later edit typed over it is known by (`mergeTyped`): as typed over the value given, over the value the
 * user's change starts from, and as merged with the record's value. A step that changes nothing writes nothing.
 */
function keepTyped(store: Store, actor: Actor, change: Parameters<Store["pendingChanges"]["keep"]>[1], typed: TypedEdits): PendingChange {
  const edit = isMergedField(change.field) ? typed[change.field] : undefined;
  if (edit === undefined || change.base === undefined) return store.pendingChanges.keep(actor, change);
  const { id } = store.pendingChanges.keep(actor, { ...change, value: edit.typed, base: edit.given });
  store.pendingChanges.update(actor, id, { base: edit.over });
  store.pendingChanges.update(actor, id, { value: change.value, base: change.base });
  return store.pendingChanges.get(id)!;
}

/**
 * An edit made now, in the record before GitHub is asked. `given` holds the tokens of the values it replaces, by field, the state's under
 * `state` or `status`; a change made with one keeps the value it stands for as the one to replace (`answeredValue`). `named` is the
 * state with its status the call names, also where the issue shows it already, which is no edit (`nameShownState`). An edit of `typed` that
 * is in conflict with the record's value is kept over the older value, so the comparison with GitHub finds that conflict too.
 */
export function humanEdit(store: Store, actor: Actor, row: MirroredRow, edit: RemoteIssueEdit, given: Readonly<Record<string, unknown>> | undefined, askedAt: string, named?: StateWithStatus, typed: TypedEdits = {}): HumanEdit {
  return store.transaction(() => {
    const values = valuesOf(edit);
    /** The texts on GitHub the user already chose to replace, by keeping their own. */
    const kept = [...values.keys()].flatMap((field) => {
      const edit = liveEdit(store, row.id, field);
      return edit?.state === "kept" && given?.[field] === undefined ? [[field, theirsOfEdit(edit)] as const] : [];
    });
    const keptOver = new Map<string, PendingChange["theirs"]>(kept);
    const tokens = [...Object.entries(given ?? {}).map(([field, token]) => [changeField(field), token] as const), ...kept.map(([field, { token }]) => [field, token] as const)];
    const shown = given === undefined && tokens.length === 0 ? undefined : Object.fromEntries(tokens);
    const earlier = new Map(store.pendingChanges.outstanding(row.id).map(({ field, theirs }) => [field, theirs]));
    const over = Object.fromEntries(Object.entries(typed).flatMap(([field, edit]) => (edit.isConflict ? [[field, edit.over]] : [])));
    const base: RemoteIssueBase = { ...recordBase(store, row, values.keys()), ...(readAt(row) === null ? {} : over) };
    // The guards that are over go before the edit leaves a live change behind.
    store.remoteGuards.endRead(row.id);
    const changes = [...values].map(([field, value]) => {
      const theirs = keptOver.get(field) ?? answeredValue(store, row, field, shown?.[field], earlier.get(field) ?? null);
      return keepTyped(store, actor, { issueId: row.id, field, value, base: base[field as keyof RemoteIssueBase], baseUpdatedAt: readAt(row), askedAt, state: "sending", why: null, theirs, sendingUntil: new Date(Date.parse(askedAt) + SENDING_MS).toISOString() }, typed);
    });
    if (!values.has("state")) nameShownState(store, actor, row, named, askedAt);
    const write = new IssueWrite(store, row.id, actor);
    const target: HumanEditTarget = { ...addressOf(store, row), rebase: (...read) => write.rebase(changes, shown, ...read), remoteUpdatedAt: readAt(row), base, shown, shownState: shown?.state === undefined ? undefined : earlier.get("state")?.value };
    return { row, edit, target, actor, write, changes };
  });
}

/**
 * The value of GitHub's that a change given with `token` was made over; null with none. A list or a body is merged from it, so it is found by the
 * token however often GitHub's value moved on since. One no conflict showed is refused, as the edit would undo what it did not see there. Any other
 * value is not merged, so there only the token of the change `kept` counts.
 */
function answeredValue(store: Store, row: MirroredRow, field: RemoteIssueField, token: unknown, kept: PendingChange["theirs"]): PendingChange["theirs"] {
  if (token === undefined) return null;
  if (kept !== null && kept.token === token) return kept;
  if (!isMergedField(field)) return null;
  const shown = store.pendingChanges.shownWith(row.id, field, token);
  if (shown !== null) return shown.theirs;
  throw new HandlerError("refused", `issue ${row.id} was not changed: the token given for its ${field} stands for no value of GitHub's that you were shown, so tmb cannot tell what the change was made over. Nothing was sent, and an earlier change to it is kept as it was. Look at the issue again, then make the change with the token it shows, or with none.`);
}

/** Those of `fields` of which a change is on its way to GitHub: setting one to the value the issue shows is then a change of its own (`setBack`). */
export function fieldsUnderWay<Field extends string>(store: Store, issueId: string, fields: readonly Field[]): Field[] {
  const now = Date.now();
  const live = store.pendingChanges.live(issueId);
  return fields.filter((name) => isSendUnderWay(store, issueId, changeField(name), now) || live.some((change) => change.field === changeField(name) && isSending(change, now)));
}

/**
 * Keeps the values an edit sets back to those the issue shows while a change of them is on its way: each waits, as the newest of its value.
 * GitHub is not asked now, as what it holds may be about to change; the first sync once that send is over makes it, or finds it held.
 */
export function setBack(store: Store, actor: Actor, row: MirroredRow, edit: RemoteIssueEdit, typed: TypedEdits, askedAt: string): void {
  const values = valuesOf(edit);
  const base = recordBase(store, row, values.keys());
  store.transaction(() => {
    for (const [field, value] of values) keepTyped(store, actor, { issueId: row.id, field, value, base: base[field as keyof RemoteIssueBase], baseUpdatedAt: readAt(row), askedAt, state: "waiting", why: UNDER_WAY, theirs: null }, typed);
  });
}
const UNDER_WAY = "another change of yours to it is being sent to GitHub now";

/** The edit as it was sent, or shown in a conflict: with its lists and body merged with what GitHub holds. */
export function asSent(asked: HumanEdit): HumanEdit {
  const merged = asked.changes.map((change) => asked.write.asMerged(change)).filter(({ field }) => isMergedField(field));
  return { ...asked, edit: { ...asked.edit, ...Object.fromEntries(merged.map(({ field, value }) => [field, value])) } };
}

/** For the Human's own send. */
export const checkEdit = ({ write, changes }: HumanEdit): BeforeSend => (check) => write.check(changes, check);

/** Ends an edit's write that the remote did not take: `answer` is its refusal, or what it left. */
export const endEdit = ({ write, changes }: HumanEdit, answer: { named?: true; unheard?: true }): void => write.end(changes, () => heardOf(answer));

/** Settles each change of the edit's fields that this call may still end, as `outcomeOf` says. One a sync took up, as its mark ran out, is not, nor one a newer change replaced, unless it was made. */
function settle(store: Store, { edit, changes, actor, write }: HumanEdit, outcomeOf: (change: PendingChange) => PendingChangeUpdate): void {
  const fields = valuesOf(edit);
  store.transaction(() => {
    for (const change of changes.filter(({ field }) => fields.has(field as RemoteIssueField))) {
      const outcome = outcomeOf(change);
      if (write.mayEnd(change, outcome)) store.pendingChanges.update(actor, change.id, outcome);
    }
  });
}

/**
 * Keeps an edit the remote did not take: every field waits for `why`, but one in conflict, which waits for the Human and is guarded. With
 * GitHub not asked, an earlier conflict that the edit gave no token for is still unanswered, unless an answer to it is on its way, so the edit is in that conflict, merged with its value where that is no text of somebody else's. One a newer
 * change is on its way over is kept beneath that; one a newer change took the place of is not, and those fields are answered.
 */
export function keepEdit(store: Store, asked: HumanEdit, why: string, conflicts: readonly RemoteIssueConflict[] = []): RemoteIssueField[] {
  const { row, edit, write, changes } = asked;
  const now = new Date();
  settle(store, asked, (change) => {
    const conflict = conflicts.find((each) => each.field === change.field);
    if (conflict !== undefined) {
      if (write.holds(change)) guardShown(store, row.id, change.field, now);
      return { state: "conflict", why: null, theirs: theirsOf(conflict), ...write.mergeKept(change) };
    }
    const earlier = store.pendingChanges.outstanding(row.id).find(({ field }) => field === change.field);
    if (earlier?.state === "conflict" && earlier.theirs !== null && change.theirs?.token !== earlier.theirs.token && !write.started && write.calledOff !== UNDER_WAY && conflicts.length === 0) {
      const isApart = isTextField(change.field) && mayBeOthers(store, store.mirror.rowOf("issue", row.id)!, change.field, String(earlier.theirs.value));
      const merged = isApart ? null : mergeOnto(store, change, earlier.theirs.value, { isGuarded: true });
      return { state: "conflict", why: `${why}; and GitHub's value is not the one you were shown, so it waits for your answer`, theirs: earlier.theirs, ...(merged === null ? {} : { value: merged.value, base: merged.from }) };
    }
    const held = write.isNewest(change) ? heldBack(store, row, change) : BENEATH;
    return { state: "waiting", why: held !== null && held !== why ? `${why}; and ${held}` : conflicts.length > 0 ? `${why}, and ${NEXT_SYNC}` : why };
  });
  meetEdits(store, asked.actor, row.id, now);
  return changes.filter(({ id, field }) => valuesOf(edit).has(field as RemoteIssueField) && store.pendingChanges.get(id)!.state === "discarded").map(({ field }) => field as RemoteIssueField);
}

/** Settles an edit GitHub refused for good, for `why`: an earlier change of the field is again the one that counts. */
export const dropEdit = (store: Store, asked: HumanEdit, why: string): void => settle(store, asked, () => ({ state: "refused", why }));

/** What the Human is told of the fields of an edit that was not kept, as a newer change of them was made. */
export function notKept(edit: RemoteIssueEdit, fields: readonly RemoteIssueField[]): string {
  const values = valuesOf(edit);
  return `Your change to its ${list(fields.map((field) => changeLabel({ field, value: values.get(field)! })))} is not kept: another change of yours to it was made while this one was on its way, and takes its place.`;
}

const NEXT_SYNC = "the next sync sends it";
/** Why a change that waits beneath a newer one is not sent for now. */
const BENEATH = "a newer change of yours to it is on its way, which takes its place unless GitHub takes nothing of that one";
/** What becomes of the issue's waiting changes of these fields, in plain words, with the fields of each: the next sync sends them, or asks first, or why none does. */
export function outlooks(store: Store, row: MirroredRow, fields: Iterable<string>): { fields: string[]; sent: boolean; text: string }[] {
  const waiting = changesOf(store.pendingChanges.outstanding(row.id), fields).filter(({ state }) => state === "waiting");
  const newest = new Set(store.pendingChanges.newest(row.id).map(({ id }) => id));
  const isBeneath = ({ id }: PendingChange) => !newest.has(id);
  const unheard = "the next sync looks whether GitHub holds it, and asks you if not";
  const byReason = Map.groupBy(waiting, (change) => (isBeneath(change) ? BENEATH : heldBack(store, row, change)) ?? (isUnheard(store, row.id, change.field) ? unheard : NEXT_SYNC));
  return [...byReason].map(([text, changes]) => ({ fields: changes.map(changeLabel), sent: text === NEXT_SYNC || text === unheard, text }));
}

const MOVED = "the issue moved to ";
const sameValue = (one: Value, other: Value): boolean => JSON.stringify(one) === JSON.stringify(other);
/** The remote's time of the issue as the record last read it. */
const readAt = (row: MirroredRow): string | null => (typeof row.remote_updated_at === "string" && row.remote_updated_at.trim() !== "" ? row.remote_updated_at : null);
const theirsOf = ({ theirs, changedAt, changedBy, token }: RemoteIssueConflict): PendingChange["theirs"] => ({ value: theirs, changedAt, changedBy, token });
/** What a refused field holds on the remote, by the field its change is kept under. */
const untakenOf = (untaken: readonly NotTaken[], field: string): NotTaken | undefined => untaken.find((each) => changeField(each.field) === field);

const refusalOf = (names: readonly string[]): string => `GitHub did not take the change and holds ${list(names) || "none"}: your account may have no push access there`;
const inPartOf = (names: readonly string[]): string => `GitHub took only a part of the change and holds ${list(names) || "none"}: your account may have no push access there`;
const leavesOut = (field: string): string => `GitHub's answer leaves out its ${field}, so it is not known whether it took the change`;

/**
 * Settles an edit the remote answered: each field it now holds as the Human asked is made, and one it did not take, or took in part, says so. Answers the
 * older changes that are over as the remote took a part of a dropped one; where it took nothing, an older one is again the one that counts.
 */
export function settleEdit(store: Store, asked: HumanEdit, untaken: readonly NotTaken[], answer: TakenAnswer): PendingChange[] {
  const over: PendingChange[] = [];
  settle(store, asked, (change) => {
    const { field } = change;
    const refused = untakenOf(untaken, field);
    if (refused === undefined) return { state: "applied", why: null };
    if (refused.names === null) return { state: "refused", why: leavesOut(field) };
    const written = answer.wrote?.find((each) => each.field === field);
    const ended = written === undefined ? [] : store.pendingChanges.replaceOlder(asked.actor, change, (older) => isTakenInPart(asked.write.asMerged(change).value, older.value, written));
    over.push(...ended);
    return ended.length > 0 || (written !== undefined && hasMoved(written)) ? { state: "applied_in_part", why: inPartOf(refused.names) } : { state: "refused", why: refusalOf(refused.names) };
  });
  followOwnWrite(store, asked.actor, asked.row.id, answer, asked.changes, asked.write.began, (field) => asked.write.wasGuarded(field));
  return over;
}

/** What the Human is told of the older changes that ended with an edit GitHub took a part of. */
export const olderOver = (over: readonly PendingChange[]): string =>
  `Your earlier change to its ${labels(over)} is over and no sync sends it: you asked for another value later, and GitHub holds a part of that one.`;

/** What an answer to a write says of a field: no more than a refusal of the priority says of it, and nothing where it leaves the field out. */
const heardIn = (left: Extract<TakenAnswer["left"], object> | undefined, untaken: readonly NotTaken[]) => (field: string): Heard =>
{
  if (field === left?.field) return heardOf(left);
  const refused = untakenOf(untaken, field);
  return refused === undefined ? "named" : refused.names === null ? "nothing" : "other";
};
/** Ends the write of an edit the remote answered. */
export const endTaken = ({ write, changes }: HumanEdit, { left }: TakenAnswer, untaken: readonly NotTaken[]): void => write.end(changes, heardIn(left, untaken));

/** The live changes the Human takes back by keeping the remote's value of `fields`; refused while one of them is being sent. */
export function changesTakenBack(store: Store, issueId: string, fields: Iterable<string>): PendingChange[] {
  const changes = changesOf(store.pendingChanges.live(issueId), fields);
  refuseWhileSending(changes, issueId);
  return changes;
}

/**
 * Settles changes the Human took back, all or none, before anything else of the call is done, so no process sends one from here on.
 * Refuses, with nothing settled, when another process began to send one since they were read, sent it, or the Human replaced it.
 * Of the fields `takes`, the record takes GitHub's text at once where it is an edit the change was shown against. Answers what the call says of them, null of none.
 */
export function takeBack(store: Store, actor: Actor, changes: readonly PendingChange[], takes: readonly string[] = []): string | null {
  return store.transaction(() => {
    const now = changes.map(({ id }) => store.pendingChanges.get(id)!);
    if (now.length === 0) return null;
    const { issueId } = now[0]!;
    refuseWhileSending(now, issueId);
    const moved = now.filter(({ state, why }) => state === "applied" || state === "applied_in_part" || why === REPLACED);
    if (moved.length > 0) throw new HandlerError("refused", `issue ${issueId} was not changed: your earlier change to its ${labels(moved)} was sent to GitHub or replaced just now. Look at the issue again.`);
    const inDoubt = now.filter(({ field }) => isUnheard(store, issueId, field));
    for (const change of now) {
      const why = inDoubt.includes(change) ? "the user kept GitHub's value; an earlier send of it may have reached GitHub" : "the user kept GitHub's value";
      store.pendingChanges.update(actor, change.id, { state: "discarded", why, sendingUntil: sentUntil(store, change) });
      const edit = takes.includes(change.field) ? liveEdit(store, issueId, change.field) : null;
      if (edit === null || edit.token !== change.theirs?.token) continue;
      store.remoteEdits.answer(actor, edit.id, "remote");
      takeEdit(store, edit, change.theirs.changedBy, edit.createdAt);
    }
    const said = `Your earlier change to its ${labels(now)} is dropped, as you asked.`;
    if (inDoubt.length === 0) return said;
    const off = syncOff(store, store.mirror.rowOf("issue", issueId)!);
    const next = off === null ? "the next sync shows what GitHub holds" : `${off}, so look on GitHub for what it holds`;
    return `${said} GitHub may already hold ${inDoubt.length === now.length ? "it" : `your ${labels(inDoubt)}`}, as the answer to a send of it never came: ${next}.`;
  });
}

/** Who edited the text a change is shown against, as `ShownPendingChange` has them; nothing where that is no edit in the record that the remote was asked about. */
function theirsEditors(store: Store, issueId: string, field: string, token: string | null): Pick<ShownPendingChange, "theirsEditors" | "theirsSure"> {
  const edit = liveEdit(store, issueId, field);
  return edit === null || edit.token !== token || edit.editors === null ? {} : { theirsEditors: edit.editors, theirsSure: edit.sure === true };
}

/** A change as an answer gives it. */
export function shownChange(store: Store, { id, issueId, field, value, base, state, why, askedAt, theirs }: PendingChange): ShownPendingChange {
  // The remote's id names a milestone the record holds, as an edit takes no other.
  const shown = (held: Value): Value => (field === "milestone" && typeof held === "string" ? (((store.mirror.findMirrored("milestone", held) ?? recordMilestone(store, field, held))?.title as string | undefined) ?? held) : held);
  return {
    id,
    field,
    value: shown(value),
    ...(base === undefined ? {} : { base: shown(base) }),
    state,
    ...(why === null ? {} : { why }),
    askedAt,
    // While it waits for GitHub, the value it is to replace is answered already, so there is nothing to choose.
    ...(theirs === null || state === "waiting" ? {} : { theirs: theirs.value, theirsChangedAt: theirs.changedAt, theirsChangedBy: theirs.changedBy, ...theirsEditors(store, issueId, field, theirs.token), ...(theirs.token === null ? {} : { token: theirs.token }) }),
    ...(isUnheard(store, issueId, field) ? { inDoubt: true } : {}),
  };
}

/** The labels of the issue's live changes: those GitHub was seen to hold, which the record may not have read yet, and those asked for, which were checked then. */
export const labelsInPlay = (store: Store, issueId: string): string[] =>
  store.pendingChanges.live(issueId).filter(({ field }) => field === "labels").flatMap(({ value, base, theirs }) => [value, base, theirs?.value].flatMap((names) => (Array.isArray(names) ? (names as string[]) : [])));

/** The issue's live changes as an answer gives them; with `fields`, only those of them. */
export function shownPending(store: Store, issueId: string, fields?: Iterable<string>): ShownPendingChange[] {
  const changes = store.pendingChanges.outstanding(issueId);
  return (fields === undefined ? changes : changesOf(changes, fields)).map((change) => shownChange(store, change));
}

/** That the issue's repo has issue sync off, in plain words; null when it is on. */
function syncOff(store: Store, row: MirroredRow): string | null {
  const repo = store.repoNameById(String(row.repo_id));
  return syncOf(settingsOf(readSettings(store), repo)).issues.enabled ? null : `issue sync is off for ${repo === null ? "this project" : `the repo ${repo}`}`;
}

/** The milestone a change names by its record id, as GitHub had none of its title when the issue was posted; null for any other value. */
const recordMilestone = (store: Store, field: string, value: Value): MirroredRow | null => (field === "milestone" && typeof value === "string" ? store.mirror.rowOf("milestone", value) : null);

/** Why no sync may send this change now, in plain words; null when one may. Read from the settings in force at the time of the send. */
function heldBack(store: Store, row: MirroredRow, { field, value, theirs }: Pick<PendingChange, "field" | "value" | "theirs">): string | null {
  const settings = readSettings(store);
  const repo = store.repoNameById(String(row.repo_id));
  const off = syncOff(store, row);
  if (off !== null) return `${off}, so no sync sends it`;
  if ((BIDIRECTIONAL_FIELDS as readonly string[]).includes(field)) {
    const blocked = fieldsNotSent(dirname(store.folder), settings, repo, String(row.remote));
    if (blocked !== null) return `${blocked.why} tmb does not send its ${field}; ${blocked.ways} to send it`;
  }
  // With a token, the user chose to replace the very text it stands for.
  const edited = heldByPutBack(store, row.id, field) ?? (theirs?.token == null ? heldByEdit(store, row.id, field) : null);
  if (edited !== null) return edited;
  const milestone = recordMilestone(store, field, value);
  if (milestone !== null && milestone.remote_id === null) return `GitHub has no milestone titled ${JSON.stringify(milestone.title)}, and tmb makes none, so it is sent once there is one`;
  if (field === "state" && (value as StateWithStatus).state === "closed" && row.state !== "closed") {
    const busy = closeBlockingTasks(store, row.id);
    if (busy.length > 0) return `${busy.length === 1 ? "a task" : `${busy.length} tasks`} on the issue ${busy.length === 1 ? "is" : "are"} not finished, so it is not closed yet`;
  }
  return null;
}

/** Whether to go on with the issue's other waiting changes, and with those of other issues (`every`), not once the remote could answer for none, until the time it named, if any. */
type SendOutcome = { goOn: true } | { goOn: false; every: boolean; waitUntil: string | null };
const GO_ON: SendOutcome = { goOn: true };
const stopAfter = ({ everyIssue, waitUntil }: { everyIssue?: true; waitUntil?: string }): SendOutcome => ({ goOn: false, every: everyIssue === true, waitUntil: waitUntil ?? null });

/**
 * Tries every waiting change to an issue mirrored from `remote` again, as the syncer after it read that remote's issues. Each is compared
 * with the value the record held when it was asked for, and sent only while the settings in force allow it. Asks the remote nothing when
 * none waits. What only one issue's answers are to blame for, as a list that never ends, holds no other issue's changes back. Answers the time the remote asked to wait until, null when it did not. A change in conflict is the Human's, and is not sent.
 * Never throws: a change it failed on waits, and says why.
 */
export async function sendPendingChanges(store: Store, remote: string, writer: RemoteIssueWriter, clock: () => Date = () => new Date()): Promise<string | null> {
  for (const issueId of store.pendingChanges.issuesWaiting(remote)) {
    const outcome = await new IssueSend(store, issueId, writer, clock).run();
    if (!outcome.goOn && outcome.every) return outcome.waitUntil;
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
      const outcome = await this.sendWaiting();
      if (this.write.isCloseDue) await closeIssuesIfDone(this.store, SYNCER, [this.issueId], this.writer);
      return outcome;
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

  /** The issue's changes to send: the newest of each value, waiting, and with no send of the value under way, as what the remote holds then says nothing of how it ends. One whose run was killed waits from here on. */
  private waiting(): PendingChange[] {
    const now = this.clock().getTime();
    return this.store.transaction(() => {
      for (const change of this.store.pendingChanges.newest(this.issueId)) {
        if (change.state !== "sending" || isSending(change, now)) continue;
        this.store.pendingChanges.update(SYNCER, change.id, { state: "waiting", why: "the run that sent it ended before it was over", sendingUntil: sentUntil(this.store, change) });
      }
      meetEdits(this.store, SYNCER, this.issueId, this.clock());
      for (const { id, field, value } of this.store.pendingChanges.newest(this.issueId)) {
        const remoteId = recordMilestone(this.store, field, value)?.remote_id;
        if (typeof remoteId === "string") this.store.pendingChanges.update(SYNCER, id, { value: remoteId });
      }
      return this.store.pendingChanges.newest(this.issueId).filter((change) => change.state === "waiting" && !isSending(change, now) && !isSendUnderWay(this.store, this.issueId, change.field, now));
    });
  }

  /** Why issues left the setting since this change was written, where the issue was opened without it; null for any other. */
  private leftSince(row: MirroredRow, { id }: PendingChange): string | null {
    return isOwedByPost(this.store, id) ? issuesLeft(this.store, String(row.repo_id)) : null;
  }

  /** Those the settings and the issue's tasks allow now; each other one says why it waits, and one the new issue still owes GitHub waits for the user once issues left the setting. */
  private allowed(row: MirroredRow, changes: readonly PendingChange[]): PendingChange[] {
    return changes.filter((change) => {
      const left = this.leftSince(row, change);
      if (left !== null) {
        this.note([change], { state: "conflict", why: askedSinceLeft(left) });
        return false;
      }
      const why = heldBack(this.store, row, change);
      if (why !== null) this.store.pendingChanges.update(SYNCER, change.id, { why });
      return why === null;
    });
  }

  /** Sends these changes in one write and settles each; what a conflict or a refusal of one leaves of the others is sent after it. It goes on only with fewer changes than it had, so it ends. */
  private async send(row: MirroredRow, changes: readonly PendingChange[]): Promise<SendOutcome> {
    if (changes.length === 0) return GO_ON;
    const answer = await this.writer(this.targetOf(row, changes), this.editOf(row, changes), (check) => this.check(row, changes, check));
    if (answer.ok) {
      await this.taken(row, changes, this.editOf(row, changes), answer);
      return answer.left?.temporary ? stopAfter(answer.left) : GO_ON;
    }
    this.write.end(changes, () => heardOf(answer));
    if (answer.stopped) {
      // Another run sends it, the Human changed it, or a setting did; the last says so here.
      this.allowed(row, this.waiting().filter(({ why }) => !why?.startsWith(MOVED)));
      return GO_ON;
    }
    if (answer.conflicts !== undefined && answer.conflicts.length > 0) {
      const left = this.settleConflicts(changes, withEditors(this.store, this.issueId, answer.conflicts));
      if (left.length < changes.length) return this.send(row, left);
      if (changes.length === 1) {
        this.note(changes, { why: `GitHub reported a conflict on the issue's ${list(answer.conflicts.map(({ field }) => field))}, which this change to its ${changes[0]!.field} does not name, so the change was not sent` });
        return GO_ON;
      }
    } else if (answer.temporary) {
      this.note(changes, { why: answer.why });
      return stopAfter(answer);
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
  private targetOf(row: MirroredRow, waiting: readonly PendingChange[]): HumanEditTarget {
    const changes = waiting.map((change) => this.write.asMerged(change));
    const shown = Object.fromEntries(changes.flatMap(({ field, theirs }) => (theirs?.token == null ? [] : [[field, theirs.token]])));
    return {
      ...addressOf(this.store, row),
      rebase: (...read) => this.write.rebase(waiting, shown, ...read),
      // The oldest, so the remote's timeline is read back to when the first of them was asked for.
      remoteUpdatedAt: changes.map((change) => change.baseUpdatedAt).reduce((a, b) => (a === null || b === null ? null : a < b ? a : b)),
      base: Object.fromEntries(changes.flatMap(({ field, base }) => (base === undefined ? [] : [[field, base]]))) as RemoteIssueBase,
      shown,
      shownState: changes.find(({ field, theirs }) => field === "state" && theirs?.token != null)?.theirs?.value,
    };
  }

  private editOf(row: MirroredRow, changes: readonly PendingChange[]): RemoteIssueEdit {
    const edit: Record<string, unknown> = Object.assign({}, ...changes.map((change) => this.write.asMerged(change)).map(({ field, value }) => (field === "state" ? value : { [field]: value })));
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
      if (changes.some((change) => heldBack(this.store, row, change) !== null || this.leftSince(row, change) !== null)) return false;
      return this.write.check(changes, check);
    });
  }

  /** The remote answered the write: the issue's row takes what it holds, in the name of whoever asked for the change, and each change is settled, all at once. */
  private async taken(row: MirroredRow, changes: readonly PendingChange[], edit: RemoteIssueEdit, answer: TakenAnswer): Promise<void> {
    const before = this.store.getIssue(this.issueId)!;
    this.store.transaction(() => {
      const { left } = answer;
      const others = changes.filter(({ field }) => field !== left?.field);
      const untaken = notTaken(this.store, left === undefined ? edit : { ...edit, [left.field]: undefined }, answer.issue);
      this.write.end(changes, heardIn(left, untaken));
      for (const { asker, fields } of this.byAsker(others)) recordAnswer(this.store, asker, row, fields, answer, edit);
      if (left !== undefined) this.note(changes.filter(({ field }) => field === left.field), { why: left.why, ...(left.temporary ? {} : { state: "conflict" }) });
      for (const change of others) {
        const refused = untakenOf(untaken, change.field);
        if (refused === undefined) this.note([change], { state: "applied", why: null });
        else if (refused.names === null) this.note([change], { why: leavesOut(change.field) });
        // One a newer change took the place of meanwhile is not the Human's to answer any more; a part of it that landed is said all the same.
        else if (!this.write.holds(change) && answer.wrote?.some((written) => written.field === change.field && hasMoved(written))) this.note([change], { state: "applied_in_part", why: inPartOf(refused.names) });
        // The value the Human answered to replace, and its token, are GitHub's from before this write.
        else this.note([change], { state: "conflict", why: refusalOf(refused.names), theirs: null });
      }
      followOwnWrite(this.store, SYNCER, this.issueId, answer, changes, this.write.began, (field) => this.write.wasGuarded(field));
    });
    const settled = (body: string): boolean => outcomeState(body).state === "settled";
    const after = this.store.getIssue(this.issueId)!;
    const body = changes.find(({ field }) => field === "body");
    // A status set before the merge can land after tmb's close, and reopens the issue; the close then follows it, unless a wish of the Human's stands against that (`isKeptOpen`).
    const isStateSent = changes.some(({ field }) => field === "state");
    if (!settled(after.body) || (!isStateSent && (body === undefined || settled(before.body)))) return;
    await closeIssuesIfDone(this.store, SYNCER, [this.issueId], this.writer);
  }

  /** The fields of these changes by who asked for each: the Human, but for what a new issue still owed GitHub, which is its writer's. */
  private byAsker(changes: readonly PendingChange[]): { asker: Actor; fields: Set<RemoteIssueField> }[] {
    const asked = changes.map(({ id, field }) => ({ field: field as RemoteIssueField, asker: this.store.history(id)[0]!.actor }));
    // With no change left, the remote's update time is still the Human's to record.
    if (asked.length === 0) return [{ asker: HUMAN, fields: new Set() }];
    return [...Map.groupBy(asked, ({ asker }) => JSON.stringify(asker)).values()].map((each) => ({ asker: each[0]!.asker, fields: new Set(each.map(({ field }) => field)) }));
  }

  /** Leaves each change in conflict to the Human, whichever side changed the value last. Returns the others. */
  private settleConflicts(changes: readonly PendingChange[], conflicts: readonly RemoteIssueConflict[]): PendingChange[] {
    const against = new Map<string, RemoteIssueConflict>(conflicts.map((conflict) => [conflict.field, conflict]));
    this.store.transaction(() => {
      for (const change of changes) {
        const conflict = against.get(change.field);
        if (conflict === undefined || !this.write.holds(change) || !this.write.hasSameBase(change)) continue;
        const guard = this.store.remoteGuards.get(this.issueId, change.field);
        const why = guard === null ? BOTH_CHANGED : `${guard.sent ? "an earlier send of it may have reached GitHub and been changed back since" : "GitHub's value is not one you chose to replace"}, so it waits for your answer`;
        this.note([change], { state: "conflict", why, theirs: theirsOf(conflict), ...this.write.mergeKept(change) });
        guardShown(this.store, this.issueId, change.field, this.clock());
      }
    });
    return changes.filter(({ field }) => !against.has(field));
  }

  /** Writes what became of these changes; not of one the Human replaced, unless it was made, took back or is sending since this run read it. */
  private note(changes: readonly PendingChange[], update: PendingChangeUpdate): void {
    this.store.transaction(() => {
      for (const change of changes.filter((each) => this.write.mayEnd(each, update))) this.store.pendingChanges.update(SYNCER, change.id, update);
    });
  }
}

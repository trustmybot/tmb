// An issue closes itself once its work is on the base branch (trustmybot/tmb#438): it has at least
// one task, none is still open, in review, ready or failed, and each closed task's work is merged.
// "Merged" is read from the record, never from git: a task closed by a merge, or a task whose
// feature branch is merged. Abandoned (dropped) tasks are ignored, so an issue whose tasks are all
// abandoned stays open, and an issue with no task never closes itself. Every move that can finish
// an issue's work calls closeIssuesIfDone: a task closing by a merge, a feature branch moving to
// merged, and a task abandoned; so does an edit of its body that settles its outcomes. Merged work
// alone does not close it (IP-10, record/required-outcomes.ts): its body must list at least one
// required outcome and none unmet.
import { type Actor, isAfterMerge, isSending, type Issue, issueWorkDone, mayHaveLanded, type MirroredRow, outcomeState, type PendingChange, REPLACED, reopenedBy, type StateWithStatus, type Store, type StoredEvent, SYNCER, type Task, tickedBy, unconfirmedTicks } from "../../record/index.ts";
import { APPROVED, type BeforeSend, FAILED, IN_PROGRESS, IN_REVIEW, recordableStatus, type RemoteIssueWriter } from "./common.ts";
import { dropClosedIssue } from "./pending-posts.ts";
import { followOwnWrite, isSameBody, recordAnswer } from "./mirrored-issue.ts";

export { issueWorkDone };

/** The task states that keep an issue from closing in tmb: work still under way or waiting on a decision. */
const CLOSE_BLOCKING_TASK_STATES = [IN_PROGRESS, IN_REVIEW, APPROVED, FAILED] as const;

/** The issue's tasks that keep it from closing in tmb. */
export const closeBlockingTasks = (store: Store, issueId: string): Task[] => CLOSE_BLOCKING_TASK_STATES.flatMap((state) => store.listTasks(state)).filter((task) => task.issueId === issueId);

/** tmb itself, as the part of it that writes: the actor of a move tmb makes after another one. */
export type TmbActor = Extract<Actor, { kind: "tmb" }>;

/** The tmb actor for an issue's own close after a move by `actor`: tmb's syncer when it made the move, otherwise tmb's lifecycle. */
export function lifecycleActor(actor: Actor): TmbActor {
  return actor.kind === "tmb" ? actor : { kind: "tmb", source: "lifecycle" };
}

/**
 * The moment from which the issue's required outcomes are settled without a break: when the record read the body that settled them, or, where the
 * remote may hold it as the Human asked for it (`mayHaveLanded`), when they did. Null while they are not settled.
 */
function settledBy(store: Store, issueId: string, history: readonly StoredEvent[]): { order: string; asked: PendingChange | null } | null {
  let settling: StoredEvent | null = null;
  let unsettled = "";
  for (const event of history) {
    if (typeof event.data.body !== "string") continue;
    if (outcomeState(event.data.body).state === "settled") settling ??= event;
    else [settling, unsettled] = [null, event.id];
  }
  if (settling === null) return null;
  const { id, data } = settling;
  // A tick GitHub took before the outcomes were last unsettled settled them another time, though its text is the same.
  const isTaken = ({ id: changeId }: PendingChange) => store.history(changeId).some((event) => event.data.state === "applied" && event.id > unsettled);
  const asked = store.pendingChanges.list(issueId).findLast((change) => change.field === "body" && (mayHaveLanded(change) || isTaken(change)) && isSameBody(change.value as string, String(data.body)) && askedBy(store, change.id) < id) ?? null;
  return { order: asked === null ? id : askedBy(store, asked.id), asked };
}

/** The event that recorded a change of the Human's as it was asked for: the events' order holds whatever the clock did. */
const askedBy = (store: Store, changeId: string): string => store.history(changeId)[0]!.id;

/**
 * Whether the Human's latest wish keeps the issue open, though its work is merged and its outcomes are settled. It does when it came with
 * the edit that settled them or later, and is a reopening, made here or on the remote, or a state or a status set after the merge: one set
 * before says how the work stood. A later wish to close it ends that. Asked before each close of tmb's own, and right before one is sent.
 */
export function isKeptOpen(store: Store, issueId: string): boolean {
  const history = store.history(issueId);
  const settled = settledBy(store, issueId, history);
  if (settled === null) return false;
  const isMirrored = store.mirror.rowOf("issue", issueId)?.remote_id != null;
  const reopened = reopenedBy(history);
  // The Human's own reopening of a mirrored issue is among their changes below, by when they asked for it.
  if (reopened !== null && reopened.actor.kind === (isMirrored ? "tmb" : "human") && reopened.id >= settled.order) {
    // A reopening read from the remote was made by the issue's update time at the latest, which may be before the Human settled the outcomes here.
    const by = reopened.data.remote_updated_at;
    /** Whether it may be the later one; the remote's times have whole seconds. */
    const isAfter = ({ askedAt }: PendingChange): boolean => typeof by !== "string" || Date.parse(by) >= Math.floor(Date.parse(askedAt) / 1000) * 1000;
    // A wish to close asked for after it ends it, though the reopening is read only later.
    const isEnded = store.pendingChanges.list(issueId).some((change) => change.field === "state" && isCloseWish(change) && !isAfter(change));
    if ((settled.asked === null || isAfter(settled.asked)) && !isEnded) return true;
  }
  if (!isMirrored) {
    const named = history.findLast(({ type, actor, data }) => type === "updated" && actor.kind === "human" && (typeof data.status === "string" || typeof data.state === "string"));
    return named !== undefined && named.id >= settled.order && isAfterMerge(store, issueId, { asked: named.id, askedAt: named.at });
  }
  /** Whether a change that leaves the issue open is a wish that it stays so. */
  const holds = ({ id, theirs, askedAt }: PendingChange): boolean => {
    const asked = askedBy(store, id);
    // Its base may have moved to a close of tmb's own since, so the state it was asked over is read from the history.
    const wasClosed = history.findLast((event) => typeof event.data.state === "string" && event.id < asked)?.data.state === "closed";
    return wasClosed || (theirs?.value as StateWithStatus | null | undefined)?.state === "closed" || isAfterMerge(store, issueId, { asked, askedAt });
  };
  let isWished = false;
  // One a later change took the place of, a wish to close too, counts on in that one, until the Human takes that back; null while there is none.
  let isReplacedWished: boolean | null = null;
  for (const change of store.pendingChanges.list(issueId).filter(({ field, id, askedAt }) => field === "state" && (askedBy(store, id) > settled.order || askedAt === settled.asked?.askedAt))) {
    const isClose = (change.value as StateWithStatus).state === "closed";
    if (change.state === "discarded" && change.why !== REPLACED) isReplacedWished = null;
    else if (change.state === "superseded" || (!isClose && !holds(change))) continue;
    else if (change.state === "discarded") isReplacedWished = !isClose;
    else [isWished, isReplacedWished] = [!isClose, null];
  }
  return isReplacedWished ?? isWished;
}

/** Whether a change asks to close the issue, and the Human did not take it back nor did it give way. */
const isCloseWish = ({ state, value }: PendingChange): boolean => (value as StateWithStatus).state === "closed" && state !== "superseded" && state !== "discarded";

/**
 * Whether an issue is to close as its text settles the last outcome now, or as a close tmb tried is due again; `before` is its row as it was.
 * So does a reopening from before that edit that is read only now; an edit that settles nothing leaves a reopened issue open.
 */
export function isCloseDue(store: Store, before: MirroredRow): boolean {
  const isSettled = (body: unknown): boolean => outcomeState(String(body)).state === "settled";
  const held = store.mirror.rowOf("issue", before.id)!;
  return ((!isSettled(before.body) || before.state === "closed") && isSettled(held.body)) || pendingIssueClose(store, held.id);
}

const CLOSE_INTENT = "tmb automatic issue close pending: ";
const CLOSE_FINISHED = "tmb automatic issue close intent cleared";

type CloseEvidence = { issueStateEvent: string; tasks: { id: string; doneEvent: string }[] };
type CloseIntent = { evidence: CloseEvidence; remoteUpdatedAt: string };

function closeEvidence(store: Store, issueId: string): CloseEvidence | null {
  if (!issueWorkDone(store, issueId)) return null;
  const issueStateEvent = store.history(issueId).findLast((event) => typeof event.data.state === "string")?.id;
  if (issueStateEvent === undefined) return null;
  const tasks: CloseEvidence["tasks"] = [];
  for (const task of store.listTasks().filter((task) => task.issueId === issueId && task.state !== "abandoned").sort((a, b) => a.id.localeCompare(b.id))) {
    const doneEvent = store.history(task.id).findLast((event) => event.data.state === "done")?.id;
    if (doneEvent === undefined) return null;
    tasks.push({ id: task.id, doneEvent });
  }
  return { issueStateEvent, tasks };
}

function lastCloseIntent(store: Store, issueId: string): { intent: string } | null {
  const comment = store.listComments(issueId).findLast((comment) =>
    comment.kind === "note" && comment.createdBy.kind === "tmb" &&
    (comment.body.startsWith(CLOSE_INTENT) || comment.body === CLOSE_FINISHED));
  return comment?.body.startsWith(CLOSE_INTENT) ? { intent: comment.body.slice(CLOSE_INTENT.length) } : null;
}

/** Whether a close of tmb's own of a mirrored issue is under way, or failed and may be tried again. */
export const isCloseOutstanding = (store: Store, issueId: string): boolean => lastCloseIntent(store, issueId) !== null;

function clearCloseIntent(store: Store, actor: TmbActor, issueId: string): void {
  if (lastCloseIntent(store, issueId) !== null) store.appendComment(actor, { issueId, kind: "note", body: CLOSE_FINISHED });
}

/** Retry only a recorded close whose issue state and delivered tasks still match the original evidence, and which no wish of the Human's stands against (`isKeptOpen`). */
export function pendingIssueClose(store: Store, issueId: string): boolean {
  const last = lastCloseIntent(store, issueId);
  if (last === null) return false;
  let recorded: CloseIntent | null = null;
  try {
    recorded = JSON.parse(last.intent) as CloseIntent;
  } catch {
    clearCloseIntent(store, { kind: "tmb", source: "syncer" }, issueId);
    return false;
  }
  const issue = store.getIssue(issueId);
  const evidence = closeEvidence(store, issueId);
  if (typeof recorded?.remoteUpdatedAt !== "string" || recorded.remoteUpdatedAt.trim() === "" ||
      issue === null || issue.state !== "open" || evidence === null ||
      JSON.stringify(evidence) !== JSON.stringify(recorded?.evidence) || unsettledLine(store, issue) !== null || isKeptOpen(store, issueId)) {
    clearCloseIntent(store, { kind: "tmb", source: "syncer" }, issueId);
    return false;
  }
  const row = store.mirror.rowOf("issue", issueId);
  return row !== null && typeof row.remote_updated_at === "string" && row.remote_updated_at.trim() !== "" && row.remote_updated_at !== recorded?.remoteUpdatedAt;
}

/**
 * The mirrored issues a change of the Human's to the state or the body may have kept open, and does no more: taken back, given way to the remote's newer change,
 * followed by a wish to close that was refused, or on its way when tmb's own close was called off for it. Their close is due (`closeIssuesIfDone`) and no edit or merge would try it. Not one whose close was tried (`pendingIssueClose`).
 */
export function issuesNoLongerKeptOpen(store: Store): string[] {
  return store.pendingChanges.issuesHeldOpen().filter((issueId) => {
    const issue = store.getIssue(issueId);
    return issue !== null && unsettledLine(store, issue) === null && issueWorkDone(store, issueId) && !isCloseOutstanding(store, issueId) && !isKeptOpen(store, issueId);
  });
}

/**
 * Closes each issue of `issueIds` whose work is done (issueWorkDone) and whose required outcomes
 * are settled (outcomeState), as `actor`; an issue that lists none, or has one unmet, stays open,
 * local or mirrored, with a line saying which. One the Human's latest wish keeps open (isKeptOpen) is left alone. A local issue
 * closes in the record at once, before this returns. A mirrored issue closes on the remote first,
 * through `remoteIssues`, and the record then takes what the remote holds; that write is the
 * returned promise. Where no writer is reachable, as in the syncer's fold or a read of the record,
 * a mirrored issue is left open here: the remote stays the truth, and the syncer folds its close
 * once it is closed there, or the next move made with a writer closes it. A refused or failed
 * remote close leaves the issue open. Never throws and never rejects, so it never fails the move
 * that called it; resolves to one line per issue it closed or could not close.
 */
export function closeIssuesIfDone(store: Store, actor: TmbActor, issueIds: Iterable<string>, remoteIssues?: RemoteIssueWriter): Promise<string[]> {
  const lines: string[] = [];
  const remote: Promise<void>[] = [];
  for (const issueId of new Set(issueIds)) {
    try {
      const issue = store.getIssue(issueId);
      if (issue === null || issue.state !== "open" || !issueWorkDone(store, issueId)) continue;
      const line = unsettledLine(store, issue);
      if (line !== null) {
        recordBlockedClose(store, actor, issueId, line);
        lines.push(line);
        continue;
      }
      if (isKeptOpen(store, issueId)) continue;
      const row = store.mirror.rowOf("issue", issueId);
      if (row === null || row.remote_id === null) {
        store.transaction(() => {
          store.updateIssue(actor, issueId, { state: "closed" });
          dropClosedIssue(store, actor, issueId);
        });
        lines.push(`issue ${issueId}: its work is all on the base branch, so it is closed`);
        continue;
      }
      if (row.remote_gone_at !== null || remoteIssues === undefined) continue;
      remote.push(closeMirrored(store, actor, row, remoteIssues).then((line) => void (line !== null && lines.push(line))));
    } catch (error) {
      const line = `issue ${issueId} was not closed: ${error instanceof Error ? error.message : String(error)}`;
      recordBlockedClose(store, actor, issueId, line);
      lines.push(line);
    }
  }
  return Promise.all(remote).then(() => lines);
}

/**
 * That an issue whose work is merged stays open for its outcomes; null when they are settled, in the issue's body and in the newest one the
 * Human still asks for, which may wait, be in conflict or be on its way, and somebody else ticked none of them that nobody confirmed. Every close of tmb's own asks it, when it is decided and right before it is sent.
 */
function unsettledLine(store: Store, { id, body }: Pick<Issue, "id" | "body">): string | null {
  const asked = store.pendingChanges.newest(id).find(({ field }) => field === "body")?.value as string | undefined;
  const { state, unmet } = [body, asked ?? body].map(outcomeState).find((each) => each.state !== "settled") ?? { state: "settled", unmet: 0 };
  if (state === "settled") return heldByTicks(store, id);
  const why = state === "none_listed" ? "it lists no required outcomes" : `${unmet} required ${unmet === 1 ? "outcome is" : "outcomes are"} unmet`;
  return `issue ${id}: its work is merged but ${why}, so it stays open`;
}

/** That outcomes somebody else ticked keep the issue open until they are confirmed; null with none. */
function heldByTicks(store: Store, id: string): string | null {
  const ticks = unconfirmedTicks(store, id);
  if (ticks.length === 0) return null;
  const count = ticks.flatMap(({ outcomes }) => outcomes).length;
  return `issue ${id}: its work is merged but ${tickedBy(ticks)} ticked ${count} of its outcomes on GitHub, so it stays open until the user or the planner confirms ${count === 1 ? "it" : "them"} with issue_confirm_ticks`;
}

/** Closes the mirrored issue `row`, whose close is due, and answers what came of it; null when nothing did. A row with no update time is read first, and judged anew by what the remote holds. Never rejects. */
async function closeMirrored(store: Store, actor: TmbActor, row: MirroredRow, remoteIssues: RemoteIssueWriter): Promise<string | null> {
  const keepOpen = (line: string): string => {
    recordBlockedClose(store, actor, row.id, line);
    return line;
  };
  try {
    const hasTime = typeof row.remote_updated_at === "string" && row.remote_updated_at.trim() !== "";
    const read = hasTime ? { at: String(row.remote_updated_at) } : await readBeforeClose(store, row, remoteIssues);
    if (read === null) return null;
    if ("line" in read) return keepOpen(read.line);
    const evidence = closeEvidence(store, row.id);
    if (evidence === null) return null;
    const intent = JSON.stringify({ evidence, remoteUpdatedAt: read.at } satisfies CloseIntent);
    if (lastCloseIntent(store, row.id)?.intent !== intent) store.appendComment(actor, { issueId: row.id, kind: "note", body: CLOSE_INTENT + intent });
    const line = await closeOnRemote(store, actor, row, read.at, remoteIssues);
    if (line.includes(" stays open:")) return keepOpen(line);
    clearCloseIntent(store, actor, row.id);
    return line;
  } catch (error) {
    return keepOpen(`issue ${row.id} was not closed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Reads the mirrored issue and records its body and state, by which its close is judged; the rest of it is left to the next sync, so the row still holds no update time. Answers that time, why the issue stays open, or null when it is not tmb's to close. */
async function readBeforeClose(store: Store, row: MirroredRow, remoteIssues: RemoteIssueWriter): Promise<{ at: string } | { line: string } | null> {
  const remote = String(row.remote);
  const answer = await remoteIssues({ remote, url: String(row.remote_url ?? ""), remoteUpdatedAt: null }, {});
  if (!answer.ok) return { line: `issue ${row.id} stays open: its work is all on the base branch, but tmb could not read it on ${remote}: ${answer.why}` };
  recordAnswer(store, { kind: "tmb", source: "syncer" }, row, new Set(["body", "state"]), answer, true);
  const issue = store.getIssue(row.id);
  if (issue === null || issue.state !== "open") return null;
  const line = unsettledLine(store, issue);
  if (line !== null) return { line };
  return isKeptOpen(store, row.id) ? null : { at: answer.issue.remoteUpdatedAt };
}

/** Closes the mirrored issue `row` on its remote where it was last updated at `updatedAt`, then records what the remote holds. Never rejects. */
async function closeOnRemote(store: Store, actor: TmbActor, row: MirroredRow, updatedAt: string, remoteIssues: RemoteIssueWriter): Promise<string> {
  const remote = String(row.remote);
  const began = new Date().toISOString();
  try {
    // Asked once the issue is read, right before the close is sent: what the Human did meanwhile counts. A state of theirs on its way, a close
    // too, is let through, with the reason they gave; one that closed the issue leaves nothing to close, and one that unticked an outcome no reason to.
    const beforeSend: BeforeSend = () => {
      const isTheirsUnderWay = store.pendingChanges.live(row.id).some((change) => change.field === "state" && isSending(change, Date.now()));
      const now = store.getIssue(row.id);
      return isTheirsUnderWay || now?.state !== "open" || unsettledLine(store, now) !== null || isKeptOpen(store, row.id) ? false : [];
    };
    const answer = await remoteIssues({ remote, url: String(row.remote_url ?? ""), remoteUpdatedAt: updatedAt }, { state: "closed" }, beforeSend);
    // One called off was not tried, so it is due again once what called it off is over (`issuesNoLongerKeptOpen`).
    if (!answer.ok && answer.stopped) clearCloseIntent(store, actor, row.id);
    if (!answer.ok) return `issue ${row.id} stays open: its work is all on the base branch, but ${remote} did not close it: ${answer.why}`;
    // Closed by somebody else: the next sync reads by whom, with their reason.
    if (answer.unsent) return `issue ${row.id} is closed on ${remote} already, so tmb leaves it as it was closed`;
    followOwnWrite(store, actor, row.id, answer, [], began);
    if (answer.issue.state !== "closed") return `issue ${row.id} stays open: ${remote} did not close it`;
    // Read again after the wait: a poll may have brought the close in meanwhile.
    const now = store.mirror.rowOf("issue", row.id) ?? row;
    const status = recordableStatus(answer.issue);
    if (now.state !== answer.issue.state || (now.state_reason ?? null) !== answer.issue.stateReason || (status.status !== undefined && now.status !== status.status)) {
      store.mirror.updateMirrored(actor, "issue", row.id, { state: answer.issue.state, state_reason: answer.issue.stateReason, ...status, ...(row.remote_updated_at === updatedAt ? { remote_updated_at: answer.issue.remoteUpdatedAt } : {}) });
    }
    return `issue ${row.id}: its work is all on the base branch, so it is closed on ${remote}`;
  } catch (error) {
    return `issue ${row.id} stays open: closing it on ${remote} failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}

function recordBlockedClose(store: Store, actor: TmbActor, issueId: string, body: string): void {
  try {
    // The ticks themselves keep it, and the planner is told of them.
    if (heldByTicks(store, issueId) === body) {
      for (const { edit } of unconfirmedTicks(store, issueId)) store.remoteEdits.holdClose(SYNCER, edit.id, body);
      return;
    }
    if (store.listComments(issueId).some((comment) => comment.body === body)) return;
    store.appendComment(actor, { issueId, kind: "note", body });
  } catch {
    // The caller still receives the reason if the record cannot keep the note.
  }
}

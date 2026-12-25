// An issue closes itself once its work is on the base branch (trustmybot/tmb#438): it has at least
// one task, none is still open, in review, ready or failed, and each closed task's work is merged.
// "Merged" is read from the record, never from git: a task closed by a merge, or a task whose
// feature branch is merged. Abandoned (dropped) tasks are ignored, so an issue whose tasks are all
// abandoned stays open, and an issue with no task never closes itself. Every move that can finish
// an issue's work calls closeIssuesIfDone: a task closing by a merge, a feature branch moving to
// merged, and a task abandoned; so does an edit of its body that settles its outcomes. Merged work
// alone does not close it (IP-10, record/required-outcomes.ts): its body must list at least one
// required outcome and none unmet.
import { type Actor, issueWorkDone, type MirroredRow, outcomeState, type Store, type Task } from "../../record/index.ts";
import { APPROVED, type BeforeSend, FAILED, IN_PROGRESS, IN_REVIEW, recordableStatus, type RemoteIssueWriter } from "./common.ts";
import { followOwnWrite } from "./mirrored-issue.ts";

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

function lastCloseIntent(store: Store, issueId: string): { intent: string; madeAt: string } | null {
  const comment = store.listComments(issueId).findLast((comment) =>
    comment.kind === "note" && comment.createdBy.kind === "tmb" &&
    (comment.body.startsWith(CLOSE_INTENT) || comment.body === CLOSE_FINISHED));
  return comment?.body.startsWith(CLOSE_INTENT) ? { intent: comment.body.slice(CLOSE_INTENT.length), madeAt: comment.createdAt } : null;
}

/** Whether a close of tmb's own of a mirrored issue is under way, or failed and may be tried again. */
export const isCloseOutstanding = (store: Store, issueId: string): boolean => lastCloseIntent(store, issueId) !== null;

function clearCloseIntent(store: Store, actor: TmbActor, issueId: string): void {
  if (lastCloseIntent(store, issueId) !== null) store.appendComment(actor, { issueId, kind: "note", body: CLOSE_FINISHED });
}

/** Retry only a recorded close whose issue state and delivered tasks still match the original evidence, and since which the Human named no state that leaves the issue open. */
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
      JSON.stringify(evidence) !== JSON.stringify(recorded?.evidence) || outcomeState(issue.body).state !== "settled" || store.pendingChanges.statesNamed(issueId).some(({ askedAt }) => askedAt > last.madeAt)) {
    clearCloseIntent(store, { kind: "tmb", source: "syncer" }, issueId);
    return false;
  }
  const row = store.mirror.rowOf("issue", issueId);
  return row !== null && typeof row.remote_updated_at === "string" && row.remote_updated_at.trim() !== "" && row.remote_updated_at !== recorded?.remoteUpdatedAt;
}

/**
 * Closes each issue of `issueIds` whose work is done (issueWorkDone) and whose required outcomes
 * are settled (outcomeState), as `actor`; an issue that lists none, or has one unmet, stays open,
 * local or mirrored, with a line saying which. A local issue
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
      const { state, unmet } = outcomeState(issue.body);
      if (state !== "settled") {
        const why = state === "none_listed" ? "it lists no required outcomes" : `${unmet} required ${unmet === 1 ? "outcome is" : "outcomes are"} unmet`;
        const line = `issue ${issueId}: its work is merged but ${why}, so it stays open`;
        recordBlockedClose(store, actor, issueId, line);
        lines.push(line);
        continue;
      }
      const row = store.mirror.rowOf("issue", issueId);
      if (row === null || row.remote_id === null) {
        store.updateIssue(actor, issueId, { state: "closed" });
        lines.push(`issue ${issueId}: its work is all on the base branch, so it is closed`);
        continue;
      }
      if (row.remote_gone_at !== null || remoteIssues === undefined) continue;
      if (typeof row.remote_updated_at !== "string" || row.remote_updated_at.trim() === "") {
        const line = `issue ${issueId} stays open: the remote update time is missing; sync the issue before closing it`;
        recordBlockedClose(store, actor, issueId, line);
        lines.push(line);
        continue;
      }
      const evidence = closeEvidence(store, issueId);
      if (evidence === null) continue;
      const intent = JSON.stringify({ evidence, remoteUpdatedAt: row.remote_updated_at } satisfies CloseIntent);
      if (lastCloseIntent(store, issueId)?.intent !== intent) {
        store.appendComment(actor, { issueId, kind: "note", body: CLOSE_INTENT + intent });
      }
      remote.push(closeOnRemote(store, actor, row, remoteIssues).then((line) => {
        if (!line.includes(" stays open:")) clearCloseIntent(store, actor, issueId);
        if (line.includes(" stays open:")) recordBlockedClose(store, actor, issueId, line);
        lines.push(line);
      }));
    } catch (error) {
      const line = `issue ${issueId} was not closed: ${error instanceof Error ? error.message : String(error)}`;
      recordBlockedClose(store, actor, issueId, line);
      lines.push(line);
    }
  }
  return Promise.all(remote).then(() => lines);
}

/** Closes the mirrored issue `row` on its remote, then records what the remote holds. Never rejects. */
async function closeOnRemote(store: Store, actor: TmbActor, row: MirroredRow, remoteIssues: RemoteIssueWriter): Promise<string> {
  const remote = String(row.remote);
  try {
    const named = store.pendingChanges.statesNamed(row.id).at(-1)?.id ?? "";
    // Called off where the Human names a state that leaves the issue open while the issue is read, right before the close is sent.
    const beforeSend: BeforeSend = () => (store.pendingChanges.statesNamed(row.id).some(({ id }) => id > named) ? false : []);
    const answer = await remoteIssues({ remote, url: String(row.remote_url ?? ""), remoteUpdatedAt: String(row.remote_updated_at) }, { state: "closed" }, beforeSend);
    if (!answer.ok) return `issue ${row.id} stays open: its work is all on the base branch, but ${remote} did not close it: ${answer.why}`;
    followOwnWrite(store, actor, row.id, answer);
    if (answer.issue.state !== "closed") return `issue ${row.id} stays open: ${remote} did not close it`;
    // Read again after the wait: a poll may have brought the close in meanwhile.
    const now = store.mirror.rowOf("issue", row.id) ?? row;
    const status = recordableStatus(answer.issue);
    if (now.state !== answer.issue.state || (now.state_reason ?? null) !== answer.issue.stateReason || (status.status !== undefined && now.status !== status.status)) {
      store.mirror.updateMirrored(actor, "issue", row.id, { state: answer.issue.state, state_reason: answer.issue.stateReason, ...status, remote_updated_at: answer.issue.remoteUpdatedAt });
    }
    return `issue ${row.id}: its work is all on the base branch, so it is closed on ${remote}`;
  } catch (error) {
    return `issue ${row.id} stays open: closing it on ${remote} failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}

function recordBlockedClose(store: Store, actor: TmbActor, issueId: string, body: string): void {
  try {
    if (store.listComments(issueId).some((comment) => comment.body === body)) return;
    store.appendComment(actor, { issueId, kind: "note", body });
  } catch {
    // The caller still receives the reason if the record cannot keep the note.
  }
}

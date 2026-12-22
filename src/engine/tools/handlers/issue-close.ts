// An issue closes itself once its work is on the base branch (trustmybot/tmb#438): it has at least
// one task, none is still open, in review, ready or failed, and each closed task's work is merged.
// "Merged" is read from the record, never from git: a task closed by a merge, or a task whose
// feature branch is merged. Abandoned (dropped) tasks are ignored, so an issue whose tasks are all
// abandoned stays open, and an issue with no task never closes itself. Every move that can finish
// an issue's work calls closeIssuesIfDone: a task closing by a merge, a feature branch moving to
// merged, and a task abandoned. An issue whose body lists a required outcome still unmet stays open
// even when its work is merged (IP-10, record/required-outcomes.ts).
import { type Actor, issueWorkDone, type MirroredRow, requiredOutcomes, type Store } from "../../record/index.ts";
import type { RemoteIssueWriter } from "./common.ts";

export { issueWorkDone };

/** tmb itself, as the part of it that writes: the actor of a move tmb makes after another one. */
export type TmbActor = Extract<Actor, { kind: "tmb" }>;

/** The tmb actor for an issue's own close after a move by `actor`: tmb's syncer when it made the move, otherwise tmb's lifecycle. */
export function lifecycleActor(actor: Actor): TmbActor {
  return actor.kind === "tmb" ? actor : { kind: "tmb", source: "lifecycle" };
}

/**
 * Closes each issue of `issueIds` whose work is done (issueWorkDone) and whose required outcomes
 * are none unmet, as `actor`; an issue with an unmet outcome stays open, local or mirrored, with a
 * line naming how many are unmet. A local issue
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
      const unmet = requiredOutcomes(issue.body)?.unmet.length ?? 0;
      if (unmet > 0) {
        const line = `issue ${issueId}: its work is merged but ${unmet} required ${unmet === 1 ? "outcome is" : "outcomes are"} unmet, so it stays open`;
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
      remote.push(closeOnRemote(store, actor, row, remoteIssues).then((line) => {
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
    const answer = await remoteIssues({ remote, url: String(row.remote_url ?? ""), remoteUpdatedAt: String(row.remote_updated_at) }, { state: "closed" });
    if (!answer.ok) return `issue ${row.id} stays open: its work is all on the base branch, but ${remote} did not close it: ${answer.why}`;
    // Read again after the wait: a poll may have brought the close in meanwhile.
    const now = store.mirror.rowOf("issue", row.id) ?? row;
    if (now.state !== answer.issue.state || (now.state_reason ?? null) !== answer.issue.stateReason) {
      store.mirror.updateMirrored(actor, "issue", row.id, { state: answer.issue.state, state_reason: answer.issue.stateReason, remote_updated_at: answer.issue.remoteUpdatedAt });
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

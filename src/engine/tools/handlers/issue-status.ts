// tmb moves an open issue's status as its tasks move (trustmybot/tmb#438's neighbour, the issue
// statuses): in_progress when a task starts or reopens, in_review when a pull request opens, a local
// merge is approved or reviewed work is found merged without a pull request, backlog when every task on it is abandoned. Moves go forward only, from
// the statuses each move names, and an issue whose status is off tmb's list is never overwritten.
// A move is made after the record's own change succeeded, in the style of closeIssuesIfDone: it never
// throws and never rejects, so it never fails or delays the call that made it.
import type { MirroredRow, Store } from "../../record/index.ts";
import { ABANDONED, recordableStatus, type RemoteIssueWriter } from "./common.ts";
import type { TmbActor } from "./issue-close.ts";
import { followOwnWrite } from "./mirrored-issue.ts";

/** The statuses tmb moves an issue to. */
export type IssueMove = "in_progress" | "in_review" | "backlog";

/** The statuses, null for none, an issue moves to each status from. */
const MOVES_FROM: Readonly<Record<IssueMove, readonly (string | null)[]>> = {
  in_progress: [null, "draft", "backlog", "todo"],
  in_review: [null, "draft", "backlog", "todo", "in_progress"],
  backlog: ["in_progress", "in_review"],
};

/** The move of each issue still running, so two quick moves of one issue end in the later one's status. */
const chains = new Map<string, Promise<void>>();

/**
 * Moves each open issue of `issueIds` to `to`, as `actor`, from the statuses that move names (MOVES_FROM);
 * `backlog` also needs the issue to have tasks, all abandoned. A local issue moves in the record at once.
 * A mirrored issue is written through `remoteIssues` with the allowed statuses as the guard, and the record
 * then takes what the remote holds; with no writer, or an issue gone from the remote, nothing is done.
 * The moves of one issue run in order, each judged when it runs; one that finishes at once is no link of the chain.
 * The promise resolves once these moves ran, for a caller that writes to the issues next.
 */
export function moveIssues(store: Store, actor: TmbActor, issueIds: Iterable<string>, to: IssueMove, remoteIssues?: RemoteIssueWriter): Promise<void> {
  const moving: Promise<void>[] = [];
  for (const issueId of new Set(issueIds)) {
    const earlier = chains.get(issueId);
    const run = earlier === undefined ? moveOne(store, actor, issueId, to, remoteIssues) : earlier.then(() => moveOne(store, actor, issueId, to, remoteIssues));
    if (run === undefined) continue;
    const settled: Promise<void> = run.finally(() => {
      if (chains.get(issueId) === settled) chains.delete(issueId);
    });
    chains.set(issueId, settled);
    moving.push(settled);
  }
  return Promise.all(moving).then(() => {});
}

/** Makes one move: the record's own at once, or the remote's as the promise returned, which never rejects. */
function moveOne(store: Store, actor: TmbActor, issueId: string, to: IssueMove, remoteIssues: RemoteIssueWriter | undefined): Promise<void> | undefined {
  try {
    const issue = store.getIssue(issueId);
    if (issue === null || issue.state !== "open") return undefined;
    if (to === "backlog") {
      const tasks = store.listTasks().filter((task) => task.issueId === issueId);
      if (tasks.length === 0 || tasks.some((task) => task.state !== ABANDONED)) return undefined;
    }
    const row = store.mirror.rowOf("issue", issueId);
    if (row === null || row.remote_id === null) {
      // A local issue is judged on its record; a mirrored one on the remote's status, through onlyFrom.
      if (!MOVES_FROM[to].includes(issue.status)) return undefined;
      store.updateIssue(actor, issueId, { status: to });
      return undefined;
    }
    if (row.remote_gone_at !== null || remoteIssues === undefined) return undefined;
    return moveOnRemote(store, actor, row, to, remoteIssues);
  } catch {
    // A move is a convenience of the record: a failed one leaves the issue as it was.
    return undefined;
  }
}

/** Writes the move to the mirrored issue's remote, then records what the remote holds. Never rejects. */
async function moveOnRemote(store: Store, actor: TmbActor, row: MirroredRow, to: IssueMove, remoteIssues: RemoteIssueWriter): Promise<void> {
  const began = new Date().toISOString();
  try {
    const answer = await remoteIssues({ remote: String(row.remote), url: String(row.remote_url ?? ""), remoteUpdatedAt: null }, { status: to, onlyFrom: MOVES_FROM[to] });
    if (!answer.ok) return;
    followOwnWrite(store, actor, row.id, answer, [], began);
    // Read again after the wait: a poll may have brought the same change in meanwhile.
    const now = store.mirror.rowOf("issue", row.id) ?? row;
    // An issue closed on the remote since the last poll, or closed in the record by one, is left to the syncer, so the planner is told.
    if (answer.issue.state === "closed" || now.state === "closed") return;
    const status = recordableStatus(answer.issue);
    // Never the state: an event carrying one reads as a state change (issue-close.ts, closeEvidence). The time lets a later close pass the remote's guard,
    // so it is taken only when the record missed nothing before the write; else the next poll reads the rest, and a close waits for it.
    const nothingUnread = answer.remoteUpdatedAtBeforeWrite === now.remote_updated_at;
    if (status.status !== undefined && now.status !== status.status) {
      store.mirror.updateMirrored(actor, "issue", row.id, { ...status, ...(nothingUnread ? { remote_updated_at: answer.issue.remoteUpdatedAt } : {}) });
    }
  } catch {
    // A failed remote write leaves the issue as it was.
  }
}

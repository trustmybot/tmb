// Why a task is rework (trustmybot/tmb#864): task_start's cause and cause_ref, checked against the record
// before anything is written, so a cause always rests on evidence of the task's own work.
import type { Store, TaskMove } from "../../record/index.ts";
import { HandlerError } from "../errors.ts";
import type { ReworkCause } from "./task-inputs.ts";

/** What each cause rests on, and where the planner finds its id. */
const RESTS_ON: Record<ReworkCause, string> = {
  failed_check: "a failed check's id, which failed_check_list gives",
  review_comment: "the id of a comment on a pull request, which the list of changes outside this chat names",
  human_feedback: "the id of the pull request, or of the comment or note on the task's issue that holds the user's words, which issue_get gives",
};

/** The work a task belongs to; `taskId` is null for a new task, `featureId` for an old task with a branch of its own. */
export type ReworkOwner = { taskId: string | null; featureId: string | null; issueId: string };

/** What a reference names: the one cause it goes with, and the pull requests or the issue it is on, or the base branch, whose failure any task may fix. */
type Evidence = { what: string; cause: ReworkCause; on: { pullRequests: readonly string[] } | { issue: string } | { baseBranch: string | null } };

function evidenceAt(store: Store, ref: string): Evidence | null {
  const check = store.getFailedCheck(ref);
  if (check !== null) {
    const pullRequests = check.pullRequestId === null ? store.failedChecks.pullRequestsTiedTo(check.id) : [check.pullRequestId];
    return { what: "a failed check", cause: "failed_check", on: check.ranOn === "base_branch" ? { baseBranch: check.branch } : { pullRequests } };
  }
  const comment = store.mirror.rowOf("comment", ref);
  if (typeof comment?.pull_request_id === "string") return { what: "a comment on a pull request", cause: "review_comment", on: { pullRequests: [comment.pull_request_id] } };
  if (typeof comment?.issue_id === "string") return { what: `a ${String(comment.kind)} on an issue`, cause: "human_feedback", on: { issue: comment.issue_id } };
  if (store.mirror.rowOf("pull_request", ref) !== null) return { what: "a pull request", cause: "human_feedback", on: { pullRequests: [ref] } };
  return null;
}

/** Whether a pull request is of this work: the reopened task's own, or its feature branch's. */
function isOwnPullRequest(store: Store, pullRequestId: string, owner: ReworkOwner): boolean {
  const pullRequest = store.mirror.rowOf("pull_request", pullRequestId)!;
  if (owner.taskId !== null && pullRequest.task_id === owner.taskId) return true;
  return owner.featureId !== null && pullRequest.feature_id === owner.featureId;
}

/** The move a given cause makes, or null when none is given; refuses half a cause, a reference of the wrong kind, and one of unrelated work. */
export function reworkMove(store: Store, given: { cause?: ReworkCause; cause_ref?: string }, owner: ReworkOwner): TaskMove | null {
  const { cause, cause_ref: ref } = given;
  if (cause === undefined && ref === undefined) return null;
  if (cause === undefined) throw new HandlerError("invalid_input", "cause_ref goes with cause: pass failed_check, review_comment or human_feedback with it, or leave both out");
  if (ref === undefined) throw new HandlerError("invalid_input", `cause ${cause} needs cause_ref: pass ${RESTS_ON[cause]}, or leave both out`);
  const evidence = evidenceAt(store, ref);
  if (evidence === null) throw new HandlerError("not_found", `no failed check, comment or pull request ${ref} in the record; cause ${cause} takes ${RESTS_ON[cause]}`);
  if (evidence.cause !== cause) {
    throw new HandlerError("invalid_input", `cause_ref ${ref} is ${evidence.what}, which goes with cause ${evidence.cause}; cause ${cause} takes ${RESTS_ON[cause]}`);
  }
  if ("issue" in evidence.on) {
    if (evidence.on.issue !== owner.issueId) throw new HandlerError("refused", `cause_ref ${ref} is ${evidence.what}, ${evidence.on.issue}, and the task is on issue ${owner.issueId}; pass a comment or note of the task's own issue, or leave cause and cause_ref out`);
  } else if ("pullRequests" in evidence.on && !evidence.on.pullRequests.some((id) => isOwnPullRequest(store, id, owner))) {
    const url = evidence.on.pullRequests.map((id) => String(store.mirror.rowOf("pull_request", id)!.url)).join(", ");
    const own = owner.featureId !== null ? `the feature branch ${store.getFeature(owner.featureId)?.name ?? owner.featureId}` : `task ${owner.taskId}`;
    const elsewhere = owner.featureId !== null && owner.taskId === null ? ", start the task on the feature branch that pull request is of," : "";
    throw new HandlerError("refused", `cause_ref ${ref} belongs to the pull request ${url}, which was not opened for ${own}; pass a reference on its own pull request${elsewhere} or leave cause and cause_ref out`);
  }
  return { cause, causeRef: ref };
}

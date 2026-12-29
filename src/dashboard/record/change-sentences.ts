// A change on GitHub in words for people: who did what, written to be followed by the title of the issue or the pull request it was done to.
import type { ChangeFacts, FailedCheck } from "../../engine/index.ts";

const FIELD_NAMES: Readonly<Record<string, string>> = {
  title: "title",
  body: "description",
  milestone: "milestone",
  milestone_id: "milestone",
  type: "type",
  priority: "priority",
  labels: "labels",
  assignees: "assignees",
  linked_branches: "linked branches",
  base_branch: "base branch",
};

export const inOneLine = (parts: readonly string[]): string => (parts.length < 2 ? parts.join() : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);

/** What was done to the issue or the pull request itself, such as "closed and changed the title of". */
function itemActs({ event: { type, recordKind }, changed }: ChangeFacts): string {
  const isReviewAsked = "requested_teams" in changed || "requested_reviewers" in changed;
  const mention = "mentioned" in changed || "mentioned_teams" in changed ? "mentioned the project's account in" : null;
  if (type === "created") return recordKind === "pull_request" ? (mention ?? (isReviewAsked ? "asked for a review of" : "opened")) : "opened";
  const fields = [...new Set(Object.keys(changed).flatMap((column) => FIELD_NAMES[column] ?? []))];
  const acts = [
    ...(changed.state === "closed" ? ["closed"] : changed.state === "open" ? ["reopened"] : []),
    ...("locked" in changed ? [changed.locked ? "locked" : "unlocked"] : []),
    ...("pinned" in changed ? [changed.pinned ? "pinned" : "unpinned"] : []),
    ...(fields.length > 0 ? [`changed the ${inOneLine(fields)} of`] : []),
    ...(isReviewAsked ? ["asked for a review of"] : []),
  ];
  return acts.length > 0 ? inOneLine(acts) : (mention ?? "changed");
}

/** What was done to a comment, a note or a decision on the issue or the pull request. */
function commentActs({ event: { type, data }, changed }: ChangeFacts): string {
  if (type === "created") return data.kind === "note" ? "added a note to" : data.kind === "decision" ? "recorded a decision on" : "commented on";
  const acts = [
    ...("body" in changed ? ["edited a comment"] : []),
    ...("pinned" in changed ? [changed.pinned ? "pinned a comment" : "unpinned a comment"] : []),
    ...("minimized" in changed ? [changed.minimized ? "hid a comment" : "showed a hidden comment again"] : []),
    ...("thread_resolved" in changed ? [changed.thread_resolved ? "resolved a review thread" : "reopened a review thread"] : []),
  ];
  return `${acts.length > 0 ? inOneLine(acts) : "changed a comment"} on`;
}

const REVIEW_ACTS: Readonly<Record<string, string>> = { approved: "approved", changes_requested: "requested changes on" };

/** Where a check ran on no pull request of its own: `branch` as people read it, and whether its merge queue's pull requests follow. */
type BranchCheck = Pick<FailedCheck, "ranOn"> & { branch: string; hasPullRequests: boolean };

/**
 * What a check did on a base branch, whose name follows, or in a merge queue, whose pull requests follow. `name` is null when a stranger's pull
 * request may have chosen it.
 */
export function branchCheckSentence(name: string | null, { ranOn, branch, hasPullRequests }: BranchCheck, isPass: boolean): string {
  const did = `${name === null ? "A check" : `The check ${name}`} ${isPass ? "passes again" : "failed"}`;
  return ranOn === "base_branch" ? `${did} on the base branch` : `${did} in the merge queue of ${branch}${hasPullRequests ? " on" : ""}`;
}

/** That a check which failed no longer runs on a base branch, whose name follows: it was on none of the later commits read, `atLeast` or more. */
export const goneCheckSentence = (name: string, atLeast: number): string =>
  `The check ${name} has not run on the commits read after its last failure, at least ${atLeast}, and no pass was seen, on the base branch`;

export function changeSentence(facts: ChangeFacts): string {
  const { event, changed, checks, isUser, by } = facts;
  if (event.recordKind === "failed_check") return `The check ${String(event.data.name)} failed on`;
  if (event.recordKind === "pull_request_review" && event.data.state === "dismissed") return `${by === null ? "A" : `${by}'s`} review was dismissed on`;
  if (typeof changed.remote_gone_at === "string") return event.recordKind === "comment" ? "GitHub no longer has a comment on" : "GitHub no longer has";
  const isChecksAlone = checks !== null && (event.type === "created" || Object.keys(changed).every((column) => column === "checks"));
  if (isChecksAlone) return `Checks ${checks} on`;
  const who = isUser ? "The user" : (by ?? "Someone");
  const acts = event.recordKind === "pull_request_review" ? (REVIEW_ACTS[String(event.data.state)] ?? "reviewed") : event.recordKind === "comment" ? commentActs(facts) : itemActs(facts);
  return checks === null ? `${who} ${acts}` : `Checks ${checks}, and ${isUser ? "the user" : (by ?? "someone")} ${acts}`;
}

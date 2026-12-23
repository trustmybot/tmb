// The open work in the record a new session is told: open issues, open tasks and tasks in review,
// so the session resumes from the record rather than from any earlier conversation, and the extensions
// whose wiring failed, so a broken install is never silent (trustmybot/tmb#468). Each open feature
// branch is traced to its goal and its review state, so a resumed planner reads them from the record (IP-3),
// and to the open feature branches it waits on, derived from issue links (IP-13).
import { DONE, type Feature, type FeatureDependency, IN_PROGRESS, type IssueSummary, OPEN, OPEN_FEATURE_STATES, type Store, UNCERTAIN_STAGE, clip, featureDependencies, othersAssignees } from "../record/index.ts";
import { readSettings } from "../workspace/index.ts";
import { inAreas, labelReader } from "./areas.ts";
import { oneLineText } from "./project-map.ts";
import { type FeatureTip, type FeatureTips, memoisedTipOf, needsAttention } from "./needs-attention.ts";

export const OPEN_WORK_HEADING = "## Open work in the record";
export const OPEN_WORK_MAX = 20;

/** `tips` reads each feature branch's tip once; with none, the newest done task's commit stands for each, as historical evidence only. A session that owns `areas` is given their open issues first. */
export function openWork(store: Store, max: number, tipOf: FeatureTips = memoisedTipOf(store), areas: readonly string[] = []): string {
  return `${OPEN_WORK_HEADING}\n\n${openIssues(store, max, areas)}${openTasks(store, max)}${openFeatures(store, max, tipOf)}${inReviewTasks(store, max)}${needsAttention(store, max, tipOf)}${brokenExtensions(store)}`;
}

function openIssues(store: Store, max: number, areas: readonly string[]): string {
  // The store lists issues by when each was opened on its remote (in the record, for a local one), so the newest come last.
  const open = store.listIssues({ state: "open" }).reverse();
  if (areas.length === 0) return open.length === 0 ? "No open issues." : issueList(store, max, open);
  const counted = labelReader(store, readSettings(store));
  const owned = open.filter((issue) => {
    const repoId = String(store.mirror.rowOf("issue", issue.id)!.repo_id);
    return inAreas(counted(repoId, issue.labels), counted(repoId, areas));
  });
  const others = open.length - owned.length;
  const parts = [
    `This session owns ${areas.map(oneLineText).join(", ")}. Start from its open issues below. File a problem outside it under its own area, and leave it to that area's session.`,
    owned.length === 0 ? "No open issues in its areas." : issueList(store, max, owned),
    ...(others === 0 ? [] : [`${others} other open issue${others === 1 ? "" : "s"}; issue_list shows them.`]),
  ];
  return parts.join("\n\n");
}

function issueList(store: Store, max: number, open: readonly IssueSummary[]): string {
  const { account } = readSettings(store);
  const lines = open.slice(0, max).map((issue) => {
    const decision = store.newestDecision(issue.id);
    const others = othersAssignees(issue.assignees, account);
    return `- ${issue.id} ${issue.title}${others ? ` (assigned to ${others.join(", ")})` : ""}${decision ? ` (decision: ${clip(decision.body)})` : ""}`;
  });
  if (open.length > max) lines.push(`- …and ${open.length - max} older open issues; issue_list shows them all.`);
  return `Newest first:\n\n${lines.join("\n")}`;
}

/** The open tasks, oldest first, so a session resumes a task a worker left open; empty when none is. */
function openTasks(store: Store, max: number): string {
  const open = store.listTasks("in_progress");
  if (open.length === 0) return "";
  const lines = open.slice(0, max).map((task) => {
    const feature = task.featureId === null ? null : store.getFeature(task.featureId)?.name;
    const session = store.sessionOfTask(task.id);
    return `- ${task.id} ${task.title} (issue ${task.issueId}${feature ? `, feature branch ${feature}` : ""}, worktree ${task.worktree ?? "none"})${session === null ? "" : ` (session ${session.hostSessionId})`}`;
  });
  if (open.length > max) lines.push(`- …and ${open.length - max} newer open tasks; task_list shows them all.`);
  return `\n\nOpen tasks, oldest first:\n\n${lines.join("\n")}`;
}

const COUNTED_TASK_STATES: readonly [state: string, label: string][] = [[DONE, "done"], [IN_PROGRESS, "in progress"], ["failed", "failed"], ["in_review", "in review"]];

/** The feature branches not yet merged, closed or abandoned, oldest first, each traced to its goal and review state; empty when none is. */
function openFeatures(store: Store, max: number, tipOf: FeatureTips): string {
  const open = OPEN_FEATURE_STATES.flatMap((state) => store.listFeatures(state)).sort((a, b) => (a.id < b.id ? -1 : 1));
  if (open.length === 0) return "";
  const lines = open.slice(0, max).map((feature) => featureLine(store, feature, tipOf));
  if (open.length > max) lines.push(`- …and ${open.length - max} newer open feature branches; feature_list shows them all.`);
  return `\n\nOpen feature branches, oldest first:\n\n${lines.join("\n")}`;
}

function featureLine(store: Store, feature: Feature, tipOf: FeatureTips): string {
  const tasks = store.listFeatureTasks(feature.id);
  const issues = [...new Set(tasks.map((task) => task.issueId))].flatMap((id) => store.getIssue(id) ?? []);
  const served = issues.length === 0 ? "no issue yet" : issues.map((issue) => `issue ${issue.id} ${issue.title} (goal: ${goalAbove(store, issue.id)})`).join(", ");
  const counts = COUNTED_TASK_STATES.map(([state, label]) => `${tasks.filter((task) => task.state === state).length} ${label}`).join(", ");
  const tip = tipOf(feature);
  const blocked = issues.filter((issue) => issue.state === OPEN && issue.blocked).map((issue) => `${issue.id} ${issue.title}`);
  const waits = featureDependencies(store, feature).map(waitLine);
  const parts = [`issues: ${served}`, `tasks: ${counts}`, tipReview(store, feature, tip), `blocked: ${blocked.length === 0 ? "none" : blocked.join(", ")}`, ...(waits.length === 0 ? [] : [waits.join(", ")]), "feature_brief shows its next step"];
  return `- ${feature.name} (repo ${feature.repo ?? "project folder"}): ${parts.join("; ")}`;
}

/** A dependency as the planner reads it; an uncertain stage says so, and never reads as leave to merge. */
function waitLine(dependency: FeatureDependency): string {
  const stage = dependency.stage === UNCERTAIN_STAGE ? ", uncertain stage" : ` for ${dependency.stage}`;
  return `waits on ${dependency.feature}${stage} (issue ${dependency.issueId} blocked by ${dependency.blockedById})`;
}

/** The nearest parent's title and newest decision, the goal issue_get's intent names first; "none" when it has no parent. */
function goalAbove(store: Store, issueId: string): string {
  const parent = store.parentsOf(issueId, 1)[0];
  if (parent === undefined) return "none";
  const decision = store.newestDecision(parent.id);
  return `${parent.id} ${parent.title}${decision ? `, decision: ${clip(decision.body)}` : ""}`;
}

/**
 * Whether a Human waiver or a passing review holds the tip, as the review gate reads them. A tip that could not be read
 * gives the last recorded task commit's state as historical, never as current coverage; a current tip that does not
 * hold its base's head says so, as the integration order does.
 */
function tipReview(store: Store, feature: Feature, tip: FeatureTip): string {
  if (tip.commit === null) return "no commit to review yet";
  const state = reviewState(store, feature, tip.commit);
  if (tip.historical) return `tip unread; its last recorded task commit ${tip.commit.slice(0, 12)} ${state} (historical, not current coverage)`;
  const base = tip.baseHeld === false ? ", base moved since the review: merge it into the branch" : tip.baseHeld === null ? ", its base could not be read" : "";
  return `tip ${tip.commit.slice(0, 12)} ${state}${base}`;
}

function reviewState(store: Store, feature: Feature, commit: string): string {
  if (store.listWaivers().some((waiver) => waiver.featureId === feature.id && waiver.commitSha === commit)) return "waived by the Human";
  const newest = store.listFeatureReviews(feature.id).filter((review) => review.commitSha === commit).at(-1);
  if (newest === undefined) return "not yet reviewed";
  return newest.verdict === "pass" ? "passed review" : "failed review";
}

/** Truest tasks waiting on their review or their pull request, oldest first; empty when none is. */
function inReviewTasks(store: Store, max: number): string {
  const waiting = store.listTasks("in_review");
  if (waiting.length === 0) return "";
  const lines = waiting.slice(0, max).map((task) => `- ${task.id} ${task.title} (issue ${task.issueId}, at ${task.commitSha?.slice(0, 12) ?? "no commit"})`);
  if (waiting.length > max) lines.push(`- …and ${waiting.length - max} newer tasks in review; task_list shows them all.`);
  return `\n\nTasks in review, oldest first (task_brief shows whether a review covers each; for a covered task, you push its branch and open its pull request into the base branch):\n\n${lines.join("\n")}`;
}

/** One line per broken extension, with its kind, name and source; empty when none is broken. */
function brokenExtensions(store: Store): string {
  const broken = store.listExtensions({ state: "broken" });
  if (broken.length === 0) return "";
  const lines = broken.map((extension) => `- ${extension.kind} ${extension.name} (source ${extension.source ?? "written in the project"})`);
  return `\n\nBroken extensions (each landed, but its wiring failed):\n\n${lines.join("\n")}`;
}

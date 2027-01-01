// The open work in the record a new session is told: open issues and open tasks,
// so the session resumes from the record rather than from any earlier conversation, and the extensions
// whose wiring failed, so a broken install is never silent (trustmybot/tmb#468). Each open feature
// branch is traced to its goal and its review state, so a resumed planner reads them from the record (IP-3),
// and to the open feature branches it waits on, derived from issue links (IP-13).
import { baseReason, type Comment, DONE, type Feature, type FeatureDependency, IN_PROGRESS, type IssueSummary, OPEN, OPEN_FEATURE_STATES, type Store, UNCERTAIN_STAGE, clip, featureDependencies, othersAssignees } from "../record/index.ts";
import { shownSource } from "../team/index.ts";
import { type LoginsByRepo, loginsByRepo, readSettings } from "../workspace/index.ts";
import { inAreas, labelReader } from "./areas.ts";
import { oneLineText } from "./project-map.ts";
import { titleOf } from "./post-author.ts";
import { firstLines } from "./first-lines.ts";
import { type FeatureTip, type FeatureTips, memoisedTipOf, needsAttentionAt } from "./needs-attention.ts";

export const OPEN_WORK_HEADING = "## Open work in the record";
export const OPEN_WORK_MAX = 20;

/** `tips` reads each feature branch's tip once; with none, the newest done task's commit stands for each, as historical evidence only. A session that owns `areas` is given their open issues first. */
export function openWork(store: Store, max: number, tipOf?: FeatureTips, areas?: readonly string[]): string {
  const { attention, lists } = openWorkAt(store, tipOf, areas);
  return [attention(max).trim(), lists(max)].filter(Boolean).join("\n\n");
}

/** openWork at any list size, with the record read once for all of them. */
export function openWorkAt(store: Store, tipOf: FeatureTips = memoisedTipOf(store), areas: readonly string[] = []) {
  const parts = [openIssues(store, areas), openTasks(store), openFeatures(store, tipOf)];
  const broken = brokenExtensions(store);
  return {
    attention: needsAttentionAt(store, tipOf),
    lists: (max: number) => `${OPEN_WORK_HEADING}\n\n${parts.map((part) => part(max)).join("")}${broken}`,
  };
}

function openIssues(store: Store, areas: readonly string[]): (max: number) => string {
  // The store lists issues by when each was opened on its remote (in the record, for a local one), so the newest come last.
  const open = store.listIssues({ state: "open" }).reverse();
  if (areas.length === 0) return open.length === 0 ? () => "No open issues." : issueList(store, open);
  const counted = labelReader(store, readSettings(store));
  const owned = open.filter((issue) => {
    const repoId = String(store.mirror.rowOf("issue", issue.id)!.repo_id);
    return inAreas(counted(repoId, issue.labels), counted(repoId, areas));
  });
  const others = open.length - owned.length;
  const ownedList = owned.length === 0 ? () => "No open issues in its areas." : issueList(store, owned);
  return (max) => [
    `This session owns ${areas.map(oneLineText).join(", ")}. Start from its open issues below. File a problem outside it under its own area, and leave it to that area's session.`,
    ownedList(max),
    ...(others === 0 ? [] : [`${others} other open issue${others === 1 ? "" : "s"}; issue_list shows them.`]),
  ].join("\n\n");
}

/** A decision cut short, with whose it is when the record says. */
const decisionText = ({ author, body }: Comment): string => `decision${author === undefined ? "" : ` by ${author}`}: ${clip(body)}`;

function issueList(store: Store, open: readonly IssueSummary[]): (max: number) => string {
  const logins = loginsByRepo(store);
  const first = firstLines(open, (issue) => {
    const decision = store.newestDecision(issue.id);
    const others = othersAssignees(issue.assignees, logins(store.mirror.rowOf("issue", issue.id)?.repo_id));
    return `- ${issue.id} ${titleOf(store, issue, logins)}${others ? ` (assigned to ${others.join(", ")})` : ""}${decision ? ` (${decisionText(decision)})` : ""}`;
  });
  return (max) => {
    const lines = first(max);
    if (open.length > max) lines.push(`- …and ${open.length - max} older open issues; issue_list shows them all.`);
    return `Newest first:\n\n${lines.join("\n")}`;
  };
}

/** The open tasks, oldest first, so a session resumes a task a worker left open; empty when none is. */
function openTasks(store: Store): (max: number) => string {
  const open = store.listTasks("in_progress");
  if (open.length === 0) return () => "";
  const first = firstLines(open, (task) => {
    const feature = task.featureId === null ? null : store.getFeature(task.featureId)?.name;
    const startedIn = store.sessionOfTask(task.id);
    const session = startedIn === null ? null : store.sessions.getFacts(store.sessions.newestOf(startedIn.id));
    return `- ${task.id} ${task.title} (issue ${task.issueId}${feature ? `, feature branch ${feature}` : ""}, worktree ${task.worktree ?? "none"})${session === null ? "" : ` (session ${session.hostSessionId})`}`;
  });
  return (max) => {
    const lines = first(max);
    if (open.length > max) lines.push(`- …and ${open.length - max} newer open tasks; task_list shows them all.`);
    return `\n\nOpen tasks, oldest first:\n\n${lines.join("\n")}`;
  };
}

const COUNTED_TASK_STATES: readonly [state: string, label: string][] = [[DONE, "done"], [IN_PROGRESS, "in progress"], ["failed", "failed"], ["in_review", "in review"]];

/** The feature branches not yet merged, closed or abandoned, oldest first, each traced to its goal and review state; empty when none is. */
function openFeatures(store: Store, tipOf: FeatureTips): (max: number) => string {
  const open = OPEN_FEATURE_STATES.flatMap((state) => store.listFeatures(state)).sort((a, b) => (a.id < b.id ? -1 : 1));
  if (open.length === 0) return () => "";
  const first = firstLines(open, (feature) => featureLine(store, feature, tipOf));
  return (max) => {
    const lines = first(max);
    if (open.length > max) lines.push(`- …and ${open.length - max} newer open feature branches; feature_list shows them all.`);
    return `\n\nOpen feature branches, oldest first:\n\n${lines.join("\n")}`;
  };
}

function featureLine(store: Store, feature: Feature, tipOf: FeatureTips): string {
  const tasks = store.listFeatureTasks(feature.id);
  const issues = [...new Set(tasks.map((task) => task.issueId))].flatMap((id) => store.getIssue(id) ?? []);
  const logins = loginsByRepo(store);
  const served = issues.length === 0 ? "no issue yet" : issues.map((issue) => `issue ${issue.id} ${titleOf(store, issue, logins)} (goal: ${goalAbove(store, issue.id, logins)})`).join(", ");
  const counts = COUNTED_TASK_STATES.map(([state, label]) => `${tasks.filter((task) => task.state === state).length} ${label}`).join(", ");
  const tip = tipOf(feature);
  const blocked = issues.filter((issue) => issue.state === OPEN && issue.blocked).map((issue) => `${issue.id} ${titleOf(store, issue, logins)}`);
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
function goalAbove(store: Store, issueId: string, logins: LoginsByRepo): string {
  const parent = store.parentsOf(issueId, 1)[0];
  if (parent === undefined) return "none";
  const decision = store.newestDecision(parent.id);
  return `${parent.id} ${titleOf(store, parent, logins)}${decision ? `, ${decisionText(decision)}` : ""}`;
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
  const base = baseReason(store, feature, tip.commit, tip.baseHeld);
  return `tip ${tip.commit.slice(0, 12)} ${state}${base === null ? "" : `, ${base}`}`;
}

function reviewState(store: Store, feature: Feature, commit: string): string {
  if (store.listWaivers().some((waiver) => waiver.featureId === feature.id && waiver.commitSha === commit)) return "waived by the user";
  const newest = store.listFeatureReviews(feature.id).filter((review) => review.commitSha === commit).at(-1);
  if (newest === undefined) return "not yet reviewed";
  return newest.verdict === "pass" ? "passed review" : "failed review";
}

/** One line per broken extension, with its kind, name and source; empty when none is broken. */
function brokenExtensions(store: Store): string {
  const broken = store.listExtensions({ state: "broken" });
  if (broken.length === 0) return "";
  const lines = broken.map((extension) => `- ${extension.kind} ${extension.name} (source ${shownSource(extension) ?? "written in the project"})`);
  return `\n\nBroken extensions (each landed, but its wiring failed):\n\n${lines.join("\n")}`;
}

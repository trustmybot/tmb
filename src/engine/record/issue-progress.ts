// An issue's progress, read from the record (IP-4, IP-14): its delivery, the tasks and whether their
// work is merged, kept apart from its product outcomes, the items of its Required outcomes section.
// A finished task count is never acceptance: with no section, acceptance is the Human's. Reads only.
import { issueWorkDone } from "./issue-work.ts";
import { tickedBy, unconfirmedTicks } from "./open-edits.ts";
import { outcomeState, requiredOutcomes } from "./required-outcomes.ts";
import type { Store } from "./store.ts";
import { ABANDONED, APPROVED, DONE, IN_PROGRESS } from "./values.ts";

export type OutcomeStatus = "met" | "unmet" | "removed" | "blocked";
/** One required outcome; its evidence is the item's own text after the checkbox, which carries it. */
export type IssueOutcome = { status: OutcomeStatus; evidence: string };
export type IssueDelivery = {
  tasks: { done: number; inProgress: number; inReview: number; approved: number; failed: number; abandoned: number };
  /** Whether the issue's work is all on the base branch: issueWorkDone, or what a trace reads (mergedTaskIds). */
  merged: boolean;
};
export type IssueProgress = {
  delivery: IssueDelivery;
  /** Null when the issue's body has no Required outcomes section. */
  outcomes: IssueOutcome[] | null;
  /** OUTCOMES_RECORDED when there are outcomes: their states are marks in the body, not verified acceptance. */
  outcomesRecorded: string | null;
  /** What in the body makes its outcomes ambiguous, such as two sections; null when nothing does. */
  ambiguity: string | null;
  /** One sentence on whether the outcomes accept the work; never read from the task count. */
  acceptance: string;
  nextAction: string;
};

export const NO_EVIDENCE = "no evidence given";
export const NO_OUTCOMES = "no required outcomes listed; acceptance is the user's";
export const OUTCOMES_RECORDED = "outcome states are the checkboxes recorded in the issue body, not verified product acceptance";
const SETTLE = "tick it with that evidence once the task items that serve it are ticked, or get the user's recorded removal";

const STRIKE = /^~~(.*)~~$/;

function outcome(status: OutcomeStatus, text: string): IssueOutcome {
  const evidence = text.replace(STRIKE, "$1").trim();
  return { status, evidence: evidence === "" ? NO_EVIDENCE : evidence };
}

function plural(count: number, one: string, many: string = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function deliveryOf(store: Store, issueId: string, merged: boolean): IssueDelivery {
  const tasks = { done: 0, inProgress: 0, inReview: 0, approved: 0, failed: 0, abandoned: 0 };
  for (const task of store.listTasks()) {
    if (task.issueId !== issueId) continue;
    if (task.state === DONE) tasks.done++;
    else if (task.state === IN_PROGRESS) tasks.inProgress++;
    else if (task.state === "in_review") tasks.inReview++;
    else if (task.state === APPROVED) tasks.approved++;
    else if (task.state === "failed") tasks.failed++;
    else if (task.state === ABANDONED) tasks.abandoned++;
  }
  return { tasks, merged };
}

function acceptanceOf(outcomes: IssueOutcome[] | null, merged: boolean): string {
  if (outcomes === null || outcomes.length === 0) return NO_OUTCOMES;
  const open = outcomes.filter((each) => each.status === "unmet" || each.status === "blocked").length;
  const blocked = outcomes.filter((each) => each.status === "blocked").length;
  if (open === 0) return outcomes.some((each) => each.status === "met") ? "every required outcome is marked met in the issue body" : "every required outcome is marked removed in the issue body";
  const unmet = `${plural(open, "required outcome")} ${open === 1 ? "is" : "are"} unmet${blocked > 0 ? ` (${blocked} blocked)` : ""}`;
  return merged ? `the work is merged, but ${unmet}, so the issue is not accepted` : `${unmet}, so the issue is not accepted`;
}

function nextActionOf(state: string, delivery: IssueDelivery, outcomes: IssueOutcome[] | null, noneListed: boolean, tickedBy: string | null): string {
  if (state !== "open") return "nothing: the issue is closed";
  const { tasks, merged } = delivery;
  if (tasks.inProgress > 0) return `finish ${plural(tasks.inProgress, "task")} in progress`;
  if (tasks.failed > 0) return `rework or abandon ${plural(tasks.failed, "failed task")}`;
  if (tasks.inReview > 0) return `review ${plural(tasks.inReview, "task")} in review`;
  if (tasks.approved > 0) return `merge ${plural(tasks.approved, "approved task")}`;
  if (tasks.done === 0) return "plan and start a task for it";
  if (!merged) return "merge the finished work into the base branch";
  if (outcomes === null || noneListed) return "list its required outcomes and tick each, with its evidence, once the task items that serve it are ticked, or close the issue by hand";
  const blocked = outcomes.filter((each) => each.status === "blocked").length;
  const unmet = outcomes.filter((each) => each.status === "unmet").length;
  if (unmet > 0) return `check the evidence for ${unmet === 1 ? "the" : "each of the"} ${plural(unmet, "unmet outcome")}, then ${SETTLE}; tmb closes the issue once every outcome is ticked or struck out`;
  if (blocked > 0) return `wait for the blocking issues to close, then check the evidence for ${blocked === 1 ? "the" : "each of the"} ${plural(blocked, "blocked outcome")}, and ${SETTLE}`;
  if (tickedBy !== null) return `check the evidence for each outcome ${tickedBy} ticked on GitHub, then confirm it with issue_confirm_ticks, or untick it on GitHub`;
  return "nothing: ready to close";
}

/** The issue's delivery and its outcomes, apart, with one next action; null when the record holds no such issue. Writes nothing. */
export function issueProgress(store: Store, issueId: string, merged: boolean = issueWorkDone(store, issueId)): IssueProgress | null {
  const issue = store.getIssue(issueId);
  if (issue === null) return null;
  const delivery = deliveryOf(store, issueId, merged);
  const listed = requiredOutcomes(issue.body);
  const ticks = unconfirmedTicks(store, issueId);
  const outcomes =
    listed === null
      ? null
      : [
          ...listed.met.map((text) => outcome("met", text)),
          ...listed.unmet.map((text) => outcome(issue.blocked ? "blocked" : "unmet", text)),
          ...listed.removed.map((text) => outcome("removed", text)),
        ];
  const ambiguity = listed !== null && listed.sections > 1 ? `the body has ${listed.sections} "## Required outcomes" sections; merge them into one canonical section` : null;
  return {
    delivery,
    outcomes,
    outcomesRecorded: outcomes === null ? null : OUTCOMES_RECORDED,
    ambiguity,
    acceptance: acceptanceOf(outcomes, delivery.merged),
    nextAction: nextActionOf(issue.state, delivery, outcomes, outcomeState(issue.body).state === "none_listed", ticks.length === 0 ? null : tickedBy(ticks)),
  };
}

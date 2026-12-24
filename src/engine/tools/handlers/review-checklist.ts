// A review's checklist: feature_brief hands it to the reviewer, and feature_review takes it back
// with one mark per item. tmb writes it from the record, so the brief and the verdict at one tip
// hold the same list.
import type { Feature, Store } from "../../record/index.ts";
import { HandlerError } from "../errors.ts";
import { lastReviewBefore, reviewPicksOf } from "./review-brief.ts";
import { type Finding, type ReviewItemMark, type Verdict } from "./review-inputs.ts";
import { type CriterionMark, inItemOrder, markProblems } from "./task-checklist.ts";

/** The items of a review of `feature` at `tip`, in order; `dir` is its repo's folder. */
export function reviewItemsOf(store: Store, dir: string, feature: Feature, tip: string): string[] {
  const laterRound = lastReviewBefore(dir, store.listFeatureReviews(feature.id), tip) !== undefined;
  const deep = reviewPicksOf(store, feature).value === "deep";
  return [
    "Every task's spec and every file of the range read",
    ...(laterRound ? ["Each blocking finding of the last fail checked as fixed"] : []),
    "The callers and tests of each changed symbol found through the code graph and read",
    ...(deep ? ["How the branch's tasks meet looked at: a shape, a rule or a state one changed and another relies on"] : []),
    "Each risk looked for where the diff reaches it: security, performance, tests, special-casing, changed expectations, edge cases, files outside the spec",
    "The doc findings judged, and each changed doc, prompt or skill page checked for a contradiction, a gap or drift",
    "Each open question probed, or reported as open",
    "Each wrong graph answer recorded",
    "Each finding given a file, a line, a scenario and a class",
  ];
}

/** The items as feature_brief shows them, each led by the number its mark names. */
export function numbered(items: readonly string[]): string[] {
  return items.map((item, index) => `${index + 1}. ${item}`);
}

/**
 * Holds a verdict to its checklist: refuses a list that does not mark each item once, or gives no
 * reason for one not done, and a pass with an item not done. Returns what a fail left undone, each
 * as a finding that does not block. Writes nothing.
 */
export function undoneFindings(name: string, verdict: Verdict, items: readonly string[], given: readonly ReviewItemMark[]): Finding[] {
  const marks: CriterionMark[] = given.map((mark) => ({ ...mark, note: mark.note ?? "" }));
  const problems = markProblems(items, marks, `the review's checklist, which ends at ${items.length}`);
  const noReason = marks.filter((mark) => !mark.done && mark.note === "" && mark.item <= items.length);
  if (noReason.length > 0) problems.push("not done, with no note saying why:", ...noReason.map((mark) => `  ${mark.item}. ${items[mark.item - 1]}`));
  if (problems.length > 0) {
    throw new HandlerError(
      "refused",
      `a verdict on ${name} is recorded only when each item of its checklist is marked once, so no test ran and nothing was recorded:\n${problems.join("\n")}\nPass checklist with one entry per item of feature_brief's checklist: item (its number, from 1), done (true, also for an item that does not apply, or false) and note (one line, required when not done: why), then record the verdict again.`,
    );
  }
  const undone = inItemOrder(marks).filter((mark) => !mark.done);
  if (verdict === "pass" && undone.length > 0) {
    throw new HandlerError(
      "refused",
      `a pass on ${name} needs every item of its checklist done, so no test ran and nothing was recorded:\n${undone.map((mark) => `  ${mark.item}. ${items[mark.item - 1]}\n     not done: ${mark.note}`).join("\n")}\nFinish each and record the verdict again, or report what is left to the planner with no verdict.`,
    );
  }
  return undone.map((mark) => ({ text: `Checklist item ${mark.item} not done (${items[mark.item - 1]}): ${mark.note}`, blocking: false }));
}

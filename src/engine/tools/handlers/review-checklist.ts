// A review's checklist: feature_brief hands it to the reviewer, and feature_review takes it back
// with one mark per item. tmb writes it from the record, so the brief and the verdict at one tip
// hold the same list.
import type { Feature, Review, Store } from "../../record/index.ts";
import { HandlerError } from "../errors.ts";
import { lastReviewBefore, mergeBaseOf } from "./review-brief.ts";
import { type Finding, findingsOf, type ReportedFinding, type ReviewItemMark, type Verdict } from "./review-inputs.ts";
import { type CriterionMark, inItemOrder, markProblems } from "./task-checklist.ts";

/**
 * One item of a review's checklist; `carried` is the text of the finding it carries from the last verdict, absent for an
 * item of this round's own, and `reported` the finding of a panel it settles or, with `answers`, the id of the report that
 * holds it, answers. `unstarted` is the host of a panel whose answer never started, which the item asks the reason for.
 */
export type ReviewItem = { text: string; carried?: string; reported?: ReportedFinding; answers?: string; unstarted?: string };

/** How a panel's answer says what became of a finding. */
const ANSWER_OPENS = /^(?:holds|does not hold|not shown)\b/iu;

/** The items of a review with no earlier round behind it. */
export function firstReviewItems(): ReviewItem[] {
  return itemsAfter(undefined);
}

/**
 * The items of an ordinary review of `feature` at `tip`, in order; `dir` is its repo's folder. They follow from
 * the recorded reviews alone, never from the tasks, which can change while the tip stands still.
 */
export function reviewItemsOf(store: Store, dir: string, feature: Feature, tip: string): ReviewItem[] {
  return itemsAfter(lastReviewBefore(dir, store.listFeatureReviews(feature.id), tip));
}

/** The items of a review whose last earlier round is `last`; with none, a first review's. */
function itemsAfter(last: Review | undefined): ReviewItem[] {
  const own = (...texts: string[]): ReviewItem[] => texts.map((text) => ({ text }));
  const leftUndone = last === undefined ? [] : findingsOf(last).filter((finding) => finding.undone === true && finding.reported === undefined);
  return [
    ...own("Every task's spec and every file of the range read"),
    ...(last === undefined ? [] : own("Each blocking finding of the last fail checked as fixed")),
    // This round's range starts at the last verdict, so only these items reach what that round did not judge.
    ...leftUndone.map(({ text }) => ({ text: `Left undone by the last fail, to finish over the range it names: ${text}`, carried: text })),
    ...own(
      "The callers and tests of each changed symbol found through the code graph and read",
      "In a deep review: how the branch's tasks meet looked at, as a shape, a rule or a state one changed and another relies on",
      "Each risk looked for where the diff reaches it: security, performance, tests, special-casing, changed expectations, edge cases, files outside the spec",
      "The doc findings judged, and each changed doc, prompt or skill page checked for a contradiction, a gap or drift",
      "Each open question probed, or reported as open",
      "Each wrong graph answer recorded",
      "Each finding given a file, a line, a scenario and a class",
    ),
  ];
}

/** The commits a review of `feature` at `tip` judges, short, as from..to: the same range feature_brief's reviewRange names. */
export function judgedRangeOf(store: Store, dir: string, feature: Feature, tip: string): string {
  const last = lastReviewBefore(dir, store.listFeatureReviews(feature.id), tip);
  return last === undefined ? wholeRangeOf(store, dir, feature, tip) : `${last.commitSha.slice(0, 12)}..${tip.slice(0, 12)}`;
}

/** The commits of the whole branch at `tip`, short, as a first or a panel review judges them. */
export function wholeRangeOf(store: Store, dir: string, feature: Feature, tip: string): string {
  return `${mergeBaseOf(store, dir, feature, tip).slice(0, 12)}..${tip.slice(0, 12)}`;
}

/** Why each host whose answer never started cannot give one, by host, from the marks of a checklist checklistFindings took. */
export function reasonsOf(checklist: readonly ReviewItem[], given: readonly ReviewItemMark[]): Map<string, string> {
  return new Map(given.flatMap(({ item, note }): [string, string][] => {
    const host = checklist[item - 1]?.unstarted;
    return host === undefined || note === undefined ? [] : [[host, note.trim()]];
  }));
}

/** The items as feature_brief shows them, each led by the number its mark names. */
export function numbered(items: readonly ReviewItem[]): string[] {
  return items.map((item, index) => `${index + 1}. ${item.text}`);
}

/**
 * Holds a verdict to its checklist: refuses a list that does not mark each item once, or gives no
 * reason for one not done or no word of what settled a panel's finding, a pass with an item not done, and any
 * verdict that does not say why a host of a panel never started its answer.
 * Returns what the marks leave on the verdict, each as a finding that does not block: what became of every
 * finding a panel reported, and what a fail left undone, with why and `range`, the commits this round judged;
 * an item carried from an earlier round keeps its finding's text and range, and adds why again. Writes nothing.
 * The list of a `ruling` can have grown since the planner read it, so its refusal says to read it again.
 */
export function checklistFindings(name: string, verdict: Verdict, checklist: readonly ReviewItem[], given: readonly ReviewItemMark[], range: string, ruling = false): Finding[] {
  const items = checklist.map((item) => item.text);
  const marks: CriterionMark[] = given.map((mark) => ({ ...mark, note: mark.note ?? "" }));
  const problems = markProblems(items, marks, `the review's checklist, which ends at ${items.length}`);
  const unexplained = marks.filter((mark) => (!mark.done || mark.note === "") && checklist[mark.item - 1]?.unstarted !== undefined);
  if (unexplained.length > 0) problems.push("not marked done with a note saying why the host cannot answer:", ...unexplained.map((mark) => `  ${mark.item}. ${items[mark.item - 1]}`));
  const noReason = marks.filter((mark) => !mark.done && mark.note === "" && mark.item <= items.length && !unexplained.includes(mark));
  if (noReason.length > 0) problems.push("not done, with no note saying why:", ...noReason.map((mark) => `  ${mark.item}. ${items[mark.item - 1]}`));
  const noProof = marks.filter((mark) => mark.done && mark.note === "" && checklist[mark.item - 1]?.reported !== undefined);
  if (noProof.length > 0) problems.push("done, with no note saying what you ran to show that the finding holds or does not:", ...noProof.map((mark) => `  ${mark.item}. ${items[mark.item - 1]}`));
  const unclear = marks.filter((mark) => mark.done && mark.note !== "" && checklist[mark.item - 1]?.answers !== undefined && !ANSWER_OPENS.test(mark.note.trim()));
  if (unclear.length > 0) problems.push('done, with a note that does not open with "holds", "does not hold" or "not shown":', ...unclear.map((mark) => `  ${mark.item}. ${items[mark.item - 1]}`));
  if (problems.length > 0) {
    throw new HandlerError(
      "refused",
      `a verdict on ${name} is recorded only when each item of its checklist is marked once, so no test ran and nothing was recorded:\n${problems.join("\n")}\n${ruling ? "The list grows when a host hands in late, so read feature_brief again first. " : ""}Pass checklist with one entry per item of feature_brief's checklist: item (its number, from 1), done (true, also for an item that does not apply, or false) and note (one line, required when not done: why; for a finding a panel reported: what you ran; and for an answer never started: why), then record the verdict again.`,
    );
  }
  const ordered = inItemOrder(marks);
  const undone = ordered.filter((mark) => !mark.done);
  if (verdict === "pass" && undone.length > 0) {
    throw new HandlerError(
      "refused",
      `a pass on ${name} needs every item of its checklist done, so no test ran and nothing was recorded:\n${undone.map((mark) => `  ${mark.item}. ${items[mark.item - 1]}\n     not done: ${mark.note}`).join("\n")}\nFinish each and record the verdict again, or report what is left to the planner with no verdict.`,
    );
  }
  return ordered.flatMap((mark): Finding[] => {
    const { text, carried, reported, answers } = checklist[mark.item - 1]!;
    if (reported !== undefined) {
      const found = `Found by ${reported.by}: ${reported.text}`;
      if (answers !== undefined) {
        const note = mark.done ? mark.note.trim() : `not answered: ${mark.note.trim()}`;
        return [{ text: `${found}. Answer: ${note}`, blocking: false, ...(mark.done ? {} : { undone: true as const }), reported, answers: { review: answers, note } }];
      }
      return [mark.done ? { text: `${found}. What this review ran: ${mark.note}`, blocking: false } : { text: `${found}. Shown neither to hold nor not to hold: ${mark.note}`, blocking: false, undone: true, reported }];
    }
    if (mark.done) return [];
    return [{ text: carried === undefined ? `Checklist item not done: ${text}. Why: ${mark.note}. Range: ${range}` : `${carried}. Again in ${range}: ${mark.note}`, blocking: false, undone: true }];
  });
}

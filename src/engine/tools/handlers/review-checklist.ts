// A review's checklist: feature_brief hands it to the reviewer, and feature_review takes it back
// with one mark per item. tmb writes it from the record, so the brief and the verdict at one tip
// hold the same list.
import type { Feature, Review, Store } from "../../record/index.ts";
import { TOOL_ANSWER_CAP } from "../answer-cap.ts";
import { HandlerError } from "../errors.ts";
import { BranchReading } from "./feature-branches.ts";
import { docsOnlyAt, lastReviewBefore, mergeBaseOf } from "./review-brief.ts";
import { type BriefList, type FeatureBrief, type Finding, findingsOf, type ReportedFinding, type ReviewItemMark, type Verdict } from "./review-inputs.ts";
import { type CriterionMark, inItemOrder, markProblems } from "./task-checklist.ts";

/**
 * One item of a review's checklist; `carried` is the text of the finding it carries from the last verdict, absent for an
 * item of this round's own, and `reported` the finding of a panel it settles or, with `answers`, the id of the report that
 * holds it, answers. `answered` is what each other host of the panel said of the finding, for the planner's ruling alone.
 * `unstarted` is the host of a panel whose answer never started, which the item asks the reason for.
 */
export type ReviewItem = { text: string; carried?: string; reported?: ReportedFinding; answers?: string; answered?: readonly string[]; unstarted?: string };

/** How a panel's answer says what became of a finding. */
const ANSWER_OPENS = /^(?:holds|does not hold|not shown)\b/iu;
/** How the verdict that settles a panel's finding says what became of it: one shown neither way is not done instead. */
const SETTLED_OPENS = /^(?:holds|does not hold)\b/iu;
const HOLDS = /^holds\b/iu;

/** What the other hosts of a panel answered to a finding, to follow its text; empty with none. */
export const answeredBy = (answers: readonly string[]): string => (answers.length === 0 ? "" : ` (answered by ${answers.join("; by ")})`);

/** The items of a review with no earlier round behind it; `docsOnly` is whether the branch changes only docs. */
export function firstReviewItems(docsOnly: boolean): ReviewItem[] {
  return itemsAfter(undefined, docsOnly);
}

/**
 * The items of an ordinary review of `feature` at `tip`, in order; `dir` is its repo's folder. They follow from
 * the recorded reviews and the files the branch changes alone, never from the tasks, which can change while the tip stands still.
 */
export function reviewItemsOf(store: Store, dir: string, feature: Feature, tip: string, reading: BranchReading = new BranchReading(store, dir, feature, tip)): ReviewItem[] {
  return itemsAfter(lastReviewBefore(dir, store.listFeatureReviews(feature.id), tip, reading.tipHolds), docsOnlyAt(store, dir, feature, tip, reading));
}

/** The items of a review whose last earlier round is `last`; with none, a first review's. With `docsOnly`, only those a doc review can do. */
function itemsAfter(last: Review | undefined, docsOnly: boolean): ReviewItem[] {
  const own = (...texts: string[]): ReviewItem[] => texts.map((text) => ({ text }));
  const leftUndone = last === undefined ? [] : findingsOf(last).filter((finding) => finding.undone === true && finding.reported === undefined);
  return [
    ...own("Every task's spec and every file of the range read"),
    ...(last === undefined ? [] : own("Each blocking finding of the last fail checked as fixed")),
    // This round's range starts at the last verdict, so only these items reach what that round did not judge.
    ...leftUndone.map(({ text }) => ({ text: `Left undone by the last fail, to finish over the range it names: ${text}`, carried: text })),
    ...(docsOnly ? [] : own(
      "The callers and tests of each changed symbol found through the code graph and read; for each file in filesWithoutEvidence, the evidence the review procedure names instead",
      "In a deep review: how the branch's tasks meet looked at, as a shape, a rule or a state one changed and another relies on",
      "Each risk looked for where the diff reaches it: security, performance, tests, special-casing, changed expectations, edge cases, files outside the spec",
    )),
    ...own("The doc findings judged, and each changed doc, prompt or skill page checked for a contradiction, a gap or drift"),
    ...(docsOnly ? [] : own(
      "Each open question probed, or reported as open",
      "Each wrong graph answer recorded",
    )),
    ...own("Each finding given a file, a line, a scenario and a class"),
  ];
}

/** The commits a review of `feature` at `tip` judges, short, as from..to: the same range feature_brief's reviewRange names. */
export function judgedRangeOf(store: Store, dir: string, feature: Feature, tip: string, reading: BranchReading = new BranchReading(store, dir, feature, tip)): string {
  const last = lastReviewBefore(dir, store.listFeatureReviews(feature.id), tip, reading.tipHolds);
  return last === undefined ? wholeRangeOf(store, dir, feature, tip, reading) : `${last.commitSha.slice(0, 12)}..${tip.slice(0, 12)}`;
}

/** The commits of the whole branch at `tip`, short, as a first or a panel review judges them. */
export function wholeRangeOf(store: Store, dir: string, feature: Feature, tip: string, reading: BranchReading = new BranchReading(store, dir, feature, tip)): string {
  return `${mergeBaseOf(store, dir, feature, tip, reading).slice(0, 12)}..${tip.slice(0, 12)}`;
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
 * The list of `brief` from entry `from` on, as many whole entries as one answer holds: its checklist, then the panel's notes
 * numbered on, which take no mark. An entry too long for an answer of its own is cut and says so, so none is ever passed over.
 */
export function briefListOf(brief: FeatureBrief, from: number): BriefList {
  const checklist = brief.checklist ?? [];
  const notes = brief.panel !== undefined && "notes" in brief.panel ? brief.panel.notes : [];
  const all = [...checklist, ...notes.map(({ by, text, answers }, index) => `${checklist.length + index + 1}. A note, which takes no mark (found by ${by}): ${text}${answeredBy(answers)}`)];
  if (from > all.length) throw new HandlerError("invalid_input", all.length === 0 ? `the brief of ${brief.name} holds no list now, so there is nothing to read from ${from}` : `the list of ${brief.name} ends at ${all.length}, so there is nothing to read from ${from}`);
  const upTo = (end: number, list = all.slice(from - 1, end)): BriefList => ({ feature: brief.name, commit: brief.tip, list, ...(end < all.length ? { next: end + 1 } : {}) });
  const fits = (answer: BriefList): boolean => JSON.stringify(answer).length <= TOOL_ANSWER_CAP;
  let end = from;
  while (end < all.length && fits(upTo(end + 1))) end += 1;
  if (fits(upTo(end))) return upTo(end);
  const entry = all[from - 1]!;
  const cutAt = (kept: number): BriefList => upTo(from, [`${entry.slice(0, kept)} [entry ${from} is too long for one answer: cut after ${kept} of its ${entry.length} characters]`]);
  let kept = Math.min(entry.length, TOOL_ANSWER_CAP);
  while (!fits(cutAt(kept))) kept -= 100;
  return cutAt(kept);
}

/**
 * Holds a verdict to its checklist: refuses a list that does not mark each item once, or gives no
 * reason for one not done or no word of what became of a panel's finding, a pass with an item not done or with a
 * panel's finding that its note says holds, and any verdict that does not say why a host of a panel never started its answer.
 * Returns what the marks leave on the verdict: what became of every finding a panel reported, blocking when it
 * holds, and, not blocking, what a fail left undone, with why and `range`, the commits this round judged;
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
  const settles = (mark: CriterionMark): boolean => mark.done && checklist[mark.item - 1]?.reported !== undefined && checklist[mark.item - 1]?.answers === undefined;
  const unsettled = marks.filter((mark) => settles(mark) && mark.note !== "" && !SETTLED_OPENS.test(mark.note.trim()));
  if (unsettled.length > 0) problems.push('done, with a note that does not open with "holds" or "does not hold":', ...unsettled.map((mark) => `  ${mark.item}. ${items[mark.item - 1]}`));
  if (problems.length > 0) {
    throw new HandlerError(
      "refused",
      `a verdict on ${name} is recorded only when each item of its checklist is marked once, so no test ran and nothing was recorded:\n${problems.join("\n")}\n${ruling ? "The list grows when a host hands in late, so read feature_brief again first. " : ""}Pass checklist with one entry per item of feature_brief's checklist: item (its number, from 1), done (true, also for an item that does not apply, or false) and note (one line, required when not done: why; for a finding a panel reported: whether it holds, then what you ran; and for an answer never started: why), then record the verdict again.`,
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
  const holds = (mark: CriterionMark): boolean => settles(mark) && HOLDS.test(mark.note.trim());
  const holding = ordered.filter(holds);
  if (verdict === "pass" && holding.length > 0) {
    throw new HandlerError(
      "refused",
      `a pass on ${name} cannot leave a panel's finding that its own checklist says holds, so no test ran and nothing was recorded:\n${holding.map((mark) => `  ${mark.item}. ${items[mark.item - 1]}\n     marked: ${mark.note}`).join("\n")}\nRecord a fail, which keeps each as a blocking finding, or mark again one that you showed not to hold.`,
    );
  }
  return ordered.flatMap((mark): Finding[] => {
    const { text, carried, reported, answers, answered = [] } = checklist[mark.item - 1]!;
    if (reported !== undefined) {
      const found = `Found by ${reported.by}: ${reported.text}${answeredBy(answered)}`;
      if (answers !== undefined) {
        const note = mark.done ? mark.note.trim() : `not answered: ${mark.note.trim()}`;
        return [{ text: `${found}. Answer: ${note}`, blocking: false, ...(mark.done ? {} : { undone: true as const }), reported, answers: { review: answers, note } }];
      }
      return [mark.done ? { text: `${found}. What this review ran: ${mark.note}`, blocking: holds(mark) } : { text: `${found}. Shown neither to hold nor not to hold: ${mark.note}`, blocking: false, undone: true, reported }];
    }
    if (mark.done) return [];
    return [{ text: carried === undefined ? `Checklist item not done: ${text}. Why: ${mark.note}. Range: ${range}` : `${carried}. Again in ${range}: ${mark.note}`, blocking: false, undone: true }];
  });
}

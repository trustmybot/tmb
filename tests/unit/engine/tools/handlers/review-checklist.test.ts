// The review's checklist: feature_brief hands a numbered list written from the record, and
// feature_review takes a verdict only with each item marked once. A pass needs every item done; a
// fail keeps each undone one as a finding that does not block, and the next round's list carries it. Runs against a real git repository.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";
import { writeSetting } from "../../../../../src/engine/index.ts";
import { featureBrief, reviewRecord, taskClose, taskDrop } from "../../../../../src/engine/tools/handlers/index.ts";
import { git } from "../../../../lib/git.ts";
import { allDone, doneMarks } from "../../../../lib/checklist.ts";
import { asyncRefusal, commitFile, context, FEATURE, featureWithWork, HUMAN, PLANNER, project, REVIEWER, scratch, startTask, store, tip, useFeatureProject, WORKER } from "./feature-branch-fixtures.ts";

setDefaultTimeout(30_000);

useFeatureProject();

const LATER = "Each blocking finding of the last fail checked as fixed";
const DEEP = "In a deep review: how the branch's tasks meet looked at";
const WHY = "the probe needs a network";

type Mark = { item: number; done: boolean; note?: string };

/** Lands one task on the feature branch, picking `fields`' review. */
async function land(file: string, fields: Record<string, unknown> = {}): Promise<void> {
  const task = startTask([file], { feature: FEATURE, ...fields });
  commitFile(task.worktree, file);
  await taskClose(store, WORKER, allDone(store, task.id), context());
}

/** A feature branch with one task landed and a reviewer run open; returns its checklist. */
async function underReview(): Promise<string[]> {
  await featureWithWork();
  store.appendRun(REVIEWER, { role: "reviewer" });
  return checklist();
}

const checklist = () => featureBrief(store, REVIEWER, { feature: FEATURE }, context()).checklist!;
const reviews = () => store.listFeatureReviews(store.findFeature(FEATURE)!.id);
const record = (verdict: "pass" | "fail", marks: Mark[] | undefined, notes?: string[]) =>
  reviewRecord(store, REVIEWER, { feature: FEATURE, commit: tip(), verdict, ...(verdict === "fail" ? { blocking: ["a.ts:1 wrong"] } : {}), ...(notes ? { notes } : {}), ...(marks === undefined ? {} : { checklist: marks }) }, context());

describe("feature_brief's checklist", () => {
  test("is numbered from 1, and a first review has no later-round item", async () => {
    const items = await underReview();
    expect(items.map((item) => item.split(". ")[0])).toEqual(items.map((_, index) => String(index + 1)));
    expect(items[0]).toBe("1. Every task's spec and every file of the range read");
    expect(items).toHaveLength(8);
    expect(items.join("\n")).not.toContain(LATER);
  });

  test("a later round adds the item on the last fail, and the numbers still run on", async () => {
    const first = await underReview();
    await record("fail", doneMarks(first));
    expect(checklist()).toEqual(first);

    await land("fix.txt");
    const later = checklist();
    expect(later).toHaveLength(first.length + 1);
    expect(later[1]).toBe(`2. ${LATER}`);
    expect(later.at(-1)).toStartWith(`${later.length}. `);
  });

  test("holds the deep review's item once, and a task's pick, start or abandonment changes nothing at one tip", async () => {
    const items = await underReview();
    expect(items.filter((item) => item.includes(DEEP))).toHaveLength(1);
    const dropped = startTask(["c.txt"], { feature: FEATURE, review: "deep", review_reason: "a new shape" });
    expect(checklist()).toEqual(items);
    taskDrop(store, PLANNER, { id: dropped.id, reason: "not needed" }, context());
    expect(checklist()).toEqual(items);
  });
});

describe("what a fail left undone", () => {
  const READ = "Every task's spec and every file of the range read";
  const undone = (items: string[], holding: string, note: string): Mark[] => doneMarks(items).map((mark) => (items[mark.item - 1]!.includes(holding) ? { item: mark.item, done: false, note } : mark));
  const carried = (items: string[]) => items.filter((item) => item.includes("b.txt not read"));
  const range = (from: string, to: string) => `${from.slice(0, 12)}..${to.slice(0, 12)}`;

  test("comes back in the next round with its reason and range, a pass is refused until it is done, and then it is gone", async () => {
    const base = git(project, "rev-parse", "main");
    const first = await underReview();
    const failedAt = tip();
    await record("fail", undone(first, READ, "b.txt not read"), ["a note"]);
    await land("fix.txt");

    const later = checklist();
    expect(later).toHaveLength(first.length + 2);
    expect(carried(later)).toHaveLength(1);
    for (const text of ["3. ", "Left undone by the last fail", READ, "b.txt not read", range(base, failedAt)]) expect(carried(later)[0]).toContain(text);
    expect(later.join("\n")).not.toContain("a note");

    const error = await asyncRefusal(() => record("pass", undone(later, "b.txt not read", "no time")));
    expect(error.message).toContain(carried(later)[0]!);
    expect(reviews()).toHaveLength(1);

    expect((await record("pass", doneMarks(later))).covered).toBe(true);
    await land("more.txt");
    expect(carried(checklist())).toEqual([]);
  });

  test("again in a second round is carried once, with its first range and both reasons, its wording not nested", async () => {
    const base = git(project, "rev-parse", "main");
    const first = await underReview();
    const failedAt = tip();
    await record("fail", undone(first, READ, "b.txt not read"));
    await land("fix.txt");
    const second = checklist();
    await record("fail", undone(second, "b.txt not read", "still no time"));
    await land("fix2.txt");

    const third = checklist();
    expect(third).toHaveLength(second.length);
    const [item, ...more] = carried(third);
    expect(more).toEqual([]);
    for (const text of [range(base, failedAt), "still no time"]) expect(item).toContain(text);
    for (const once of ["left undone", READ, "not done"]) expect(item!.toLowerCase().split(once.toLowerCase())).toHaveLength(2);
  });

  test("a finding with the same wording but no mark, as in an older record, carries nothing", async () => {
    const first = await underReview();
    await record("fail", undone(first, READ, "b.txt not read"));
    const [failed] = reviews();
    const text = (failed!.findings as { text: string }[])[1]!.text;
    await record("fail", doneMarks(first), [text]);
    await land("fix.txt");
    expect(checklist()).toHaveLength(first.length + 1);
  });
});

describe("a verdict whose checklist does not fit the review's", () => {
  const cases: [string, (all: Mark[]) => Mark[] | undefined, string[], string[]][] = [
    ["no checklist", () => undefined, ["not marked:", "1. Every task's spec", "8. Each finding given"], ["more than once"]],
    ["an item missing", (all) => all.slice(1), ["not marked:", "1. Every task's spec"], ["2. The callers"]],
    ["an item marked twice", (all) => [...all, all[0]!], ["marked more than once:", "1. Every task's spec"], ["not marked:"]],
    ["a number past the list", (all) => [...all, { item: 9, done: true }], ["not in the review's checklist, which ends at 8: 9"], ["not marked:"]],
    ["an item not done with no note", (all) => [{ item: 1, done: false }, ...all.slice(1)], ["not done, with no note saying why:", "1. Every task's spec"], ["not marked:"]],
  ];
  for (const verdict of ["pass", "fail"] as const) {
    for (const [name, change, says, leavesOut] of cases) {
      test(`${name}: a ${verdict} is refused, naming the items and what to pass, and nothing is recorded`, async () => {
        const items = await underReview();
        const error = await asyncRefusal(() => record(verdict, change(doneMarks(items))));
        expect(error.code).toBe("refused");
        for (const text of [...says, "Pass checklist with one entry per item"]) expect(error.message).toContain(text);
        for (const text of leavesOut) expect(error.message).not.toContain(text);
        expect(reviews()).toEqual([]);
      });
    }
  }

  test("an entry of another shape is refused as input", async () => {
    const items = await underReview();
    for (const entry of [{ item: 0, done: true }, { item: 1 }, { item: 1, done: false, note: " " }, { item: 1, done: true, proof: "x" }]) {
      const error = await asyncRefusal(() => record("pass", [entry as Mark, ...doneMarks(items).slice(1)]));
      expect(error.code).toBe("invalid_input");
    }
    expect(reviews()).toEqual([]);
  });
});

describe("a branch that ships a minified bundle", () => {
  const EVIDENCE = "The callers and tests of each changed symbol";

  /** A branch under review, one of whose tasks added a bundle the code graph skips; returns its checklist and the evidence item's number. */
  async function bundleUnderReview(): Promise<{ items: string[]; evidence: number }> {
    await featureWithWork();
    const task = startTask(["app.js"], { feature: FEATURE });
    commitFile(task.worktree, "app.js", `${"function f(a){return a+1};".repeat(40)}\n`);
    await taskClose(store, WORKER, allDone(store, task.id), context());
    store.appendRun(REVIEWER, { role: "reviewer" });
    const items = checklist();
    return { items, evidence: items.findIndex((item) => item.includes(EVIDENCE)) + 1 };
  }

  test("takes a pass once every item is done, the evidence item allowing for a file the graph gives no symbols for", async () => {
    const { items, evidence } = await bundleUnderReview();
    expect(items[evidence - 1]).toContain("filesWithoutEvidence");
    const note = "app.js: provenance with an equal digest, its entry point and its source's tests read";
    expect((await record("pass", doneMarks(items).map((mark) => (mark.item === evidence ? { ...mark, note } : mark)))).covered).toBe(true);
    expect(reviews()).toHaveLength(1);
  });

  test("is refused a pass while the evidence item is not done, naming what is missing", async () => {
    const { items, evidence } = await bundleUnderReview();
    const note = "app.js: no recorded build gives its digest";
    const error = await asyncRefusal(() => record("pass", doneMarks(items).map((mark) => (mark.item === evidence ? { item: evidence, done: false, note } : mark))));
    expect(error.code).toBe("refused");
    for (const text of [items[evidence - 1]!, `not done: ${note}`]) expect(error.message).toContain(text);
    expect(reviews()).toEqual([]);
  });
});

describe("a verdict with an item not done", () => {
  const without = (items: string[], item: number): Mark[] => doneMarks(items).map((mark) => (mark.item === item ? { item, done: false, note: ` ${WHY},\n  and there is none ` } : mark));

  test("a pass is refused, naming the item, why and both ways on, and nothing is recorded", async () => {
    const items = await underReview();
    const error = await asyncRefusal(() => record("pass", without(items, 5)));
    for (const text of [items[4]!, `not done: ${WHY}, and there is none`, "Finish each", "to the planner with no verdict"]) expect(error.message).toContain(text);
    expect(error.message).not.toContain(items[0]!);
    expect(reviews()).toEqual([]);
  });

  test("a fail is recorded, and a finding that does not block names the item and why, after the notes", async () => {
    const items = await underReview();
    const { review } = await record("fail", without(items, 5), ["a note"]);
    expect(review.findings).toEqual([
      { text: "a.ts:1 wrong", blocking: true },
      { text: "a note", blocking: false },
      { text: `Checklist item not done: ${items[4]!.slice(3)}. Why: ${WHY}, and there is none. Range: ${git(project, "rev-parse", "main").slice(0, 12)}..${tip().slice(0, 12)}`, blocking: false, undone: true },
    ]);
    expect(reviews()).toHaveLength(1);
  });

  test("a list refused starts no pr_tests suite, and one with every item done, notes or not, does", async () => {
    const items = await underReview();
    const log = path.join(scratch, "runs.log");
    writeSetting(store, HUMAN, "pr_tests", { command: `echo run >> '${log}'`, report: "out.xml" });
    await asyncRefusal(() => record("pass", undefined));
    await asyncRefusal(() => record("pass", without(items, 5)));
    expect(existsSync(log)).toBe(false);
    // The suite runs, and refuses since it writes no report.
    expect((await asyncRefusal(() => record("pass", items.map((_, index) => ({ item: index + 1, done: true }))))).message).toContain("cannot compare the tests");
    expect(existsSync(log)).toBe(true);
  });
});

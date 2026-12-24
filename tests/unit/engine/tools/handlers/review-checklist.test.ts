// The review's checklist: feature_brief hands a numbered list written from the record, and
// feature_review takes a verdict only with each item marked once. A pass needs every item done; a
// fail keeps each undone one as a finding that does not block. Runs against a real git repository.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";
import { writeSetting } from "../../../../../src/engine/index.ts";
import { featureBrief, featureStart, reviewRecord, taskClose, taskDrop } from "../../../../../src/engine/tools/handlers/index.ts";
import { allDone, doneMarks } from "../../../../lib/checklist.ts";
import { asyncRefusal, commitFile, context, FEATURE, HUMAN, PLANNER, REVIEWER, scratch, startTask, store, tip, useFeatureProject, WORKER } from "./feature-branch-fixtures.ts";

setDefaultTimeout(30_000);

useFeatureProject();

const LATER = "Each blocking finding of the last fail checked as fixed";
const DEEP = "How the branch's tasks meet looked at";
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
  featureStart(store, HUMAN, { name: FEATURE }, context());
  await land("a.txt");
  store.appendRun(REVIEWER, { role: "reviewer" });
  return checklist();
}

const checklist = () => featureBrief(store, REVIEWER, { feature: FEATURE }, context()).checklist!;
const reviews = () => store.listFeatureReviews(store.findFeature(FEATURE)!.id);
const record = (verdict: "pass" | "fail", marks: Mark[] | undefined, notes?: string[]) =>
  reviewRecord(store, REVIEWER, { feature: FEATURE, commit: tip(), verdict, ...(verdict === "fail" ? { blocking: ["a.txt:1 wrong"] } : {}), ...(notes ? { notes } : {}), ...(marks === undefined ? {} : { checklist: marks }) }, context());

describe("feature_brief's checklist", () => {
  test("is numbered from 1, and a first standard review has neither the later-round nor the deep item", async () => {
    const items = await underReview();
    expect(items.map((item) => item.split(". ")[0])).toEqual(items.map((_, index) => String(index + 1)));
    expect(items[0]).toBe("1. Every task's spec and every file of the range read");
    expect(items).toHaveLength(7);
    expect(items.join("\n")).not.toContain(LATER);
    expect(items.join("\n")).not.toContain(DEEP);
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

  test("one task that picks a deep review adds the item on how the tasks meet; an abandoned one's pick does not", async () => {
    await underReview();
    const dropped = startTask(["c.txt"], { feature: FEATURE, review: "deep", review_reason: "a new shape" });
    expect(checklist().join("\n")).toContain(DEEP);
    taskDrop(store, PLANNER, { id: dropped.id, reason: "not needed" }, context());
    expect(checklist().join("\n")).not.toContain(DEEP);
    await land("b.txt", { review: "deep", review_reason: "a new shape" });
    expect(checklist().filter((item) => item.includes(DEEP))).toHaveLength(1);
  });
});

describe("a verdict whose checklist does not fit the review's", () => {
  const cases: [string, (all: Mark[]) => Mark[] | undefined, string[], string[]][] = [
    ["no checklist", () => undefined, ["not marked:", "1. Every task's spec", "7. Each finding given"], ["more than once"]],
    ["an item missing", (all) => all.slice(1), ["not marked:", "1. Every task's spec"], ["2. The callers"]],
    ["an item marked twice", (all) => [...all, all[0]!], ["marked more than once:", "1. Every task's spec"], ["not marked:"]],
    ["a number past the list", (all) => [...all, { item: 8, done: true }], ["not in the review's checklist, which ends at 7: 8"], ["not marked:"]],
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
      { text: "a.txt:1 wrong", blocking: true },
      { text: "a note", blocking: false },
      { text: `Checklist item 5 not done (${items[4]!.slice(3)}): ${WHY}, and there is none`, blocking: false },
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

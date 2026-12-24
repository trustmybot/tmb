// `tmb task brief` prints each success criterion under the number task_close's checklist names it by,
// with the mark and note a close gave it.
import { expect, setDefaultTimeout, test } from "bun:test";
import { criteriaLines } from "../../../src/cli/commands/task.ts";

setDefaultTimeout(30_000);

const criteria = ["it filters", "it exports"];

test("a criterion shows its number, and once marked its mark and note", () => {
  expect(criteriaLines({ criteria })).toEqual(["  1. it filters", "  2. it exports"]);
  expect(criteriaLines({ criteria, checklist: [{ item: 1, done: true, note: "a test" }, { item: 2, done: false, note: "no library" }] })).toEqual([
    "  1. it filters",
    "     done: a test",
    "  2. it exports",
    "     not finished: no library",
  ]);
  expect(criteriaLines({ criteria: [] })).toEqual(["  (none)"]);
});

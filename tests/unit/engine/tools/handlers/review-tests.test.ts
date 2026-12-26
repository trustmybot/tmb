// The review's tests as the brief shows them, read from the outcomes tmb kept: no suite runs here.
import { expect, setDefaultTimeout, test } from "bun:test";
import { keepOutcomes } from "../../../../../src/engine/gates/pr-tests.ts";
import type { Feature } from "../../../../../src/engine/record/index.ts";
import { reviewTestsAt } from "../../../../../src/engine/tools/handlers/review-tests.ts";
import { openRecord } from "../../../../lib/record.ts";

setDefaultTimeout(30_000);

test("the tests that fail on both are capped, in number and in length", () => {
  const { store, dir, set, close } = openRecord();
  try {
    const suite = { command: "run the suite", report: "out.xml" };
    set("pr_tests", suite);
    // One name at the limit of 200 characters, which stays whole, then 13 past it.
    const names = Array.from({ length: 14 }, (_, index) => `t${String(index).padStart(2, "0")} ${"x".repeat(index === 0 ? 196 : 500)}`);
    const outcomes = Object.fromEntries(names.map((name) => [name, "failed" as const]));
    for (const commit of ["the tip", "the base"]) keepOutcomes(store.folder, commit, suite, { outcomes });
    // The folder is no git repo, so what the branch changes is not known and its tests count.
    const { tests } = reviewTestsAt(store, dir, { repo: null, name: "feat/x", baseBranch: "main" } as Partial<Feature> as Feature, "standard", "the tip", "the base");
    const [result] = tests.results;
    expect(result).toMatchObject({ passed: 0, failingOnBothLeftOut: 4 });
    expect(result!.failingOnBoth).toEqual([names[0]!, ...names.slice(1, 10).map((name) => `${name.slice(0, 199)}…`)]);
  } finally {
    close();
  }
});

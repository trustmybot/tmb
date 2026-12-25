// The tests of a feature branch's review: which ones each review strategy runs, and the result the brief shows. tmb
// runs them once, when the planner opens the review; everything here reads the outcomes kept then and runs nothing.
import path from "node:path";
import { runGit } from "../../platform/index.ts";
import { keptCleanResult } from "../../gates/index.ts";
import type { Feature, Store } from "../../record/index.ts";
import { type PrTests, prTestsOf, readSettings, type Settings } from "../../workspace/index.ts";
import { type AskedReview, PANEL_REVIEW } from "./common.ts";
import type { ReviewTests } from "./review-inputs.ts";

/** The tests each review strategy runs; null when the project sets none. */
const TESTS_OF: Readonly<Record<AskedReview, (settings: Settings, repo: string | null) => PrTests | null>> = {
  standard: prTestsOf,
  deep: prTestsOf,
  [PANEL_REVIEW]: prTestsOf,
};

/** The tests a `strategy` review of `feature` runs, or null when the project sets none. The one place that says so. */
export const testsOfReview = (store: Store, feature: Feature, strategy: AskedReview): PrTests | null => TESTS_OF[strategy](readSettings(store), feature.repo);

/** The most tests the brief names of those that fail on both commits, and the most characters of each name. */
const FAILING_NAMED = 10;
const FAILING_NAME_MAX = 200;

/** Room for the paths of a large repo's tree, past the default of a spawned command's output. */
const TREE_OUTPUT_BYTES = 256 * 1024 * 1024;

const RAN = "tmb ran these tests once, when the review was opened. A reviewer does not run them again: with a doubt it runs that one test and says why in its report.";
const NO_SUITE = "The project names no full suite (its setting pr_tests), so none ran.";
const NOT_OPENED =
  "The review's tests have no clean result at this tip, so no reviewer starts and there is nothing to review yet: the planner opens the review by calling feature_brief with review standard, deep or panel, which runs them. A reviewer stops here and tells the planner so.";

/** Whether a path, a folder's too, is in the tree of `commit`, from `dir`; the tree is read once, when first asked. */
export function pathsAt(dir: string, commit: string): (file: string) => boolean {
  let paths: ReadonlySet<string> | null = null;
  return (file) => {
    paths ??= new Set(runGit(dir, ["ls-tree", "-r", "-t", "--name-only", "-z", commit], undefined, { maxOutputBytes: TREE_OUTPUT_BYTES }).stdout.split("\0"));
    return paths.has(path.posix.normalize(file));
  };
}

/** The tests of a `strategy` review as the brief shows them at `tip`, against `base`, the commit of the base branch the tip holds; `open` is whether a reviewer may start. */
export function reviewTestsAt(store: Store, dir: string, feature: Feature, strategy: AskedReview, tip: string, base: string): { open: boolean; tests: ReviewTests } {
  const suite = testsOfReview(store, feature, strategy);
  if (suite === null) return { open: true, tests: { result: null, means: NO_SUITE } };
  const clean = keptCleanResult(suite, tip, base, store.folder, pathsAt(dir, tip));
  if (clean === null) return { open: false, tests: { result: null, means: NOT_OPENED } };
  const { passed, failingOnBoth } = clean;
  const named = failingOnBoth.slice(0, FAILING_NAMED).map((name) => (name.length <= FAILING_NAME_MAX ? name : `${name.slice(0, FAILING_NAME_MAX - 1)}…`));
  const leftOut = failingOnBoth.length - named.length;
  return { open: true, tests: { result: { command: suite.command, commit: tip, base, passed, failingOnBoth: named, ...(leftOut > 0 ? { failingOnBothLeftOut: leftOut } : {}) }, means: RAN } };
}

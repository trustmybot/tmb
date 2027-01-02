// The tests of a feature branch's review: which ones each review strategy runs, and the result the brief shows. tmb
// runs them once, when the planner opens the review; everything here reads the outcomes kept then and runs nothing.
import { runGit } from "../../platform/index.ts";
import { acceptedPrTestFile, acceptedPrTestResult, type CleanResult, keptHistoricalPrTestResult, keptPrTestRefusal, type PrTestRefusal, refusedPrTestFile, REGRESSIONS_NAMED } from "../../gates/index.ts";
import type { Feature, Store } from "../../record/index.ts";
import { prTestsOf, readSettings, type TestSuite } from "../../workspace/index.ts";
import { ASKED_REVIEWS, type AskedReview, REVIEW_STRATEGIES } from "./common.ts";
import { BranchReading, TREE_OUTPUT_BYTES } from "./feature-branches.ts";
import { docsOnlyAt } from "./review-brief.ts";
import type { RefusedSuite, ReviewTests, SuiteResult, WaitingTests } from "./review-inputs.ts";

/** A suite of the project's `pr_tests`, with the strategy that adds it. */
export type ReviewSuite = TestSuite & { strategy: AskedReview };

/** The strategy that runs the setting's own command, so every review does. */
export const LOWEST_REVIEW = REVIEW_STRATEGIES[0];

/** The stricter of two strategies. */
export const stricterReview = (a: AskedReview, b: AskedReview): AskedReview => (ASKED_REVIEWS.indexOf(a) >= ASKED_REVIEWS.indexOf(b) ? a : b);

/**
 * The suites a `strategy` review of `feature` at `tip` runs, in order: its own and those of each strategy below it, as far as
 * the project sets them, and none on a branch that changes only docs. The one place that says so.
 */
export function suitesOfReview(store: Store, dir: string, feature: Feature, strategy: AskedReview, tip: string, reading: BranchReading = new BranchReading(store, dir, feature, tip)): ReviewSuite[] {
  if (docsOnlyAt(store, dir, feature, tip, reading)) return [];
  const set = prTestsOf(readSettings(store), feature.repo);
  return ASKED_REVIEWS.slice(0, ASKED_REVIEWS.indexOf(strategy) + 1).flatMap((each) => {
    const { command, report, retry } = (each === LOWEST_REVIEW ? set : set?.[each]) ?? {};
    return command === undefined || report === undefined ? [] : [{ strategy: each, command, report, ...(retry !== undefined && { retry }) }];
  });
}

/** The most tests the brief names of those that fail on both commits, and the most characters of each name. */
const FAILING_NAMED = 10;
const FAILING_NAME_MAX = 200;

const RAN = "tmb ran these tests once, when the review was opened. A reviewer does not run them again: with a doubt it runs that one test and says why in its report.";
const NO_SUITE = "The project names no full suite (its setting pr_tests), so none ran.";
const DOCS_ONLY = "This branch changes only docs, prompts, skills or images, so no tests ran for its review.";
const NONE_FOR_THIS = "The project names no tests for this review in its setting pr_tests, so none ran for it.";
const NO_CLEAN_RESULT = " Those in noCleanResult have no accepted test result at this tip.";
const REFUSED = " Those in refused stopped the last opening at this tip: fix them in a task, or open the review again to try a flaky one.";
const WAITING = " A run of this branch's tests waits for a place on this machine since the time in waiting, behind the runs of the projects and branches in waitsFor. It starts by itself and its time limit begins then, so do not open the review again.";
const SKIPPED_ON_BASE = " Those in failingSkippedOnBase fail at the tip and were skipped on the base, so the comparison cannot say whether the branch broke them.";
const FLAKY = " Those in flaky failed at the tip and passed when tmb ran their files again there, so they count as passed.";
const NOT_OPENED =
  "The review's tests have no clean result at this tip, so no verdict can be recorded yet: the planner opens the review by calling feature_brief with review standard, deep or panel, which runs them. A reviewer told to read first reads the commits and reports with no verdict; any other stops here and tells the planner so.";

const listed = (strategies: readonly AskedReview[]): string => strategies.join(" and ");
const noTestsSetNote = (strategies: readonly AskedReview[]): string => (strategies.length === 0 ? "" : ` The setting pr_tests sets no tests of its own for ${listed(strategies)}.`);
const emptyNote = (strategies: readonly AskedReview[]): string => (strategies.length === 0 ? "" : ` The report of the ${listed(strategies)} tests held no test, so that result shows nothing.`);
const baseNotRunNote = (strategies: readonly AskedReview[]): string => (strategies.length === 0 ? "" : ` The ${listed(strategies)} tests did not run on the base (baseNotRun), because every test that ran at the tip passed.`);

const buildsOnNote = (strategies: readonly AskedReview[]): string => (strategies.length === 0 ? "" : ` The ${listed(strategies)} tests started from an earlier clean commit of the branch (buildsOn), so they are those that what changed since can reach: passed counts them alone, and buildsOn.passed those of that commit's own run. buildsOn.start, when there, is the run that chain began with, from the base: its passed shows the size of the whole suite.`);
const noneReachedNote = (strategies: readonly AskedReview[]): string => (strategies.length === 0 ? "" : ` The report of the ${listed(strategies)} tests held no test, and the command exited 0: nothing they can reach changed since that commit, so the base was not run (baseNotRun).`);

/** The branch's own commits before `tip`, newest first: those `base` does not hold. Empty when git cannot read them, so a run starts from the base. */
export function commitsBefore(dir: string, tip: string, base: string): string[] {
  const listed = runGit(dir, ["rev-list", "--topo-order", `${base}..${tip}`], undefined, { maxOutputBytes: TREE_OUTPUT_BYTES });
  return !listed.ok ? [] : listed.stdout.split("\n").filter((commit) => commit !== "" && commit !== tip);
}

/** The first `most` of `names`, each cut to length, and how many are left out. */
function capped(names: readonly string[], most: number = FAILING_NAMED): { named: string[]; leftOut: number } {
  const named = names.slice(0, most).map((name) => (name.length <= FAILING_NAME_MAX ? name : `${name.slice(0, FAILING_NAME_MAX - 1)}…`));
  return { named, leftOut: names.length - named.length };
}

/** Why the suite of `strategy` was refused, as the brief shows it: each kind of test named up to a cap, then counted. */
function refusedSuite(strategy: AskedReview, { at, failed = [], missing = [], problem }: PrTestRefusal): RefusedSuite {
  const failing = capped(failed, REGRESSIONS_NAMED);
  const absent = capped(missing, REGRESSIONS_NAMED);
  return {
    strategy,
    at,
    ...(failing.named.length > 0 ? { failed: failing.named } : {}),
    ...(failing.leftOut > 0 ? { failedLeftOut: failing.leftOut } : {}),
    ...(absent.named.length > 0 ? { missing: absent.named } : {}),
    ...(absent.leftOut > 0 ? { missingLeftOut: absent.leftOut } : {}),
    ...(problem === undefined ? {} : { problem }),
  };
}

/**
 * The review's tests as the brief shows them at `tip`, against `base`, the commit of the base branch the tip holds: every
 * suite with a clean summary there. `open` requires an accepted result for each suite of that review. `waiting` is the run
 * of the branch's tests that waits for a place on this machine, when one does.
 */
export function reviewTestsAt(store: Store, dir: string, feature: Feature, strategy: AskedReview, tip: string, base: string, reading: BranchReading = new BranchReading(store, dir, feature, tip), readResult: (file: string, suite: ReviewSuite) => CleanResult | null = acceptedPrTestResult, waiting: WaitingTests | null = null): { open: boolean; tests: ReviewTests } {
  if (docsOnlyAt(store, dir, feature, tip, reading)) return { open: true, tests: { results: [], noCleanResult: [], noTestsSet: [], means: DOCS_ONLY } };
  const suites = suitesOfReview(store, dir, feature, ASKED_REVIEWS.at(-1)!, tip, reading);
  const noTestsSet = ASKED_REVIEWS.filter((each) => stricterReview(each, strategy) === strategy && !suites.some((suite) => suite.strategy === each));
  if (suites.length === 0) return { open: true, tests: { results: [], noCleanResult: [], noTestsSet, means: NO_SUITE } };
  const results: SuiteResult[] = [];
  const noCleanResult: AskedReview[] = [];
  const refused: RefusedSuite[] = [];
  const historical: AskedReview[] = [];
  const unknownRetry: AskedReview[] = [];
  for (const suite of suites) {
    const accepted = readResult(acceptedPrTestFile(store.folder, feature.id, tip, base, suite.strategy, suite), suite);
    if (accepted === null) {
      noCleanResult.push(suite.strategy);
      const refusal = keptPrTestRefusal(refusedPrTestFile(store.folder, feature.id, tip, base, suite.strategy, suite));
      if (refusal !== null) refused.push(refusedSuite(suite.strategy, refusal));
    }
    const previous = accepted === null ? keptHistoricalPrTestResult(suite, tip, base, store.folder, reading.isInTip) : null;
    const clean = accepted ?? previous?.result;
    if (clean === undefined) continue;
    if (previous !== null) historical.push(suite.strategy);
    if (previous?.retryUnknown) unknownRetry.push(suite.strategy);
    const both = capped(clean.failingOnBoth);
    const skipped = capped(clean.skippedOnBase);
    const flaky = capped(clean.flaky ?? [], REGRESSIONS_NAMED);
    results.push({
      strategy: suite.strategy,
      command: clean.command,
      commit: tip,
      base,
      passed: clean.passed,
      ...(clean.buildsOn === null ? {} : { buildsOn: clean.buildsOn }),
      ...(clean.noTest ? { noTest: true as const } : {}),
      ...(clean.baseNotRun ? { baseNotRun: true as const } : {}),
      failingOnBoth: both.named,
      ...(both.leftOut > 0 ? { failingOnBothLeftOut: both.leftOut } : {}),
      ...(skipped.named.length > 0 ? { failingSkippedOnBase: skipped.named } : {}),
      ...(skipped.leftOut > 0 ? { failingSkippedOnBaseLeftOut: skipped.leftOut } : {}),
      ...(flaky.named.length > 0 ? { flaky: flaky.named } : {}),
      ...(flaky.leftOut > 0 ? { flakyLeftOut: flaky.leftOut } : {}),
    });
  }
  const open = noCleanResult.every((each) => each !== strategy && stricterReview(each, strategy) === each);
  const strategiesOf = (which: (result: SuiteResult) => boolean) => results.filter(which).map((result) => result.strategy);
  const noneReached = (result: SuiteResult) => result.noTest === true && result.baseNotRun === true;
  const means = [
    !open ? NOT_OPENED : results.length === historical.length ? NONE_FOR_THIS : RAN,
    historical.length === 0 ? "" : ` The ${listed(historical)} summaries are historical and are shown for reference only.`,
    unknownRetry.length === 0 ? "" : ` Retry settings are unknown for the ${listed(unknownRetry)} historical summaries.`,
    open && results.some((result) => result.failingSkippedOnBase !== undefined) ? SKIPPED_ON_BASE : "",
    results.some((result) => result.flaky !== undefined) ? FLAKY : "",
    buildsOnNote(strategiesOf((result) => result.buildsOn !== undefined)),
    noneReachedNote(strategiesOf(noneReached)),
    emptyNote(strategiesOf((result) => result.noTest === true && !noneReached(result))),
    baseNotRunNote(strategiesOf((result) => result.baseNotRun === true && !noneReached(result))),
    noCleanResult.length === 0 ? "" : NO_CLEAN_RESULT,
    refused.length === 0 ? "" : REFUSED,
    waiting === null ? "" : WAITING,
    noTestsSetNote(noTestsSet),
  ].join("");
  return { open, tests: { results, noCleanResult, ...(refused.length > 0 ? { refused } : {}), ...(waiting === null ? {} : { waiting }), noTestsSet, means } };
}

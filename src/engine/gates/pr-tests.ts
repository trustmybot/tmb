// The review's test gate (pr_tests): each of the project's test suites a review runs, run on a feature branch's tip and,
// unless that run is clean on its own, on the base commit the tip holds, compared per test from each run's JUnit XML report. A test
// that fails on the tip and passed on the base, or did not exist there, is a regression, and a
// regression keeps a review from opening and a pass or a waiver from being recorded. The outcomes are kept per commit,
// command as it ran and report (the tip's when nothing regressed), so a command that names neither commit runs once on
// the base for every tip held on it; one that names `{tip}` runs there again for each tip. Calls that overlap share a run (suite-runs.ts).
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { FAILURE_NAME_CHARS_MAX } from "../record/index.ts";
import type { TestSuite } from "../workspace/index.ts";
import { runCheck } from "./checks.ts";
import { markCompared, runOnce, uncomparedRun, writeWhole } from "./suite-runs.ts";

/** One test's outcome in a report: an error counts as failed. */
export type TestOutcome = "passed" | "failed" | "skipped";
/**
 * Each test's outcome by its key: its enclosing suites' names, its classname unless the suites
 * already name each part of it, and its name, joined by " > ".
 */
export type TestOutcomes = Record<string, TestOutcome>;
/** Where a report says a test lives: its testcase `file` and `classname` attributes and its outermost testsuite's name. */
export type TestOrigin = { file?: string; classname?: string; suite?: string };
/**
 * A report: each test's outcome and, by the same key, where the report says it lives. `exitedZero` is whether the command
 * that wrote it exited 0; outcomes an earlier tmb kept lack it, which counts as no.
 */
export type TestReport = { outcomes: TestOutcomes; origins?: Record<string, TestOrigin>; exitedZero?: boolean };

/** The most regressions a refusal names one by one; the rest it counts. */
export const REGRESSIONS_NAMED = 20;

export class JunitParseError extends Error {
  override name = "JunitParseError";
}

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, entity: string) => {
    if (entity.startsWith("#x")) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    if (entity.startsWith("#")) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    return ENTITIES[entity] ?? whole;
  });
}

function attributesOf(text: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const match of text.matchAll(/([^\s=/]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) attributes[match[1]!] = decodeEntities(match[3] ?? match[4] ?? "");
  return attributes;
}

/** The worse of two outcomes for one key: a test reported twice fails when either run failed. */
function worse(a: TestOutcome | undefined, b: TestOutcome): TestOutcome {
  if (a === "failed" || b === "failed") return "failed";
  if (a === "passed" || b === "passed") return "passed";
  return "skipped";
}

type Frame = { tag: string; name: string | null; testcase?: { key: string; outcome: TestOutcome; origin: TestOrigin } };

/**
 * Each test's outcome in a JUnit XML report, as bun, jest, vitest and pytest write it: testsuites
 * holding testsuite elements, nested or not, holding testcase elements, each failed by a failure or
 * an error child and skipped by a skipped child. Throws JunitParseError when the text is not
 * well-formed XML or holds no testsuites or testsuite root. Keeps where each test lives, for the
 * missing-test rule.
 */
export function parseJunit(xml: string): Required<Omit<TestReport, "exitedZero">> {
  const outcomes: TestOutcomes = {};
  const origins: Record<string, TestOrigin> = {};
  const record = (testcase: NonNullable<Frame["testcase"]>): void => {
    outcomes[testcase.key] = worse(outcomes[testcase.key], testcase.outcome);
    origins[testcase.key] = testcase.origin;
  };
  const stack: Frame[] = [];
  let root: string | null = null;
  const token = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<|[^<]+/g;
  for (const match of xml.matchAll(token)) {
    const [whole, closing, opening, attributeText, selfClosing] = match;
    if (whole === "<") throw new JunitParseError(`a malformed tag at character ${match.index}`);
    if (closing !== undefined) {
      const frame = stack.pop();
      if (frame === undefined || frame.tag !== closing) throw new JunitParseError(`</${closing}> at character ${match.index} closes ${frame === undefined ? "nothing" : `<${frame.tag}>`}`);
      if (frame.testcase !== undefined) record(frame.testcase);
      continue;
    }
    if (opening === undefined) {
      if (stack.length === 0 && !whole.startsWith("<") && whole.trim() !== "") throw new JunitParseError("text outside the root element");
      continue;
    }
    if (root === null) {
      if (stack.length > 0) throw new JunitParseError("an element before the root");
      root = opening;
      if (opening !== "testsuites" && opening !== "testsuite") throw new JunitParseError(`the root element is <${opening}>, not <testsuites> or <testsuite>`);
    } else if (stack.length === 0) {
      throw new JunitParseError(`a second root element <${opening}> at character ${match.index}`);
    }
    const attributes = attributesOf(attributeText ?? "");
    const parent = stack.at(-1);
    const frame: Frame = { tag: opening, name: opening === "testsuite" ? (attributes.name ?? "") : null };
    if (opening === "testcase") {
      const suites = stack.filter((each) => each.tag === "testsuite").map((each) => each.name!);
      // bun's classname repeats the enclosing describe names, which the suites already give.
      const classname = attributes.classname ?? "";
      const repeats = classname.split(" > ").every((part) => suites.includes(part));
      const parts = [...suites, repeats ? "" : classname, attributes.name ?? ""].filter((part) => part !== "");
      const origin: TestOrigin = {};
      if (attributes.file) origin.file = attributes.file;
      if (classname !== "") origin.classname = classname;
      if (suites[0] !== undefined && suites[0] !== "") origin.suite = suites[0];
      frame.testcase = { key: parts.join(" > "), outcome: "passed", origin };
    }
    if (parent?.testcase !== undefined) {
      if (opening === "failure" || opening === "error") parent.testcase.outcome = "failed";
      else if (opening === "skipped" && parent.testcase.outcome !== "failed") parent.testcase.outcome = "skipped";
    }
    if (selfClosing === "/") {
      if (frame.testcase !== undefined) record(frame.testcase);
      continue;
    }
    stack.push(frame);
  }
  if (root === null) throw new JunitParseError("no <testsuites> or <testsuite> element");
  if (stack.length > 0) throw new JunitParseError(`<${stack.at(-1)!.tag}> is never closed`);
  return { outcomes, origins };
}

/**
 * The tests that regress from `base` to `tip`, in the tip report's order: failed on the tip, and
 * passed on the base or missing from it. A test failing on both, or skipped on either, is none.
 */
export function testRegressions(tip: TestOutcomes, base: TestOutcomes): string[] {
  return Object.entries(tip)
    .filter(([key, outcome]) => outcome === "failed" && (base[key] === undefined || base[key] === "passed"))
    .map(([key]) => key);
}

/** The file a test lives in: its `file` attribute; else the module its pytest classname names, when that path exists; else its outermost suite's name, which bun and jest set to the file. */
function fileOf(origin: TestOrigin | undefined, exists: (file: string) => boolean): string | null {
  if (origin === undefined) return null;
  if (origin.file !== undefined) return origin.file;
  if (origin.classname !== undefined) {
    const parts = origin.classname.split(".");
    for (let length = parts.length; length > 0; length--) {
      const candidate = `${parts.slice(0, length).join("/")}.py`;
      if (exists(candidate)) return candidate;
    }
  }
  return origin.suite ?? null;
}

/**
 * The tests that passed on `base` whose file exists at the tip yet reports no test at all in the
 * tip's report: a file that crashes on load. A file reporting any test on the tip never yields
 * one, so a test deleted or renamed there is none, nor is a test whose file the branch deleted, or
 * whose file cannot be worked out. Without `fileExistsAtTip`, no file exists.
 */
export function missingTests(tip: TestReport, base: TestReport, fileExistsAtTip: (file: string) => boolean = () => false): string[] {
  const reported = new Set<string>();
  for (const key of Object.keys(tip.outcomes)) {
    const file = fileOf(tip.origins?.[key], fileExistsAtTip);
    if (file !== null) reported.add(file);
  }
  return Object.entries(base.outcomes)
    .filter(([key, outcome]) => {
      if (outcome !== "passed" || tip.outcomes[key] !== undefined) return false;
      const file = fileOf(base.origins?.[key], fileExistsAtTip);
      return file !== null && !reported.has(file) && fileExistsAtTip(file);
    })
    .map(([key]) => key);
}

/**
 * How long one run of the pr_tests command may take, at the tip and at the base alike: such a suite
 * runs far longer than a close check, so it gets 30 minutes, not CHECK_TIMEOUT_MS.
 */
export const PR_TESTS_TIMEOUT_MS = 30 * 60 * 1000;

/** A suite's run: each test's outcome, or why tmb cannot compare it, with the command's output tail. */
export type SuiteRun = TestReport | { problem: string };

/**
 * Runs the pr_tests command in `folder` and reads its report there. A command that exits non-zero
 * is fine, since failing tests do that, and the run says so; a report that is missing or does not parse is a problem
 * naming the command's exit and output tail. A report already in the folder is removed first, so
 * an old one is never read as this run's.
 */
export async function runTestSuite(prTests: TestSuite, folder: string, timeoutMs: number = PR_TESTS_TIMEOUT_MS, hostVariables: readonly string[] = []): Promise<SuiteRun> {
  const report = path.join(folder, prTests.report);
  rmSync(report, { force: true });
  const result = await runCheck(prTests.command, folder, timeoutMs, hostVariables);
  const ran = `\`${prTests.command}\` ${result.exitCode === null ? (result.reason ?? "did not finish") : `exited ${result.exitCode}`}`;
  const tail = result.outputTail.trim() === "" ? "it printed nothing" : `its output ends:\n${result.outputTail}`;
  if (!existsSync(report)) return { problem: `${ran} and wrote no report at ${prTests.report}; ${tail}` };
  try {
    return { ...parseJunit(readFileSync(report, "utf8")), exitedZero: result.exitCode === 0 };
  } catch (error) {
    if (!(error instanceof JunitParseError)) throw error;
    return { problem: `${ran}, and its report ${prTests.report} does not parse as JUnit XML (${error.message}); ${tail}` };
  }
}

/** Where the outcomes are kept, under `folder`, tmb's own folder. */
const outcomesFolder = (folder: string): string => path.join(folder, "pr-tests");

/** The file that keeps the outcomes for one commit and suite. One command may write several reports. */
function outcomesFile(folder: string, base: string, { command, report }: TestSuite): string {
  const suiteHash = createHash("sha256").update(JSON.stringify([command, report])).digest("hex").slice(0, 16);
  return path.join(outcomesFolder(folder), `${base}-${suiteHash}.json`);
}

/** The outcomes kept for the commit `base` and `suite`, its command as it ran, or null when none are kept or the file is unreadable. */
export function keptOutcomes(folder: string, base: string, suite: TestSuite): TestReport | null {
  const file = outcomesFile(folder, base, suite);
  if (!existsSync(file)) return null;
  try {
    const kept = JSON.parse(readFileSync(file, "utf8")) as { base?: unknown; command?: unknown; report?: unknown; outcomes?: unknown; origins?: unknown; exitedZero?: unknown };
    if (kept.base !== base || kept.command !== suite.command || kept.report !== suite.report || typeof kept.outcomes !== "object" || kept.outcomes === null) return null;
    // A file kept before origins were recorded has none; the base then runs again.
    if (typeof kept.origins !== "object" || kept.origins === null) return null;
    return { outcomes: kept.outcomes as TestOutcomes, origins: kept.origins as Record<string, TestOrigin>, exitedZero: kept.exitedZero === true };
  } catch {
    return null;
  }
}

/** Keeps the outcomes for the commit `base` and `suite`, its command as it ran; written whole, through a temp file. */
export function keepOutcomes(folder: string, base: string, suite: TestSuite, { outcomes, origins, exitedZero }: TestReport): void {
  writeWhole(outcomesFile(folder, base, suite), { base, command: suite.command, report: suite.report, outcomes, origins: origins ?? {}, exitedZero: exitedZero === true });
}

/** The outcomes of every result kept for `commit`, whatever suite gave it, one the project no longer sets included; empty when none is kept. */
export function keptOutcomesAt(folder: string, commit: string): TestOutcomes[] {
  const kept = outcomesFolder(folder);
  if (!existsSync(kept)) return [];
  return readdirSync(kept)
    .filter((file) => file.startsWith(`${commit}-`) && file.endsWith(".json"))
    .flatMap((file) => {
      try {
        const { outcomes } = JSON.parse(readFileSync(path.join(kept, file), "utf8")) as { outcomes?: unknown };
        return typeof outcomes === "object" && outcomes !== null ? [outcomes as TestOutcomes] : [];
      } catch {
        return [];
      }
    });
}

/** How a test named elsewhere ended in kept results; `not_known` when tests of that name ended differently. */
export type NamedOutcome = TestOutcome | "not_in_run" | "not_known";

/**
 * How each of `names` ended in `results`. A name may lack what a report puts in front of it, such as the test's file, so
 * a test matches when its key is the name or ends with it after a " > ". A name as long as the record keeps may be cut, so it
 * matches a longer one that goes on from there too.
 */
export function outcomesOfNames(results: readonly TestOutcomes[], names: readonly string[]): Map<string, NamedOutcome> {
  // A log's names come on one line, each run of white space as one space.
  const tests = results.flatMap((outcomes) => Object.entries(outcomes)).map(([key, outcome]) => [key.replace(/\s+/g, " ").trim(), outcome] as const);
  return new Map(
    names.map((name) => {
      const mayBeCut = Array.from(name).length >= FAILURE_NAME_CHARS_MAX;
      const isNamed = (key: string) => (mayBeCut ? key.startsWith(name) || key.includes(` > ${name}`) : key === name || key.endsWith(` > ${name}`));
      const found = new Set(tests.filter(([key]) => isNamed(key)).map(([, outcome]) => outcome));
      return [name, found.size > 1 ? "not_known" : ([...found][0] ?? "not_in_run")];
    }),
  );
}

/** The comparison's result: the regressed tests, or why tmb could not compare at which commit. */
export type PrTestsComparison = { regressions: string[]; missing: string[] } | { problem: string; commit: string };

/** What regressed from the `base` report to the `tip` report. */
const comparedReports = (tip: TestReport, base: TestReport, fileExistsAtTip?: (file: string) => boolean): { regressions: string[]; missing: string[] } => ({
  regressions: testRegressions(tip.outcomes, base.outcomes),
  missing: missingTests(tip, base, fileExistsAtTip),
});
const isClean = ({ regressions, missing }: { regressions: string[]; missing: string[] }): boolean => regressions.length === 0 && missing.length === 0;

/**
 * Whether a run at the tip is clean on its own, so the base has nothing to tell: its command exited 0, no test failed and at
 * least one passed. A test file that crashed on load shows only in the exit code.
 */
function isCleanAlone({ outcomes, exitedZero }: TestReport): boolean {
  const each = Object.values(outcomes);
  return exitedZero === true && each.includes("passed") && !each.includes("failed");
}

/**
 * `suite` with the commits its command names filled in: `{base}` and `{tip}` are the two compared, at both runs alike, so its
 * outcomes are kept for that pair. The shell's own `${base}` stays.
 */
const suiteFor = (suite: TestSuite, tip: string, base: string): TestSuite => ({ ...suite, command: suite.command.replace(/(?<!\$)\{(base|tip)\}/g, (_, named) => (named === "tip" ? tip : base)) });

/** A clean result as the kept outcomes hold it: the command as it ran, how many tests passed at the tip, those that fail there and on the base, and those that fail there and were skipped on the base. `noTest` when the report at the tip held no test, `baseNotRun` when the tip's run was clean on its own, so the base's was not needed. */
export type CleanResult = { command: string; passed: number; noTest: boolean; baseNotRun: boolean; failingOnBoth: string[]; skippedOnBase: string[] };

/** The clean result kept in `folder` for `tip` compared with `base`, or null when the tip was not run or, unless its run is clean on its own, the base was not, the two were not compared yet or something regressed. Runs nothing. */
export function keptCleanResult(suite: TestSuite, tip: string, base: string, folder: string, fileExistsAtTip?: (file: string) => boolean): CleanResult | null {
  const named = suiteFor(suite, tip, base);
  const atTip = keptOutcomes(folder, tip, named);
  if (atTip === null) return null;
  const baseNotRun = isCleanAlone(atTip);
  const atBase = baseNotRun ? null : keptOutcomes(folder, base, named);
  if (!baseNotRun && (atBase === null || !isClean(comparedReports(atTip, atBase, fileExistsAtTip)))) return null;
  const outcomes = Object.entries(atTip.outcomes);
  const failingAnd = (onBase: TestOutcome) => outcomes.filter(([key, outcome]) => outcome === "failed" && atBase?.outcomes[key] === onBase).map(([key]) => key);
  return {
    command: named.command,
    passed: outcomes.filter(([, outcome]) => outcome === "passed").length,
    noTest: outcomes.length === 0,
    baseNotRun,
    failingOnBoth: failingAnd("failed"),
    skippedOnBase: failingAnd("skipped"),
  };
}

/**
 * Compares the suite at `tip` with the suite at `base`: `runAt` runs it, its command naming both commits, at one of them. The tip
 * comes first, and when its run is clean on its own nothing runs at the base and its outcomes are kept. Else the base's
 * outcomes kept in `folder` for that commit, command and report are reused, else the base suite runs and
 * its outcomes are kept. The tip's are kept too when nothing regressed, so asking again after a
 * clean run runs nothing; a refused one is run again, as for a flaky test. Until the two are compared, the tip's wait apart, for a
 * later call should this one die. A run that another call has going is waited for, `limitMs` at most, the limit of one run.
 */
export async function comparePrTests(
  suite: TestSuite,
  tip: string,
  base: string,
  folder: string,
  runAt: (commit: string, suite: TestSuite) => Promise<SuiteRun>,
  fileExistsAtTip?: (file: string) => boolean,
  limitMs: number = PR_TESTS_TIMEOUT_MS,
): Promise<PrTestsComparison> {
  const isKeptClean = () => keptCleanResult(suite, tip, base, folder, fileExistsAtTip) !== null;
  if (isKeptClean()) return { regressions: [], missing: [] };
  const prTests = suiteFor(suite, tip, base);
  const tipFile = outcomesFile(folder, tip, prTests);
  const keptAtTip = () => uncomparedRun<TestReport>(tipFile) ?? (isKeptClean() ? keptOutcomes(folder, tip, prTests) : null);
  const atTip = await runOnce<TestReport>(tipFile, limitMs, true, keptAtTip, () => runAt(tip, prTests));
  if ("problem" in atTip) return { problem: atTip.problem, commit: tip };
  if (isCleanAlone(atTip)) {
    keepOutcomes(folder, tip, prTests, atTip);
    markCompared(tipFile);
    return { regressions: [], missing: [] };
  }
  const keptAtBase = () => keptOutcomes(folder, base, prTests);
  const atBase = await runOnce<TestReport>(outcomesFile(folder, base, prTests), limitMs, false, keptAtBase, async () => {
    const ran = await runAt(base, prTests);
    if (!("problem" in ran)) keepOutcomes(folder, base, prTests, ran);
    return ran;
  });
  if ("problem" in atBase) {
    markCompared(tipFile);
    return { problem: atBase.problem, commit: base };
  }
  // Another call may have run this commit as its own tip, which keeps nothing before it compared.
  if (keptAtBase() === null) keepOutcomes(folder, base, prTests, atBase);
  const compared = comparedReports(atTip, atBase, fileExistsAtTip);
  if (isClean(compared)) keepOutcomes(folder, tip, prTests, atTip);
  markCompared(tipFile);
  return compared;
}

/** The regressed tests as a refusal names them: up to REGRESSIONS_NAMED, then how many more. */
export function regressionsText(regressions: readonly string[]): string {
  const named = regressions.slice(0, REGRESSIONS_NAMED).map((key) => `"${key}"`);
  const more = regressions.length - named.length;
  return `${named.join(", ")}${more > 0 ? `, and ${more} more` : ""}`;
}

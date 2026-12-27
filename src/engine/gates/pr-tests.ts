// The review's test gate (pr_tests): each of the project's test suites a review runs, run on a feature branch's tip and,
// unless that run is clean on its own, on the base commit the tip holds, compared per test from each run's JUnit XML report. A test
// that fails on the tip and passed on the base, or did not exist there, is a regression, and a
// regression keeps a review from opening and a pass or a waiver from being recorded. The outcomes are kept per commit,
// command as it ran and report (the tip's when nothing regressed), so a command that names neither commit runs once on
// the base for every tip held on it; one that names `{tip}` runs there again for each tip. One that names `{base}` too starts
// from the branch's newest earlier commit whose run was clean on its own, so a later tip runs only what changed since then
// reaches; such a run that is not clean on its own can only refuse, and the tip then runs from the base. Calls that overlap share a run (suite-runs.ts).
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

/** A commit's run, and how many tests passed in it. */
type PassedAt = { commit: string; passed: number };
/** The earlier run, clean on its own, that a run started from; `start` is the one the chain of such runs began with, which started from the base, when that is another. */
export type BuildsOn = PassedAt & { start?: PassedAt };
/** What kept outcomes say when they are a tip's clean result: the suite's command before its commits were filled in, and what the run built on. */
type CleanMark = { setting: string; buildsOn: BuildsOn | null };
type KeptFile = Required<TestReport> & { commit: string; suite: TestSuite; clean: CleanMark | null };

function readKept(file: string): KeptFile | null {
  try {
    const kept = JSON.parse(readFileSync(file, "utf8")) as { base?: unknown; command?: unknown; report?: unknown; outcomes?: unknown; origins?: unknown; exitedZero?: unknown; clean?: CleanMark };
    if (typeof kept.base !== "string" || typeof kept.command !== "string" || typeof kept.report !== "string" || typeof kept.outcomes !== "object" || kept.outcomes === null) return null;
    // A file kept before origins were recorded has none; the base then runs again.
    if (typeof kept.origins !== "object" || kept.origins === null) return null;
    return {
      commit: kept.base,
      suite: { command: kept.command, report: kept.report },
      outcomes: kept.outcomes as TestOutcomes,
      origins: kept.origins as Record<string, TestOrigin>,
      exitedZero: kept.exitedZero === true,
      clean: kept.clean ?? null,
    };
  } catch {
    return null;
  }
}

/** The outcomes kept for the commit `base` and `suite`, its command as it ran, or null when none are kept or the file is unreadable. */
export function keptOutcomes(folder: string, base: string, suite: TestSuite): TestReport | null {
  const kept = readKept(outcomesFile(folder, base, suite));
  if (kept === null || kept.commit !== base || kept.suite.command !== suite.command || kept.suite.report !== suite.report) return null;
  return { outcomes: kept.outcomes, origins: kept.origins, exitedZero: kept.exitedZero };
}

/** Keeps the outcomes for the commit `base` and `suite`, its command as it ran; `clean` marks a tip's clean result. Written whole, through a temp file. */
export function keepOutcomes(folder: string, base: string, suite: TestSuite, { outcomes, origins, exitedZero }: TestReport, clean?: CleanMark): void {
  writeWhole(outcomesFile(folder, base, suite), { base, command: suite.command, report: suite.report, outcomes, origins: origins ?? {}, exitedZero: exitedZero === true, clean });
}

/** The names of the files that keep outcomes, whatever their commit and suite. */
function keptFiles(folder: string): string[] {
  const kept = outcomesFolder(folder);
  return existsSync(kept) ? readdirSync(kept).filter((file) => file.endsWith(".json")) : [];
}

/** The results marked clean at `commit` for the setting `suite`, whichever commits their commands named; `files` are those of keptFiles. */
function markedCleanAt(folder: string, files: readonly string[], commit: string, suite: TestSuite): (KeptFile & { clean: CleanMark })[] {
  return files
    .filter((file) => file.startsWith(`${commit}-`))
    .map((file) => readKept(path.join(outcomesFolder(folder), file)))
    .filter((kept): kept is KeptFile & { clean: CleanMark } => kept?.clean?.setting === suite.command && kept.suite.report === suite.report);
}

/** The result at `commit` a run can build on: one marked clean whose run was clean on its own, so no failure its base shared is lost from sight. */
function buildableAt(folder: string, files: readonly string[], commit: string, suite: TestSuite): (KeptFile & { clean: CleanMark }) | undefined {
  return markedCleanAt(folder, files, commit, suite).find((kept) => isCleanAlone(kept, kept.clean.buildsOn));
}

/**
 * The outcomes of every result kept for `commit`, whatever suite gave it, one the project no longer sets included; empty when
 * none is kept. For a result that builds on another, the tests that did not run at `commit` follow, each with its newest
 * outcome down the commits built on.
 */
export function keptOutcomesAt(folder: string, commit: string): TestOutcomes[] {
  const files = keptFiles(folder);
  const results = files
    .filter((file) => file.startsWith(`${commit}-`))
    .flatMap((file) => {
      try {
        const { outcomes, report, clean } = JSON.parse(readFileSync(path.join(outcomesFolder(folder), file), "utf8")) as { outcomes?: unknown; report: string; clean?: CleanMark };
        return typeof outcomes === "object" && outcomes !== null ? [{ outcomes: outcomes as TestOutcomes, report, clean }] : [];
      } catch {
        return [];
      }
    });
  const ranHere = new Set(results.flatMap(({ outcomes }) => Object.keys(outcomes)));
  const before = results.map(({ report, clean }) => {
    const older: TestOutcomes = {};
    let next = clean?.buildsOn;
    while (clean && next) {
      const built = buildableAt(folder, files, next.commit, { command: clean.setting, report });
      for (const [key, outcome] of Object.entries(built?.outcomes ?? {})) if (!ranHere.has(key)) older[key] ??= outcome;
      next = built?.clean.buildsOn;
    }
    return older;
  });
  return [...results.map(({ outcomes }) => outcomes), ...before];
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
 * least one passed, or, in a run that builds on a clean result, none was reported, as nothing it can reach changed since. A
 * test file that crashed on load shows only in the exit code.
 */
function isCleanAlone({ outcomes, exitedZero }: TestReport, buildsOn: BuildsOn | null): boolean {
  const each = Object.values(outcomes);
  return exitedZero === true && (each.includes("passed") || (buildsOn !== null && each.length === 0)) && !each.includes("failed");
}

const passedIn = (outcomes: TestOutcomes): number => Object.values(outcomes).filter((outcome) => outcome === "passed").length;

/** The commits a command can name. The shell's own `${base}` is none. */
const NAMED_COMMIT = /(?<!\$)\{(base|tip)\}/g;
/** Whether a command compares two commits, so it can pick its tests by what changed between them. */
const namesBoth = ({ command }: TestSuite): boolean => new Set(command.match(NAMED_COMMIT)).size === 2;

/**
 * `suite` with the commits its command names filled in: `{tip}`, and for `{base}` the commit `from` the run starts at, at both
 * runs alike, so its outcomes are kept for that pair.
 */
const suiteFor = (suite: TestSuite, tip: string, from: string): TestSuite => ({ ...suite, command: suite.command.replace(NAMED_COMMIT, (_, named) => (named === "tip" ? tip : from)) });

/** The newest result of `suite` a run can build on: that of the first of `earlier`, the branch's commits newest first, that has one. */
function newestClean(suite: TestSuite, folder: string, earlier: () => readonly string[]): BuildsOn | null {
  if (!namesBoth(suite)) return null;
  const files = keptFiles(folder);
  if (files.length === 0) return null;
  for (const commit of earlier()) {
    const built = buildableAt(folder, files, commit, suite);
    if (built === undefined) continue;
    const { buildsOn } = built.clean;
    const start = buildsOn === null ? undefined : (buildsOn.start ?? { commit: buildsOn.commit, passed: buildsOn.passed });
    return { commit, passed: passedIn(built.outcomes), ...(start && { start }) };
  }
  return null;
}

/** A clean result as the kept outcomes hold it: the command as it ran, how many tests passed at the tip, those that fail there and on the base, and those that fail there and were skipped on the base. `noTest` when the report at the tip held no test, `baseNotRun` when the tip's run was clean on its own, so the base's was not needed. `buildsOn` is the earlier clean result the run started from, null when it started from the base. */
export type CleanResult = { command: string; buildsOn: BuildsOn | null; passed: number; noTest: boolean; baseNotRun: boolean; failingOnBoth: string[]; skippedOnBase: string[] };

/** The clean result kept in `folder` for `tip` compared with `base`, whichever commit its run started from, or null when the tip was not run or, unless its run is clean on its own, the base was not, the two were not compared yet or something regressed. Runs nothing. */
export function keptCleanResult(suite: TestSuite, tip: string, base: string, folder: string, fileExistsAtTip?: (file: string) => boolean): CleanResult | null {
  const named = suiteFor(suite, tip, base);
  const atTip = keptOutcomes(folder, tip, named);
  const fromBase = atTip === null ? null : cleanResultOf(named, atTip, null, base, folder, fileExistsAtTip);
  if (fromBase !== null || !namesBoth(suite)) return fromBase;
  for (const { suite: ran, clean, ...report } of markedCleanAt(folder, keptFiles(folder), tip, suite)) {
    // One that started from another base commit is kept for that pair only, and one that builds on another counts only when clean on its own.
    if (clean.buildsOn !== null && isCleanAlone(report, clean.buildsOn)) return cleanResultOf(ran, report, clean.buildsOn, base, folder, fileExistsAtTip);
  }
  return null;
}

/** The clean result that the outcomes `atTip` of `named`, a command as it ran, give beside those kept for `base`, or null when they give none. */
function cleanResultOf(named: TestSuite, atTip: TestReport, buildsOn: BuildsOn | null, base: string, folder: string, fileExistsAtTip?: (file: string) => boolean): CleanResult | null {
  const baseNotRun = isCleanAlone(atTip, buildsOn);
  const atBase = baseNotRun ? null : keptOutcomes(folder, base, named);
  if (!baseNotRun && (atBase === null || !isClean(comparedReports(atTip, atBase, fileExistsAtTip)))) return null;
  const outcomes = Object.entries(atTip.outcomes);
  const failingAnd = (onBase: TestOutcome) => outcomes.filter(([key, outcome]) => outcome === "failed" && atBase?.outcomes[key] === onBase).map(([key]) => key);
  return {
    command: named.command,
    buildsOn,
    passed: passedIn(atTip.outcomes),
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
 * later call should this one die. A command that names both commits starts from the newest of `earlier`, the branch's commits
 * before the tip, newest first, whose run of the same setting was clean on its own, in the place of `base`. When such a run is
 * not clean on its own, its comparison can only refuse: with nothing found, the command runs from `base`, and that result
 * decides. A run that another call has going is waited for, `limitMs` at most, the limit of one run.
 */
export async function comparePrTests(
  suite: TestSuite,
  tip: string,
  base: string,
  folder: string,
  runAt: (commit: string, suite: TestSuite) => Promise<SuiteRun>,
  fileExistsAtTip?: (file: string) => boolean,
  limitMs: number = PR_TESTS_TIMEOUT_MS,
  earlier: () => readonly string[] = () => [],
): Promise<PrTestsComparison> {
  const isKeptClean = () => keptCleanResult(suite, tip, base, folder, fileExistsAtTip) !== null;
  if (isKeptClean()) return { regressions: [], missing: [] };
  const compareFrom = async (buildsOn: BuildsOn | null): Promise<PrTestsComparison> => {
    const prTests = suiteFor(suite, tip, buildsOn?.commit ?? base);
    const keepClean = (atTip: TestReport) => keepOutcomes(folder, tip, prTests, atTip, { setting: suite.command, buildsOn });
    const tipFile = outcomesFile(folder, tip, prTests);
    const keptAtTip = () => uncomparedRun<TestReport>(tipFile) ?? (isKeptClean() ? keptOutcomes(folder, tip, prTests) : null);
    const atTip = await runOnce<TestReport>(tipFile, limitMs, true, keptAtTip, () => runAt(tip, prTests));
    if ("problem" in atTip) return { problem: atTip.problem, commit: tip };
    if (isCleanAlone(atTip, buildsOn)) {
      keepClean(atTip);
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
    // The base cannot show every test the shorter run lost, such as one a file absent there picks. The tip's outcomes wait
    // until the run from the base ends, for a later call should this one die.
    const decided = isClean(compared) && buildsOn !== null ? await compareFrom(null) : compared;
    if (isClean(compared) && buildsOn === null) keepClean(atTip);
    markCompared(tipFile);
    return decided;
  };
  return compareFrom(newestClean(suite, folder, earlier));
}

/** The regressed tests as a refusal names them: up to REGRESSIONS_NAMED, then how many more. */
export function regressionsText(regressions: readonly string[]): string {
  const named = regressions.slice(0, REGRESSIONS_NAMED).map((key) => `"${key}"`);
  const more = regressions.length - named.length;
  return `${named.join(", ")}${more > 0 ? `, and ${more} more` : ""}`;
}

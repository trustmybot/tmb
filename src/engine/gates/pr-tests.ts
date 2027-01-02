// The review's test gate (pr_tests): each of the project's test suites a review runs, run on a feature branch's tip and,
// unless that run is clean on its own, on the base commit the tip holds, compared per test from each run's JUnit XML report. A test
// that fails on the tip and passed on the base, or did not exist there, is a regression, and a
// regression keeps a review from opening and a pass or a waiver from being recorded. The outcomes are kept per commit,
// command as it ran and report (the tip's when nothing regressed), so a command that names neither commit runs once on
// the base for every tip held on it; one that names `{tip}` runs there again for each tip. One that names `{base}` too starts
// from the branch's newest earlier commit whose run was clean on its own, so a later tip runs only what changed since then
// reaches; such a run that is not clean on its own can only refuse, and the tip then runs from the base. A suite with a `retry`
// runs the failed tests' files again first: when every failed test passes then, the tip is clean, and whatever that cannot settle
// takes the base's whole run. Calls that overlap share a run (suite-runs.ts).
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, opendirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ProcessMark } from "../platform/index.ts";
import { FAILURE_NAME_CHARS_MAX } from "../record/index.ts";
import { FILES_IN_RETRY, LOCKFILES, type TestSuite } from "../workspace/index.ts";
import { checkEnvironment, runCheck } from "./checks.ts";
import { readSuitePrograms, TOOL_CACHE_FOLDERS } from "./suite-programs.ts";
import { markCompared, type OnWait, runOnce, uncomparedRun, writeWhole } from "./suite-runs.ts";

/** One test's outcome in a report: an error counts as failed. */
export type TestOutcome = "passed" | "failed" | "skipped";
/**
 * Each test's outcome by its key: its enclosing suites' names, its classname unless the suites
 * already name each part of it, and its name, joined by " > ".
 */
export type TestOutcomes = Record<string, TestOutcome>;
/** Where a report says a test lives: its testcase `file` and `classname` attributes and its outermost testsuite's name. `shared` when tests of several places have its key, so the place is one of them. */
export type TestOrigin = { file?: string; classname?: string; suite?: string; shared?: true };
/**
 * A report: each test's outcome and, by the same key, where the report says it lives. `exitedZero` is whether the command
 * that wrote it exited 0, and `finished` whether it ended by itself, not by its time limit or a signal; a result that lacks
 * either, as an earlier tmb's may, counts as no.
 */
export type TestReport = { outcomes: TestOutcomes; origins?: Record<string, TestOrigin>; exitedZero?: boolean; finished?: boolean; interruption?: string };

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
export function parseJunit(xml: string): Required<Omit<TestReport, "exitedZero" | "finished" | "interruption">> {
  const outcomes: TestOutcomes = {};
  const origins: Record<string, TestOrigin> = {};
  const record = (testcase: NonNullable<Frame["testcase"]>): void => {
    outcomes[testcase.key] = worse(outcomes[testcase.key], testcase.outcome);
    const before = origins[testcase.key];
    // A `before` already marked shared equals no origin, so the mark stays.
    origins[testcase.key] = before === undefined || isDeepStrictEqual(before, testcase.origin) ? testcase.origin : { ...testcase.origin, shared: true };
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

/** The files that report a test. */
function reportedFiles(report: TestReport, exists: (file: string) => boolean): Set<string> {
  return new Set(Object.keys(report.outcomes).map((key) => fileOf(report.origins?.[key], exists)).filter((file) => file !== null));
}

/**
 * The tests that passed on `base` whose file exists at the tip yet reports no test at all in the
 * tip's report: a file that crashes on load. A file reporting any test on the tip never yields
 * one, so a test deleted or renamed there is none, nor is a test whose file the branch deleted, or
 * whose file cannot be worked out. Without `fileExistsAtTip`, no file exists.
 */
export function missingTests(tip: TestReport, base: TestReport, fileExistsAtTip: (file: string) => boolean = () => false): string[] {
  const reported = reportedFiles(tip, fileExistsAtTip);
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

/**
 * The highest exit code of a run that ended by itself. A shell that outlives a runner a signal killed exits with 128 plus the
 * signal's number, so a higher code counts as stopped, a runner's own count of failures included.
 */
const OWN_EXIT_CODE_MAX = 128;

/**
 * A suite's run: each test's outcome, or why tmb cannot compare it, with the command's output tail. `inputsChanged` when the
 * inputs its context names were not the same from the call's start to the run's end, so the result counts for that call alone.
 */
export type SuiteRun = (TestReport & { inputsChanged?: true }) | { problem: string };

/**
 * Runs the pr_tests command in `folder` and reads its report there. A command that exits non-zero
 * is fine, since failing tests do that, and the run says so; a report that is missing or does not parse is a problem
 * naming the command's exit and output tail. A report already in the folder is removed first, so
 * an old one is never read as this run's. `onProcesses` gets the processes of the run, as runCheck says.
 */
export async function runTestSuite(prTests: TestSuite, folder: string, timeoutMs: number = PR_TESTS_TIMEOUT_MS, hostVariables: readonly string[] = [], onProcesses?: (processes: readonly ProcessMark[]) => void): Promise<SuiteRun> {
  const report = path.join(folder, prTests.report);
  rmSync(report, { force: true });
  const result = await runCheck(prTests.command, folder, timeoutMs, hostVariables, onProcesses);
  const ran = `\`${prTests.command}\` ${result.exitCode === null ? (result.reason ?? "did not finish") : `exited ${result.exitCode}`}`;
  const tail = result.outputTail.trim() === "" ? "it printed nothing" : `its output ends:\n${result.outputTail}`;
  if (!existsSync(report)) return { problem: `${ran} and wrote no report at ${prTests.report}; ${tail}` };
  try {
    const finished = result.exitCode !== null && result.exitCode <= OWN_EXIT_CODE_MAX;
    const interruption = finished ? {} : { interruption: `${ran} and wrote a report before it stopped; ${tail}` };
    return { ...parseJunit(readFileSync(report, "utf8")), exitedZero: result.exitCode === 0, finished, ...interruption };
  } catch (error) {
    if (!(error instanceof JunitParseError)) throw error;
    return { problem: `${ran}, and its report ${prTests.report} does not parse as JUnit XML (${error.message}); ${tail}` };
  }
}

/** Where the outcomes are kept, under `folder`, tmb's own folder. */
const outcomesFolder = (folder: string): string => path.join(folder, "pr-tests");

// The size of the dependency tree we can verify without reading package contents.
const DEPENDENCY_ENTRIES_MAX = 32_768;
const DEPENDENCY_DEPTH_MAX = 64;

function runContextKey(folder: string): Buffer {
  const file = path.join(outcomesFolder(folder), "context-key");
  mkdirSync(path.dirname(file), { recursive: true });
  try {
    writeFileSync(file, randomBytes(32), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size !== 32 || (process.platform !== "win32" && (stat.mode & 0o077) !== 0)) throw new Error("unusable context key");
  const key = readFileSync(file);
  if (key.length !== 32) throw new Error("incomplete context key");
  return key;
}

/**
 * `reuse` when `scope` names every known input. `allowsChange` for a command that only became readable with package scripts:
 * tmb never looked at a change of its inputs during the run, so one still refuses nothing and only keeps the result from reuse.
 */
export type PrTestRunContext = { scope: string; reuse: boolean; allowsChange?: true };

const prTestProjectScope = (projectDir: string): string => createHash("sha256").update(path.resolve(projectDir)).digest("hex");

/**
 * Private identities for the suites' known local inputs, with one snapshot of their shared dependencies. `commits` are those
 * the suites may run at, the tip and the base: a command that starts a package script or a file of the repo is read there.
 */
export function prTestRunContexts(folder: string, projectDir: string, shared: readonly string[], limitMs: number, hostVariables: readonly string[], suites: readonly (TestSuite | undefined)[], commits: readonly string[] = []): PrTestRunContext[] {
  const project = prTestProjectScope(projectDir);
  const unverified = (): PrTestRunContext => ({ scope: `${project}:unverified:${randomUUID()}`, reuse: false });
  if (suites.length === 0) return [];
  try {
    const key = runContextKey(folder);
    const hash = createHmac("sha256", key);
    const add = (value: unknown) => hash.update(JSON.stringify(value)).update("\0");
    const env = checkEnvironment(hostVariables);
    // "v3" is the version of this gate's own logic: a change to what counts raises it. tmb's program and its bundled versions
    // stay out, as the suite uses neither, so an update of tmb keeps the results.
    add(["v3", realpathSync(projectDir), process.platform, process.arch, limitMs, Object.keys(env).sort().map((name) => [name, env[name]])]);
    const seen = new Set<string>();
    let entries = 0;
    const snapshot = (file: string, depth: number, record: (value: unknown) => void): void => {
      if (++entries > DEPENDENCY_ENTRIES_MAX || depth > DEPENDENCY_DEPTH_MAX) throw new Error("dependency snapshot limit");
      const link = lstatSync(file, { bigint: true });
      if (link.isSymbolicLink()) {
        record([file, readlinkSync(file), String(link.ino), String(link.ctimeNs)]);
      }
      let stat = link;
      if (link.isSymbolicLink()) {
        try {
          stat = statSync(file, { bigint: true });
          record(realpathSync(file));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          record([file, "missing target"]);
          return;
        }
      }
      const inode = `${stat.dev}:${stat.ino}`;
      // A cache made in node_modules changes the folder's own size and times. Its other entries are each recorded below.
      const holdsCaches = depth === 0 && stat.isDirectory() && path.basename(file) === "node_modules";
      if (holdsCaches) record([file, inode, String(stat.mode)]);
      else record([file, inode, String(stat.mode), String(stat.size), String(stat.mtimeNs), String(stat.ctimeNs)]);
      if (stat.isFile()) return;
      if (!stat.isDirectory()) throw new Error("unsupported dependency entry");
      if (seen.has(inode)) return;
      seen.add(inode);
      const directory = opendirSync(file);
      const names: string[] = [];
      try {
        for (let entry = directory.readSync(); entry !== null; entry = directory.readSync()) {
          if (entries + names.length >= DEPENDENCY_ENTRIES_MAX) throw new Error("dependency snapshot limit");
          if (!holdsCaches || !TOOL_CACHE_FOLDERS.has(entry.name)) names.push(entry.name);
        }
      } finally {
        directory.closeSync();
      }
      for (const name of names.sort()) snapshot(path.join(file, name), depth + 1, record);
    };
    for (const name of [...new Set(shared)].sort()) snapshot(path.join(projectDir, name), 0, add);
    if (shared.length > 0) {
      for (const name of LOCKFILES) {
        const file = path.join(projectDir, name);
        const stat = lstatSync(file, { throwIfNoEntry: false });
        if (stat === undefined) add([name, null]);
        else snapshot(file, 0, add);
      }
    }
    const common = hash.digest("hex");
    const dependencyEntries = entries;
    return suites.map((suite) => {
      if (suite === undefined) return { scope: `${project}:${common}`, reuse: true };
      try {
        entries = dependencyEntries;
        const runnerHash = createHmac("sha256", key).update(common);
        const record = (value: unknown) => void runnerHash.update(JSON.stringify(value)).update("\0");
        const allowsChange = readSuitePrograms(suite, projectDir, commits, env.PATH, shared, (file) => snapshot(file, 0, record), record);
        return { scope: `${project}:${runnerHash.digest("hex")}`, reuse: true, ...(allowsChange && { allowsChange }) };
      } catch {
        return unverified();
      }
    });
  } catch {
    return suites.map(unverified);
  }
}

/** An unverified context can be displayed after a fresh run. */
export function prTestRunContext(folder: string, projectDir: string, shared: readonly string[], limitMs: number, hostVariables: readonly string[], suite?: TestSuite, commits: readonly string[] = []): PrTestRunContext {
  return prTestRunContexts(folder, projectDir, shared, limitMs, hostVariables, [suite], commits)[0]!;
}

const retryKey = (suite: TestSuite): string | null => suite.retry === undefined ? null : createHash("sha256").update(suite.retry).digest("hex");

/** The file that keeps the outcomes for a commit, suite and, when supplied, known run inputs. */
function outcomesFile(folder: string, base: string, suite: TestSuite, runContext?: string): string {
  const { command, report } = suite;
  const suiteHash = createHash("sha256").update(JSON.stringify(runContext === undefined ? [command, report] : [command, report, retryKey(suite), runContext])).digest("hex").slice(0, 16);
  return path.join(outcomesFolder(folder), `${base}-${suiteHash}.json`);
}

/** A commit's run, and how many tests passed in it. */
type PassedAt = { commit: string; passed: number };
/** The earlier run, clean on its own, that a run started from; `start` is the one the chain of such runs began with, which started from the base, when that is another. */
export type BuildsOn = PassedAt & { start?: PassedAt };
/** What kept outcomes say when they are a tip's clean result: the suite's command before its commits were filled in, what the run built on, and the tests that passed only in a retry, when one ran. */
type CleanMark = { setting: string; buildsOn: BuildsOn | null; base?: string; flaky?: string[] };
type KeptFile = Required<Omit<TestReport, "finished" | "interruption">> & { commit: string; suite: TestSuite; clean: CleanMark | null; runContext?: string; retry?: string | null };

function readKept(file: string): KeptFile | null {
  try {
    const kept = JSON.parse(readFileSync(file, "utf8")) as { base?: unknown; command?: unknown; report?: unknown; outcomes?: unknown; origins?: unknown; exitedZero?: unknown; clean?: CleanMark; runContext?: string; retry?: unknown };
    if (typeof kept.base !== "string" || typeof kept.command !== "string" || typeof kept.report !== "string" || typeof kept.outcomes !== "object" || kept.outcomes === null) return null;
    // A file kept before origins were recorded has none; the base then runs again.
    if (typeof kept.origins !== "object" || kept.origins === null) return null;
    if (kept.retry !== undefined && kept.retry !== null && typeof kept.retry !== "string") return null;
    return {
      commit: kept.base,
      suite: { command: kept.command, report: kept.report },
      outcomes: kept.outcomes as TestOutcomes,
      origins: kept.origins as Record<string, TestOrigin>,
      exitedZero: kept.exitedZero === true,
      clean: kept.clean ?? null,
      runContext: typeof kept.runContext === "string" ? kept.runContext : undefined,
      retry: kept.retry,
    };
  } catch {
    return null;
  }
}

/** The file kept for the commit `base` and `suite`, its command as it ran, or null when none is kept or it is unreadable. */
function keptFor(folder: string, base: string, suite: TestSuite, runContext?: string): KeptFile | null {
  const kept = readKept(outcomesFile(folder, base, suite, runContext));
  if (kept === null || kept.commit !== base || kept.suite.command !== suite.command || kept.suite.report !== suite.report || kept.runContext !== runContext) return null;
  return runContext !== undefined && kept.retry !== retryKey(suite) ? null : kept;
}

/** The outcomes kept for the commit `base` and `suite`, its command as it ran, or null when none are kept or the file is unreadable. */
export function keptOutcomes(folder: string, base: string, suite: TestSuite, runContext?: string): TestReport | null {
  const kept = keptFor(folder, base, suite, runContext);
  return kept === null ? null : { outcomes: kept.outcomes, origins: kept.origins, exitedZero: kept.exitedZero };
}

/** Keeps the outcomes for the commit `base` and `suite`, its command as it ran; `clean` marks a tip's clean result. Written whole, through a temp file. */
export function keepOutcomes(folder: string, base: string, suite: TestSuite, { outcomes, origins, exitedZero }: TestReport, clean?: CleanMark, runContext?: string): void {
  writeWhole(outcomesFile(folder, base, suite, runContext), { base, command: suite.command, report: suite.report, outcomes, origins: origins ?? {}, exitedZero: exitedZero === true, clean, runContext, retry: retryKey(suite) });
}

/** The names of the files that keep outcomes, whatever their commit and suite. */
function keptFiles(folder: string): string[] {
  const kept = outcomesFolder(folder);
  return existsSync(kept) ? readdirSync(kept).filter((file) => file.endsWith(".json")) : [];
}

/** The results marked clean at `commit` for the setting `suite`, whichever commits their commands named; `files` are those of keptFiles. */
function markedCleanAt(folder: string, files: readonly string[], commit: string, suite: TestSuite, matchesContext: (recorded?: string) => boolean, expectedRetry = retryKey(suite)): (KeptFile & { clean: CleanMark })[] {
  return files
    .filter((file) => file.startsWith(`${commit}-`))
    .map((file) => readKept(path.join(outcomesFolder(folder), file)))
    .filter((kept): kept is KeptFile & { clean: CleanMark } => kept?.commit === commit && kept.clean?.setting === suite.command && kept.suite.report === suite.report && matchesContext(kept.runContext) && (kept.runContext === undefined || kept.retry === expectedRetry));
}

/** The result at `commit` a run can build on: one marked clean whose run was clean on its own, so no failure its base shared is lost from sight. */
function buildableAt(folder: string, files: readonly string[], commit: string, suite: TestSuite, runContext?: string, base?: string, expectedRetry = retryKey(suite)): (KeptFile & { clean: CleanMark }) | undefined {
  return markedCleanAt(folder, files, commit, suite, (recorded) => recorded === runContext, expectedRetry).find((kept) => (base === undefined || kept.clean.base === base) && isCleanAlone(kept, kept.clean.buildsOn));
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
        const { outcomes, report, clean, runContext, retry } = JSON.parse(readFileSync(path.join(outcomesFolder(folder), file), "utf8")) as { outcomes?: unknown; report: string; clean?: CleanMark; runContext?: string; retry?: string | null };
        return typeof outcomes === "object" && outcomes !== null ? [{ outcomes: outcomes as TestOutcomes, report, clean, runContext, retry }] : [];
      } catch {
        return [];
      }
    });
  const ranHere = new Set(results.flatMap(({ outcomes }) => Object.keys(outcomes)));
  const before = results.map(({ report, clean, runContext, retry }) => {
    const older: TestOutcomes = {};
    let next = clean?.buildsOn;
    while (clean && next) {
      const built = buildableAt(folder, files, next.commit, { command: clean.setting, report }, runContext, runContext === undefined ? undefined : clean.base, retry);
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

/** The comparison's result: the regressed tests, `retried` when they failed in a retry too, or why tmb could not compare at which commit. */
export type PrTestsComparison = { regressions: string[]; missing: string[]; retried?: true } | { problem: string; commit: string };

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

/** What a run leaves for the calls that waited for it when its inputs changed: each then runs the suite itself. */
const INPUTS_CHANGED = "the inputs changed during the run, so its result counts for the call that ran it alone";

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
function newestClean(suite: TestSuite, folder: string, earlier: () => readonly string[], runContext?: string, base?: string): BuildsOn | null {
  if (!namesBoth(suite)) return null;
  const files = keptFiles(folder);
  if (files.length === 0) return null;
  for (const commit of earlier()) {
    const built = buildableAt(folder, files, commit, suite, runContext, runContext === undefined ? undefined : base);
    if (built === undefined) continue;
    const { buildsOn } = built.clean;
    const start = buildsOn === null ? undefined : (buildsOn.start ?? { commit: buildsOn.commit, passed: buildsOn.passed });
    return { commit, passed: passedIn(built.outcomes), ...(start && { start }) };
  }
  return null;
}

/** A clean result as the kept outcomes hold it: the command as it ran, how many tests passed at the tip, those that fail there and on the base, and those that fail there and were skipped on the base. `noTest` when the report at the tip held no test, `baseNotRun` when the tip's run was clean on its own, so the base's was not needed. `buildsOn` is the earlier clean result the run started from, null when it started from the base. `flaky`, when a retry ran, holds the tests that failed first and passed then, which `passed` counts. */
export type CleanResult = { command: string; buildsOn: BuildsOn | null; passed: number; noTest: boolean; baseNotRun: boolean; failingOnBoth: string[]; skippedOnBase: string[]; flaky?: string[] };

/** The file under `kind` for one suite of a feature's review at `tip` against `base`: another tip, base, command, report or retry has another. */
function reviewSuiteFile(kind: "accepted" | "refused", folder: string, feature: string, tip: string, base: string, strategy: string, suite: TestSuite): string {
  const key = createHash("sha256").update(JSON.stringify([feature, tip, base, strategy, suite.command, suite.report, retryKey(suite)])).digest("hex");
  return path.join(outcomesFolder(folder), kind, `${key}.json`);
}

export const acceptedPrTestFile = (folder: string, feature: string, tip: string, base: string, strategy: string, suite: TestSuite): string => reviewSuiteFile("accepted", folder, feature, tip, base, strategy, suite);

export function acceptedPrTestResult(file: string): CleanResult | null {
  try {
    const result = JSON.parse(readFileSync(file, "utf8")) as CleanResult | null;
    return result !== null && typeof result.command === "string" && typeof result.passed === "number" && Array.isArray(result.failingOnBoth) && Array.isArray(result.skippedOnBase) ? result : null;
  } catch {
    return null;
  }
}

export const keepAcceptedPrTestResult = (file: string, result: CleanResult): void => writeWhole(file, result);

/** Why a suite's newest comparison refused, and when: the tests that failed, those missing from the tip's report, or the `problem` that left nothing to compare. */
export type PrTestRefusal = { at: string; failed?: string[]; missing?: string[]; problem?: string };

/** Where that reason is kept, beside the accepted results. Only the brief reads it: no gate does. */
export const refusedPrTestFile = (folder: string, feature: string, tip: string, base: string, strategy: string, suite: TestSuite): string => reviewSuiteFile("refused", folder, feature, tip, base, strategy, suite);

export const keepPrTestRefusal = (file: string, refusal: PrTestRefusal): void => writeWhole(file, refusal);

export const dropPrTestRefusal = (file: string): void => rmSync(file, { force: true });

/** The reason kept at `file`, or null when none is kept or it is unreadable. */
export function keptPrTestRefusal(file: string): PrTestRefusal | null {
  try {
    const kept = JSON.parse(readFileSync(file, "utf8")) as PrTestRefusal | null;
    const areNames = (names: unknown) => names === undefined || Array.isArray(names);
    return kept !== null && typeof kept.at === "string" && areNames(kept.failed) && areNames(kept.missing) && (kept.problem === undefined || typeof kept.problem === "string") ? kept : null;
  } catch {
    return null;
  }
}

/** Read the exact unscoped reports for a historical summary in the brief. Only accepted receipts can open a review. */
export function keptHistoricalPrTestResult(suite: TestSuite, tip: string, base: string, folder: string, fileExistsAtTip?: (file: string) => boolean): { result: CleanResult; retryUnknown: boolean } | null {
  const named = suiteFor(suite, tip, base);
  const retry = retryKey(suite);
  const atTip = keptFor(folder, tip, named);
  if (atTip === null || (atTip.retry !== undefined && atTip.retry !== retry)) return null;
  const { clean } = atTip;
  if (clean !== null && (clean.setting !== suite.command || clean.buildsOn !== null || (clean.base !== undefined && clean.base !== base))) return null;
  let atBase: KeptFile | null = null;
  if (!isCleanAlone(atTip, null)) {
    atBase = keptFor(folder, base, named);
    if (atBase === null || (atBase.retry !== undefined && atBase.retry !== retry) || !isClean(comparedReports(atTip, atBase, fileExistsAtTip))) return null;
  }
  return {
    result: summarizeCleanResult(named, atTip, null, clean?.flaky, atBase),
    retryUnknown: atTip.retry === undefined || (atBase !== null && atBase.retry === undefined),
  };
}

/** The clean result kept in `folder` for `tip` compared with `base`, whichever commit its run started from, or null when the tip was not run or, unless its run is clean on its own, the base was not, the two were not compared yet or something regressed. Runs nothing. */
export function keptCleanResult(suite: TestSuite, tip: string, base: string, folder: string, fileExistsAtTip?: (file: string) => boolean, runContext?: string): CleanResult | null {
  const named = suiteFor(suite, tip, base);
  const atTip = keptFor(folder, tip, named, runContext);
  const fromBase = atTip === null ? null : cleanResultOf(named, atTip, null, atTip.clean?.flaky, base, folder, fileExistsAtTip, runContext);
  if (fromBase !== null) return fromBase;
  const matchesContext = (recorded?: string) => recorded === runContext;
  for (const { suite: ran, clean, runContext: recordedContext, ...report } of markedCleanAt(folder, keptFiles(folder), tip, suite, matchesContext)) {
    if (clean.buildsOn === null && ran.command !== named.command) continue;
    if (clean.buildsOn !== null && (!namesBoth(suite) || (recordedContext !== undefined && clean.base !== base) || !isCleanAlone(report, clean.buildsOn))) continue;
    const result = cleanResultOf({ ...ran, retry: suite.retry }, report, clean.buildsOn, clean.flaky, base, folder, fileExistsAtTip, recordedContext);
    if (result !== null) return result;
  }
  return null;
}

/** The clean result that the outcomes `atTip` of `named`, a command as it ran, give beside those kept for `base`, or null when they give none. */
function cleanResultOf(named: TestSuite, atTip: TestReport, buildsOn: BuildsOn | null, flaky: string[] | undefined, base: string, folder: string, fileExistsAtTip?: (file: string) => boolean, runContext?: string): CleanResult | null {
  const baseNotRun = isCleanAlone(atTip, buildsOn);
  const atBase = baseNotRun ? null : keptOutcomes(folder, base, named, runContext);
  if (!baseNotRun && (atBase === null || !isClean(comparedReports(atTip, atBase, fileExistsAtTip)))) return null;
  return summarizeCleanResult(named, atTip, buildsOn, flaky, atBase);
}

function summarizeCleanResult(named: TestSuite, atTip: TestReport, buildsOn: BuildsOn | null, flaky: string[] | undefined, atBase: TestReport | null): CleanResult {
  const outcomes = Object.entries(atTip.outcomes);
  const failingAnd = (onBase: TestOutcome) => outcomes.filter(([key, outcome]) => outcome === "failed" && atBase?.outcomes[key] === onBase).map(([key]) => key);
  return {
    command: named.command,
    buildsOn,
    passed: passedIn(atTip.outcomes),
    noTest: outcomes.length === 0,
    baseNotRun: atBase === null,
    failingOnBoth: failingAnd("failed"),
    skippedOnBase: failingAnd("skipped"),
    ...(flaky && { flaky }),
  };
}

const failedIn = (outcomes: TestOutcomes): string[] => Object.keys(outcomes).filter((key) => outcomes[key] === "failed");

/** The longest retry command tmb runs: Linux gives one shell command 128 KiB. */
const RETRY_COMMAND_BYTES_MAX = 100_000;
/** The largest share of the first run's test files that a retry runs again: past it, a retry costs more than it saves. */
const RETRY_FILES_SHARE_MAX = 0.5;

/** `retry` with `files` in place of its `{files}`, each quoted for the shell. */
const retryOf = (retry: string, files: readonly string[]): string => retry.split(FILES_IN_RETRY).join(files.map((file) => `'${file.replaceAll("'", `'\\''`)}'`).join(" "));

/** The file of each of `keys`, or null when one has no file that exists at the tip, or may be a test of another file too. */
function filesOfTests(keys: readonly string[], origins: Record<string, TestOrigin>, existsAtTip: (file: string) => boolean): Map<string, string> | null {
  const files = new Map<string, string>();
  for (const key of keys) {
    const file = origins[key]?.shared ? null : fileOf(origins[key], existsAtTip);
    if (file === null || !existsAtTip(file)) return null;
    files.set(key, file);
  }
  return files;
}

/** Runs a retry of `files` at one of the two commits; null when it settles nothing. */
type RunFiles = (at: "tip" | "base", files: string[]) => Promise<TestOutcomes | null>;

/** A retry's outcomes, or null when it settles nothing: no report, a run that was stopped, or a non-zero exit with no failed test, as when a file crashed on load. */
const settledBy = (ran: SuiteRun): TestOutcomes | null => ("problem" in ran || ran.finished !== true || (ran.exitedZero !== true && failedIn(ran.outcomes).length === 0) ? null : ran.outcomes);

/**
 * Runs the files of the tests that failed in `first`, the run at the tip, again there. Gives the tip's report with what the
 * second run changed, and the tests that passed only then; null whenever it cannot tell, so that `first` stands. A failed test
 * passes only when the second run says so, and a test that failed only in the second run fails.
 */
async function retryAtTip(first: TestReport, existsAtTip: (file: string) => boolean, runFiles: RunFiles): Promise<{ atTip: TestReport; flaky: string[] } | null> {
  const failed = failedIn(first.outcomes);
  if (first.finished !== true || failed.length === 0) return null;
  const files = new Set(filesOfTests(failed, first.origins ?? {}, existsAtTip)?.values());
  if (files.size === 0 || files.size > reportedFiles(first, existsAtTip).size * RETRY_FILES_SHARE_MAX) return null;
  const second = await runFiles("tip", [...files]);
  if (second === null) return null;
  const failedAgain = failedIn(second);
  // A failure the first run did not report, such as a file that does not load without a setup step, may hide a test it did.
  if (failedAgain.some((key) => first.outcomes[key] === undefined)) return null;
  const flaky = failed.filter((key) => second[key] === "passed");
  const outcomes: TestOutcomes = { ...first.outcomes };
  for (const key of flaky) outcomes[key] = "passed";
  for (const key of failedAgain) outcomes[key] = "failed";
  return { atTip: { ...first, outcomes, exitedZero: failedIn(outcomes).length === 0 }, flaky };
}

/** Runs the files of the tests failing in `atTip` at the base, and gives those that pass there or do not exist there; none when it cannot tell. */
async function regressedAlone(atTip: TestReport, existsAt: { tip: (file: string) => boolean; base: (file: string) => boolean }, runFiles: RunFiles): Promise<string[]> {
  const files = filesOfTests(failedIn(atTip.outcomes), atTip.origins ?? {}, existsAt.tip);
  if (files === null) return [];
  const filesAtBase = [...new Set(files.values())].filter(existsAt.base);
  const atBase = filesAtBase.length === 0 ? {} : await runFiles("base", filesAtBase);
  if (atBase === null) return [];
  // A test of a file the base lacks is new, whatever other test there has its name.
  return testRegressions(atTip.outcomes, Object.fromEntries(Object.entries(atBase).filter(([key]) => !files.has(key) || existsAt.base(files.get(key)!))));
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
 * decides. For a suite with a `retry`, the failed tests' files alone run again at the tip, as retryAtTip says. With none
 * failing any more the tip is clean. Else, unless the base's outcomes are kept already, they run at the base too, where one
 * that passes or is absent refuses. Everything else is compared with the base's whole run. A run that another call has going is waited for, `limitMs` at most, the limit of one run, once it has a place.
 * From a run whose inputs changed on, the call shares and keeps nothing under its context, as with a command tmb cannot read.
 */
export async function comparePrTests(
  suite: TestSuite,
  tip: string,
  base: string,
  folder: string,
  runAt: (commit: string, suite: TestSuite, onWait: OnWait) => Promise<SuiteRun>,
  fileExistsAtTip?: (file: string) => boolean,
  limitMs: number = PR_TESTS_TIMEOUT_MS,
  earlier: () => readonly string[] = () => [],
  fileExistsAtBase?: (file: string) => boolean,
  context?: PrTestRunContext,
  accept?: (result: CleanResult) => void,
): Promise<PrTestsComparison> {
  const shares = context?.reuse ?? true;
  let runContext = context?.scope;
  let reuse = shares;
  const leaveContext = () => {
    if (reuse) runContext = `${runContext ?? ""}:changed:${randomUUID()}`;
    reuse = false;
  };
  const runToCompletion = async (commit: string, named: TestSuite, onWait: OnWait): Promise<SuiteRun> => {
    const result = await runAt(commit, named, onWait);
    if (!("problem" in result) && result.inputsChanged) leaveContext();
    return context !== undefined && !("problem" in result) && result.finished === false
      ? { problem: result.interruption ?? `\`${named.command}\` stopped before it finished` }
      : result;
  };
  const runScoped = async (file: string, keepUncompared: boolean, kept: () => TestReport | null, run: (onWait: OnWait) => Promise<SuiteRun>): Promise<SuiteRun> => {
    const unshared = () => run(() => {});
    if (!reuse) return unshared();
    let own: SuiteRun | undefined;
    const shared = await runOnce<TestReport>(file, limitMs, keepUncompared, kept, async (onWait) => {
      own = await run(onWait);
      return reuse ? own : { problem: INPUTS_CHANGED };
    });
    if (own !== undefined) return own;
    if (!("problem" in shared) || shared.problem !== INPUTS_CHANGED) return shared;
    leaveContext();
    return unshared();
  };
  const keptClean = () => reuse ? keptCleanResult(suite, tip, base, folder, fileExistsAtTip, runContext) : null;
  const acceptKept = () => {
    const clean = keptClean();
    if (clean === null) return false;
    accept?.(clean);
    return true;
  };
  if (acceptKept()) return { regressions: [], missing: [] };
  const compareFrom = async (buildsOn: BuildsOn | null): Promise<PrTestsComparison> => {
    const prTests = suiteFor(suite, tip, buildsOn?.commit ?? base);
    const keepClean = (atTip: TestReport, flaky: string[] | undefined, atBase: TestReport | null) => {
      keepOutcomes(folder, tip, prTests, atTip, { setting: suite.command, buildsOn, base, flaky }, runContext);
      accept?.(summarizeCleanResult(prTests, atTip, buildsOn, flaky, atBase));
    };
    const tipFile = outcomesFile(folder, tip, prTests, runContext);
    const keptAtTip = () => uncomparedRun<TestReport>(tipFile) ?? (keptClean() !== null ? keptOutcomes(folder, tip, prTests, runContext) : null);
    const first = await runScoped(tipFile, true, keptAtTip, (onWait) => runToCompletion(tip, prTests, onWait));
    if ("problem" in first) return { problem: first.problem, commit: tip };
    const { retry } = suite;
    // Another call kept it clean while this one waited: what its retry found stays as it is.
    if (retry !== undefined && acceptKept()) return { regressions: [], missing: [] };
    const runFiles: RunFiles = async (at, files) => {
      const again: TestSuite = { command: retryOf(suiteFor({ ...suite, command: retry! }, tip, buildsOn?.commit ?? base).command, files), report: suite.report };
      if (Buffer.byteLength(again.command) > RETRY_COMMAND_BYTES_MAX) return null;
      const commit = at === "tip" ? tip : base;
      return settledBy(await runScoped(outcomesFile(folder, commit, again, runContext), false, () => null, (onWait) => runToCompletion(commit, again, onWait)));
    };
    // cmd.exe does not read the quotes around the file names.
    const canRetry = retry !== undefined && process.platform !== "win32" && fileExistsAtTip !== undefined && fileExistsAtBase !== undefined;
    const retried = canRetry ? await retryAtTip(first, fileExistsAtTip, runFiles) : null;
    const atTip = retried?.atTip ?? first;
    // The earlier result this run started from is of the inputs before the change, so only the run from the base decides.
    if (shares && !reuse && buildsOn !== null) {
      markCompared(tipFile);
      return compareFrom(null);
    }
    if (isCleanAlone(atTip, buildsOn)) {
      keepClean(atTip, retried?.flaky, null);
      if (shares) markCompared(tipFile);
      return { regressions: [], missing: [] };
    }
    const keptAtBase = () => !reuse ? null : keptOutcomes(folder, base, prTests, runContext);
    if (canRetry && retried !== null && keptAtBase() === null) {
      const regressions = await regressedAlone(atTip, { tip: fileExistsAtTip, base: fileExistsAtBase }, runFiles);
      if (regressions.length > 0) {
        if (shares) markCompared(tipFile);
        return { regressions, missing: [], retried: true };
      }
    }
    const atBase = await runScoped(outcomesFile(folder, base, prTests, runContext), false, keptAtBase, async (onWait) => {
      const ran = await runToCompletion(base, prTests, onWait);
      if (!("problem" in ran)) keepOutcomes(folder, base, prTests, ran, undefined, runContext);
      return ran;
    });
    if ("problem" in atBase) {
      // The shorter run's files may not all be at the base, so the run from there decides.
      const decided = retry !== undefined && buildsOn !== null ? await compareFrom(null) : { problem: atBase.problem, commit: base };
      if (shares) markCompared(tipFile);
      return decided;
    }
    // Another call may have run this commit as its own tip, which keeps nothing before it compared.
    if (reuse && keptAtBase() === null) keepOutcomes(folder, base, prTests, atBase, undefined, runContext);
    const compared = comparedReports(atTip, atBase, fileExistsAtTip);
    // The base cannot show every test the shorter run lost, such as one a file absent there picks. The tip's outcomes wait
    // until the run from the base ends, for a later call should this one die.
    const decided = isClean(compared) && buildsOn !== null ? await compareFrom(null) : retried !== null && compared.regressions.length > 0 ? { ...compared, retried: true as const } : compared;
    if (isClean(compared) && buildsOn === null) keepClean(atTip, retried?.flaky, atBase);
    if (shares) markCompared(tipFile);
    return decided;
  };
  return compareFrom(reuse ? newestClean(suite, folder, earlier, runContext, base) : null);
}

/** The regressed tests as a refusal names them: up to REGRESSIONS_NAMED, then how many more. */
export function regressionsText(regressions: readonly string[]): string {
  const named = regressions.slice(0, REGRESSIONS_NAMED).map((key) => `"${key}"`);
  const more = regressions.length - named.length;
  return `${named.join(", ")}${more > 0 ? `, and ${more} more` : ""}`;
}

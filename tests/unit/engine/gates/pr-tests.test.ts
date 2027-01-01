// The pull request's test gate: a JUnit XML report read per test, as bun, jest, vitest and pytest
// write it; the regressions from the base to the tip; the base's outcomes kept per base commit and
// command; and a suite run whose report is missing or unreadable.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CHECK_TIMEOUT_MS, comparePrTests, JunitParseError, keptCleanResult, keptHistoricalPrTestResult, keptOutcomesAt, missingTests, outcomesOfNames, parseJunit, PR_TESTS_TIMEOUT_MS, prTestRunContext, regressionsText, runChecks, runTestSuite, type SuiteRun, type TestOutcome, type TestOutcomes, type TestReport, testRegressions } from "../../../../src/engine/gates/index.ts";
import { keepOutcomes, keptOutcomes } from "../../../../src/engine/gates/pr-tests.ts";
import type { TestSuite } from "../../../../src/engine/workspace/index.ts";
import { git } from "../../../lib/git.ts";

setDefaultTimeout(30_000);

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "tmb-pr-tests-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe("runChecks", () => {
  test("runs each exact command once in first-occurrence order, independently for each run", async () => {
    const first = "echo first>>ran.log";
    const second = "echo second>>ran.log";
    const commands = [first, second, first];
    for (let run = 0; run < 2; run++) {
      const results = await runChecks(commands, folder);
      expect(results.map(({ command, status }) => [command, status])).toEqual([[first, "passed"], [second, "passed"]]);
    }
    expect(readFileSync(path.join(folder, "ran.log"), "utf8").trim().split(/\r?\n/)).toEqual(["first", "second", "first", "second"]);
  });

  test("keeps the first failure and records each subsequent unique command as not run", async () => {
    const first = "echo first>>ran.log";
    const failed = "echo failure evidence && exit 7";
    const skipped = "echo skipped>>ran.log";
    const results = await runChecks([first, first, failed, failed, skipped, skipped], folder);
    expect(results).toHaveLength(3);
    expect(results[0]).toMatchObject({ command: first, status: "passed" });
    expect(results[1]).toMatchObject({ command: failed, status: "failed", exitCode: 7 });
    expect(results[1]?.outputTail).toContain("failure evidence");
    expect(results[2]).toMatchObject({ command: skipped, status: "not_run", reason: `not run: \`${failed}\` did not pass` });
    expect(readFileSync(path.join(folder, "ran.log"), "utf8").trim()).toBe("first");
  });
});

/** A report as bun writes it: a suite per file, nested suites per describe, entities in names. */
const BUN_REPORT = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="4" failures="1" skipped="1">
  <testsuite name="a.test.ts" file="a.test.ts" tests="4">
    <testsuite name="outer" file="a.test.ts" line="2">
      <testsuite name="inner &amp; &lt;x&gt;" file="a.test.ts" line="2">
        <testcase name="ok &quot;q&quot;" classname="inner &amp; &lt;x&gt; &gt; outer" time="0.000005" file="a.test.ts" line="2" assertions="0" />
        <testcase name="bad" classname="inner &amp; &lt;x&gt; &gt; outer" time="0.002501" file="a.test.ts" line="2" assertions="1">
          <failure type="AssertionError" message="expect(received).toBe(expected)&#10;">AssertionError: expect(received)&#10;</failure>
        </testcase>
      </testsuite>
      <testcase name="sk" classname="outer" time="0" file="a.test.ts" line="2" assertions="0">
        <skipped />
      </testcase>
    </testsuite>
    <testcase name="top" classname="" time="0.000004" file="a.test.ts" line="3" assertions="0" />
  </testsuite>
</testsuites>
`;

/** A report as pytest writes it: one testsuite root, the class in classname, an error child. */
const PYTEST_REPORT = `<?xml version="1.0" encoding="utf-8"?><testsuites><testsuite name="pytest" errors="1" failures="0" skipped="1" tests="3"><testcase classname="tests.test_a.TestA" name="test_ok" time="0.001" /><testcase classname="tests.test_a" name="test_err" time="0.001"><error message="fixture failed">E   boom</error></testcase><testcase classname="tests.test_a" name="test_skip" time="0.000"><skipped type="pytest.skip" message="later">skipped</skipped></testcase></testsuite></testsuites>`;

/** A report as jest-junit writes it: a testsuite root of its own, with CDATA in a failure. */
const JEST_REPORT = `<?xml version="1.0" encoding="UTF-8"?>
<!-- jest-junit -->
<testsuite name="math" tests="2" failures="1">
  <testcase classname="math adds" name="math adds" time="0.002"></testcase>
  <testcase classname="math divides" name="math divides" time="0.001"><failure><![CDATA[Error: <expected> 2]]></failure></testcase>
</testsuite>`;

describe("parseJunit", () => {
  test("reads bun's report: nested suites key each test, its classname left out as it repeats them, failure, skipped and entities read", () => {
    expect(parseJunit(BUN_REPORT).outcomes).toEqual({
      'a.test.ts > outer > inner & <x> > ok "q"': "passed",
      "a.test.ts > outer > inner & <x> > bad": "failed",
      "a.test.ts > outer > sk": "skipped",
      "a.test.ts > top": "passed",
    });
  });

  test("reads pytest's report: an error counts as failed", () => {
    expect(parseJunit(PYTEST_REPORT).outcomes).toEqual({
      "pytest > tests.test_a.TestA > test_ok": "passed",
      "pytest > tests.test_a > test_err": "failed",
      "pytest > tests.test_a > test_skip": "skipped",
    });
  });

  test("reads jest's report, a testsuite root with comments and CDATA", () => {
    expect(parseJunit(JEST_REPORT).outcomes).toEqual({ "math > math adds > math adds": "passed", "math > math divides > math divides": "failed" });
  });

  test("an empty suite reads as no tests", () => {
    expect(parseJunit('<?xml version="1.0"?><testsuites name="none"/>').outcomes).toEqual({});
  });

  test("a test reported twice fails when either run failed", () => {
    const twice = `<testsuite name="s"><testcase name="t"/><testcase name="t"><failure/></testcase></testsuite>`;
    expect(parseJunit(twice).outcomes).toEqual({ "s > t": "failed" });
  });

  test("refuses what is not a JUnit report: an empty text, another root, an unclosed or mismatched tag", () => {
    for (const [text, says] of [
      ["", "no <testsuites> or <testsuite> element"],
      ["<html><body/></html>", "the root element is <html>"],
      ['<testsuites><testsuite name="s">', "is never closed"],
      ["<testsuites><testsuite></testcase></testsuites>", "closes <testsuite>"],
      ["<testsuites><testcase name=x/></testsuites>", "a malformed tag"],
      ["not xml at all", "text outside the root element"],
    ] as const) {
      expect(() => parseJunit(text)).toThrow(JunitParseError);
      expect(() => parseJunit(text)).toThrow(says);
    }
  });
});

describe("testRegressions", () => {
  const base: TestOutcomes = { kept: "passed", broken: "passed", "always broken": "failed", skippedBefore: "skipped" };

  test("a test failing on the tip that passed on the base, or is new, regresses; one failing on both, or skipped, does not", () => {
    const tip: TestOutcomes = { kept: "passed", broken: "failed", "always broken": "failed", skippedBefore: "failed", fresh: "failed", "fresh skip": "skipped" };
    expect(testRegressions(tip, base)).toEqual(["broken", "fresh"]);
  });

  test("a tip with nothing failing has no regression", () => {
    expect(testRegressions({ kept: "passed", broken: "skipped" }, base)).toEqual([]);
  });

  test("the refusal names up to 20, then counts the rest", () => {
    const many = Array.from({ length: 23 }, (_, i) => `t${i}`);
    const text = regressionsText(many);
    expect(text).toContain('"t19"');
    expect(text).not.toContain('"t20"');
    expect(text).toEndWith(", and 3 more");
    expect(regressionsText(["only"])).toBe('"only"');
  });
});

describe("missingTests", () => {
  const bun = (...tests: Array<[string, TestOutcome]>): TestReport => ({
    outcomes: Object.fromEntries(tests.map(([key, outcome]) => [key, outcome])),
    origins: Object.fromEntries(tests.map(([key]) => [key, { suite: key.split(" > ")[0]! }])),
  });
  const pytest = (...tests: Array<[string, string]>): TestReport => ({
    outcomes: Object.fromEntries(tests.map(([key]) => [key, "passed" as const])),
    origins: Object.fromEntries(tests.map(([key, classname]) => [key, { classname, suite: "pytest" }])),
  });
  const base = bun(["crash.test.ts > y", "passed"], ["crash.test.ts > z", "skipped"], ["gone.test.ts > x", "passed"], ["a.test.ts > one", "passed"], ["a.test.ts > two", "passed"]);

  test("a file on the tip that reports no test, though its tests passed on the base, yields them as missing", () => {
    const tip = bun(["a.test.ts > one", "passed"]);
    expect(missingTests(tip, base, (file) => file === "crash.test.ts" || file === "a.test.ts")).toEqual(["crash.test.ts > y"]);
  });

  test("a bun test deleted or renamed in a file that still reports tests is not missing", () => {
    const tip = bun(["a.test.ts > renamed", "passed"]);
    expect(missingTests(tip, base, (file) => file === "a.test.ts")).toEqual([]);
  });

  test("a bun test whose file the branch deleted is not missing", () => {
    expect(missingTests(bun(["a.test.ts > one", "passed"]), base, (file) => file === "a.test.ts")).toEqual([]);
  });

  test("a pytest test's file comes from its classname when that path exists at the tip", () => {
    const pyBase = pytest(["test_a", "tests.test_x.TestY"], ["test_b", "tests.test_gone.TestZ"], ["test_c", "tests.test_other"]);
    const tip = pytest(["test_c", "tests.test_other"]);
    expect(missingTests(tip, pyBase, (file) => file === "tests/test_x.py" || file === "tests/test_other.py")).toEqual(["test_a"]);
  });

  test("a pytest test whose file the branch deleted is not missing, though every report's suite is named pytest", () => {
    const pyBase = pytest(["test_a", "tests.test_x.TestY"]);
    expect(missingTests({ outcomes: {}, origins: {} }, pyBase, () => false)).toEqual([]);
  });

  test("the testcase's file attribute wins, and a test whose file cannot be worked out is never missing", () => {
    const withFile: TestReport = { outcomes: { t: "passed" }, origins: { t: { file: "src/t.py", classname: "x.y", suite: "pytest" } } };
    expect(missingTests({ outcomes: {}, origins: {} }, withFile, (file) => file === "src/t.py")).toEqual(["t"]);
    expect(missingTests({ outcomes: {}, origins: {} }, { outcomes: { t: "passed" } }, () => true)).toEqual([]);
  });

  test("a parsed bun report and a parsed pytest report carry the origins the rule reads", () => {
    expect(parseJunit('<testsuites><testsuite name="a.test.ts"><testsuite name="d"><testcase name="t" classname="d"/></testsuite></testsuite></testsuites>').origins).toEqual({ "a.test.ts > d > t": { classname: "d", suite: "a.test.ts" } });
    expect(parseJunit('<testsuites><testsuite name="pytest"><testcase classname="tests.test_x.TestY" name="test_a" file="tests/test_x.py"/></testsuite></testsuites>').origins).toEqual({ "pytest > tests.test_x.TestY > test_a": { file: "tests/test_x.py", classname: "tests.test_x.TestY", suite: "pytest" } });
  });

  test("comparePrTests returns the missing tests, and a base kept without origins runs again", async () => {
    const run = async (commit: string): Promise<SuiteRun> => (commit === "tip" ? { outcomes: {}, origins: {} } : bun(["crash.test.ts > y", "passed"], ["gone.test.ts > x", "passed"]));
    expect(await comparePrTests({ command: "c", report: "r" }, "tip", "base", folder, run, (file) => file === "crash.test.ts")).toEqual({ regressions: [], missing: ["crash.test.ts > y"] });
  });
});

describe("comparePrTests", () => {
  const PR_TESTS = { command: "bun test --reporter=junit --reporter-outfile=out.xml", report: "out.xml" };

  /** A runner that answers from `outcomes` by commit and logs each commit it runs at. */
  function runner(outcomes: Record<string, SuiteRun>) {
    const ran: string[] = [];
    return { ran, runAt: async (commit: string) => (ran.push(commit), outcomes[commit]!) };
  }

  test("runs the tip and the base, keeps the base's outcomes, and a second compare at that base runs only the tip", async () => {
    const first = runner({ tip1: { outcomes: { a: "failed", b: "failed" } }, base: { outcomes: { a: "passed", b: "failed" } } });
    expect(await comparePrTests(PR_TESTS, "tip1", "base", folder, first.runAt)).toEqual({ regressions: ["a"], missing: [] });
    expect(first.ran).toEqual(["tip1", "base"]);

    const second = runner({ tip2: { outcomes: { a: "passed", b: "failed" } } });
    expect(await comparePrTests(PR_TESTS, "tip2", "base", folder, second.runAt)).toEqual({ regressions: [], missing: [] });
    expect(second.ran).toEqual(["tip2"]);
  });

  test("another command, another report, or another base commit, runs the base again", async () => {
    const outcomes = { tip: { outcomes: { a: "passed" } }, base: { outcomes: { a: "passed" } }, other: { outcomes: { a: "passed" } } } satisfies Record<string, SuiteRun>;
    await comparePrTests(PR_TESTS, "tip", "base", folder, runner(outcomes).runAt);
    const otherCommand = runner(outcomes);
    await comparePrTests({ ...PR_TESTS, command: "bun test --reporter=junit --reporter-outfile=out.xml tests" }, "tip", "base", folder, otherCommand.runAt);
    expect(otherCommand.ran).toEqual(["tip", "base"]);
    const otherReport = runner(outcomes);
    await comparePrTests({ ...PR_TESTS, report: "b.xml" }, "tip", "base", folder, otherReport.runAt);
    expect(otherReport.ran).toEqual(["tip", "base"]);
    const otherBase = runner(outcomes);
    await comparePrTests(PR_TESTS, "tip", "other", folder, otherBase.runAt);
    expect(otherBase.ran).toEqual(["tip", "other"]);
  });

  test("reuses clean outcomes only with the same known run inputs", async () => {
    mkdirSync(path.join(folder, "deps"));
    const dependency = path.join(folder, "deps", "nested");
    writeFileSync(dependency, "before");
    const environmentKey = "TMB_TEST_PR_ENVIRONMENT";
    const before = process.env[environmentKey];
    const compare = async (tip = "tip", suite: TestSuite = PR_TESTS, dir = folder, excluded: string[] = []) => {
      const run = runner({ [tip]: { outcomes: { a: "passed" }, exitedZero: true } });
      const runContext = prTestRunContext(folder, dir, ["deps"], 30_000, excluded);
      expect(runContext.reuse).toBe(true);
      expect(await comparePrTests(suite, tip, "base", folder, run.runAt, undefined, 30_000, undefined, undefined, runContext)).toEqual({ regressions: [], missing: [] });
      return run.ran;
    };
    try {
      process.env[environmentKey] = "environment-secret-before";
      expect(await compare()).toEqual(["tip"]);
      expect(await compare()).toEqual([]);
      process.env[environmentKey] = "environment-secret-after";
      expect(await compare()).toEqual(["tip"]);
      writeFileSync(dependency, "after");
      expect(await compare()).toEqual(["tip"]);
      expect(await compare()).toEqual([]);
      writeFileSync(path.join(folder, "bun.lock"), "source lockfile");
      expect(await compare()).toEqual(["tip"]);
      expect(await compare("other-tip")).toEqual(["other-tip"]);
      expect(await compare("tip", { ...PR_TESTS, report: "other.xml" })).toEqual(["tip"]);
      expect(await compare("tip", { ...PR_TESTS, command: "other command" })).toEqual(["tip"]);
      expect(await compare("tip", { ...PR_TESTS, retry: "retry {files}" })).toEqual(["tip"]);
      expect(await compare("tip", PR_TESTS, folder, [environmentKey])).toEqual(["tip"]);
      process.env[environmentKey] = "environment-secret-excluded";
      expect(await compare("tip", PR_TESTS, folder, [environmentKey])).toEqual([]);
      const otherRepo = path.join(folder, "other-repo");
      mkdirSync(path.join(otherRepo, "deps"), { recursive: true });
      expect(await compare("tip", PR_TESTS, otherRepo)).toEqual(["tip"]);
      const evidence = path.join(folder, "pr-tests");
      for (const name of readdirSync(evidence)) {
        expect(name).not.toContain("environment-secret");
        expect(readFileSync(path.join(evidence, name), "utf8")).not.toContain("environment-secret");
      }
    } finally {
      if (before === undefined) delete process.env[environmentKey];
      else process.env[environmentKey] = before;
    }
  });

  test.skipIf(process.platform === "win32")("tracks the PATH runner, retry runner, and a dangling dependency target", async () => {
    const bin = path.join(folder, "bin");
    const deps = path.join(folder, "deps");
    mkdirSync(bin);
    mkdirSync(deps);
    const runnerPath = path.join(bin, "suite-runner");
    const retryPath = path.join(bin, "retry-runner");
    const successful = Bun.which("true")!;
    const unsuccessful = Bun.which("false")!;
    symlinkSync(successful, runnerPath);
    symlinkSync(successful, retryPath);
    writeFileSync(path.join(folder, "results.xml"), '<testsuite name="s"><testcase name="t"/></testsuite>');
    const missing = path.join(folder, "missing");
    const link = path.join(deps, "link");
    symlinkSync(missing, link);
    const originalPath = process.env.PATH;
    process.env.PATH = [bin, originalPath].join(path.delimiter);
    try {
      const suite = { command: "cp results.xml out.xml; suite-runner", report: "out.xml", retry: "retry-runner {files}" };
      const snapshot = () => prTestRunContext(folder, folder, ["deps"], 30_000, [], suite);
      const initial = snapshot();
      expect(initial.reuse).toBe(true);
      expect(snapshot()).toEqual(initial);
      for (const command of [`PATH="${bin}" suite-runner`, "cd /tmp; suite-runner", '"$DYNAMIC_RUNNER"', "suite-runner; n=0; while [ ! -e go ] && [ $n -lt 200 ]; do sleep 0.1; n=$((n+1)); done"]) {
        expect(prTestRunContext(folder, folder, ["deps"], 30_000, [], { ...suite, command }).reuse).toBe(false);
      }
      const ran: string[] = [];
      const compare = () => comparePrTests(suite, "tip", "base", folder, async (commit, named) => {
        ran.push(commit);
        return runTestSuite(named, folder);
      }, undefined, undefined, undefined, undefined, snapshot());
      expect(await compare()).toMatchObject({ regressions: [] });
      await compare();
      expect(ran).toEqual(["tip"]);
      rmSync(runnerPath);
      symlinkSync(unsuccessful, runnerPath);
      const changed = snapshot();
      expect(changed.scope).not.toBe(initial.scope);
      await compare();
      expect(ran).toEqual(["tip", "tip", "base"]);
      rmSync(retryPath);
      symlinkSync(unsuccessful, retryPath);
      const retried = snapshot();
      expect(retried.scope).not.toBe(changed.scope);
      writeFileSync(missing, "now present");
      const present = snapshot();
      expect(present.scope).not.toBe(retried.scope);
      rmSync(link);
      symlinkSync(path.join(folder, "another-missing"), link);
      expect(snapshot().scope).not.toBe(present.scope);
      expect(snapshot().reuse).toBe(true);
    } finally {
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
    }
  });

  for (const { label, command, wrapper } of [
    { label: "a Bun package script", command: "bun run test", wrapper: "" },
    { label: "an executable shell wrapper", command: "suite-wrapper", wrapper: "#!/bin/sh\nsuite-delegate\n" },
    { label: "a shell wrapper without a shebang", command: "suite-wrapper", wrapper: "suite-delegate\n" },
  ]) {
    test.skipIf(process.platform === "win32")(`reruns ${label} after its delegated PATH runner changes`, async () => {
      const bin = path.join(folder, "bin");
      mkdirSync(bin);
      const runnerPath = path.join(bin, "suite-delegate");
      writeFileSync(path.join(bin, "suite-wrapper"), wrapper, { mode: 0o755 });
      symlinkSync(process.execPath, path.join(bin, "bun"));
      const atTip = path.join(folder, "tip");
      const atBase = path.join(folder, "base");
      for (const dir of [atTip, atBase]) {
        mkdirSync(dir);
        writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { test: "suite-delegate" } }));
      }
      writeFileSync(path.join(atTip, "tip-marker"), "");
      const passing = `printf '<testsuite name="s"><testcase name="t"/></testsuite>' > out.xml`;
      const failing = `printf '<testsuite name="s"><testcase name="t"><failure/></testcase></testsuite>' > out.xml`;
      writeFileSync(runnerPath, `#!/bin/sh\n${passing}\n`, { mode: 0o755 });

      const originalPath = process.env.PATH;
      process.env.PATH = [bin, originalPath].join(path.delimiter);
      try {
        const suite = { command, report: "out.xml" };
        const ran: string[] = [];
        const compare = () => comparePrTests(suite, "tip", "base", folder, async (commit, named) => {
          ran.push(commit);
          return runTestSuite(named, commit === "tip" ? atTip : atBase);
        }, undefined, undefined, undefined, undefined, prTestRunContext(folder, folder, [], 30_000, [], suite));

        expect(await compare()).toMatchObject({ regressions: [] });
        writeFileSync(runnerPath, `#!/bin/sh\nif [ -e tip-marker ]; then ${failing}; exit 1; fi\n${passing}\n`);
        expect(await compare()).toMatchObject({ regressions: ["s > t"] });
        expect(ran).toEqual(["tip", "tip", "base"]);
      } finally {
        if (originalPath === undefined) delete process.env.PATH;
        else process.env.PATH = originalPath;
      }
    });
  }

  describe.skipIf(process.platform === "win32")("reads the programs a command starts at the tip and the base", () => {
    const INSTALL = "([ -e node_modules ] || bun install --frozen-lockfile)";
    const SCRIPTS = {
      test: "bun test", "test:changed": "bun scripts/run.ts", nested: "FOO=1 npm run test -- --bail", runs: "suite-program", runtime: "node",
      loop: "bun run loop", wrapped: "./wrapper.sh", pathed: "PATH=/evil bun test", hooked: "bun test", prehooked: "./wrapper.sh", build: "bun test", own: "packaged",
    };
    let repo: string;
    let bin: string;
    let originalPath: string | undefined;

    const write = (file: string, text: string) => {
      mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      writeFileSync(path.join(repo, file), text);
    };
    const commit = (scripts: Record<string, string>, more: Record<string, string> = {}): string => {
      write("package.json", JSON.stringify({ scripts }));
      for (const [file, text] of Object.entries(more)) write(file, text);
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "--allow-empty", "-m", "scripts");
      return git(repo, "rev-parse", "HEAD");
    };
    const program = (name: string) => {
      copyFileSync(Bun.which("true")!, path.join(bin, name));
      chmodSync(path.join(bin, name), 0o755);
    };
    const contextOf = (command: string, commits: readonly string[], more: Partial<TestSuite> = {}, shared: readonly string[] = []) => prTestRunContext(folder, repo, shared, 30_000, [], { command, report: "out.xml", ...more }, commits);

    beforeEach(() => {
      repo = path.join(folder, "repo");
      bin = path.join(folder, "bin");
      mkdirSync(repo);
      mkdirSync(path.join(folder, "lib"));
      mkdirSync(bin);
      git(repo, "init", "-q");
      for (const name of ["bun", "node", "deno", "suite-program", "npx", "bunx", "corepack"]) program(name);
      for (const [name, file] of [["npm", "npm-cli.js"], ["pnpm", "pnpm.cjs"], ["yarn", "yarn.js"]] as const) {
        writeFileSync(path.join(folder, "lib", file), "#!/usr/bin/env node\n", { mode: 0o755 });
        symlinkSync(path.join(folder, "lib", file), path.join(bin, name));
      }
      writeFileSync(path.join(folder, "outside.js"), "");
      originalPath = process.env.PATH;
      process.env.PATH = [bin, originalPath].join(path.delimiter);
    });
    afterEach(() => {
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
    });

    test("a table of commands: which allow reuse", () => {
      const at = commit(SCRIPTS, { "scripts/run.ts": "", "scripts/run.sh": "", "wrapper.sh": "" });
      symlinkSync(path.join(folder, "outside.js"), path.join(repo, "scripts", "link.js"));
      const commits = [commit(SCRIPTS), at];
      const table: Record<"true" | "false", string[]> = {
        true: [
          `${INSTALL} && TMB_TEST_PARALLEL=4 bun run test:changed {base} {tip} --report .tmb-pr-tests.xml`,
          `${INSTALL} && TMB_TEST_PARALLEL=4 bun run test:changed {base} {tip} --deep --report .tmb-pr-tests.xml`,
          `${INSTALL} && bun test --parallel=4 --reporter=junit --reporter-outfile=.tmb-pr-tests.xml`,
          "npm test", "bun run test", "bun test:changed", "npm run test", "pnpm test", "pnpm run test", "yarn test", "yarn run test", "npm run nested", "bun run runs",
          "npm ci && npm test", "pnpm install --frozen-lockfile; pnpm test", "yarn install --immutable && yarn test",
          "bun scripts/run.ts", "bun run ./scripts/run.ts", "node scripts/run.ts a b", "deno run scripts/run.ts", "npm run runtime -- scripts/run.ts", "npm test 2> err.log > out.log",
          "node OUTSIDE/outside.js", "NODE_ENV=test bun test", "(bun test; (npm test))",
        ],
        false: [
          "PATH=/x bun test", "NODE_OPTIONS=--require=/x.js npm test", "BUN_OPTIONS=x bun test", "LD_PRELOAD=/x bun test", "DYLD_INSERT_LIBRARIES=/x bun test", "ENV=/x bun test", "BASH_ENV=/x bun test", "npm_config_script_shell=/x npm test", "X=$Y bun test", 'X="a b" bun test',
          "npx vitest", "bunx vitest", "bun x vitest", "corepack pnpm test", "pnpm --filter a test", "pnpm -C a test", "npm --prefix a test", "npm test --workspace a", "npm test $EXTRA", "npm test {a,--prefix=b}", "yarn workspace a test", "bun --cwd a test", "bun run --filter a test", "bun --bun run test",
          "./wrapper.sh", "bun run wrapped", "npm run wrapped", "bun run pathed", "bun run hooked", "bun run loop", "bun run absent", "npm run absent", "bun build", "bun run own", "unknown-program",
          "bun install", "npm install", "bun scripts/absent.ts", "bun scripts/run.sh", "node scripts/link.js", "node ../outside.js", "node -e 1", "node $FILE", "node 2>log OUTSIDE/absent.js", "npm run runtime -- OUTSIDE/absent.js", "deno task test", "node --run test",
          "(bun test", "bun test)", "((bun test))", "() bun test", "bun() { npm test; }", 'echo "$(unknown-program $(echo a))"', "bun test & bun test",
        ],
      };
      const read = (commands: string[]) => commands.map((command) => [command, contextOf(command.replace("OUTSIDE", folder), commits).reuse]);
      expect(read(table.true)).toEqual(table.true.map((command) => [command, true]));
      expect(read(table.false)).toEqual(table.false.map((command) => [command, false]));
      // A retry is read the same way, and a context with no commits reads no script.
      expect(contextOf("bun test", commits, { retry: "bun run test {files}" }).reuse).toBe(true);
      expect(contextOf("bun test", commits, { retry: "npx vitest {files}" }).reuse).toBe(false);
      expect(contextOf("bun run test", []).reuse).toBe(false);
    });

    test("a script missing at the tip or the base is not reused, whatever the main folder's package.json holds", () => {
      const without = commit({ other: "bun test" });
      const held = commit({ test: "bun test" });
      for (const command of ["bun run test", "npm test"]) {
        expect(contextOf(command, [held, held]).reuse).toBe(true);
        expect(contextOf(command, [held, without]).reuse).toBe(false);
        expect(contextOf(command, [without, held]).reuse).toBe(false);
      }
      write("package.json", "not JSON");
      expect(contextOf("npm test", [held, held]).reuse).toBe(true);
    });

    describe("a launcher of the program its words name", () => {
      const LAUNCHERS = ["nohup", "find", "caffeinate", "arch", "sudo", "doas", "setsid", "stdbuf", "script", "make", "gmake", "ninja", "just", "ruby", "perl", "git"];
      for (const [name, args] of [...LAUNCHERS.map((name) => [name, "suite-program"]), ...["python", "python3", "python3.12"].map((name) => [name, "-m pytest"]), ["python3", "-Im pytest"], ["python3", "-mpytest"], ["python3", '"-m" pytest'], ["python3", "$FLAGS"]] as const) {
        const command = `${name} ${args}`;
        test(`\`${command}\` is unverified in a package script, and read in the setting`, () => {
          program(name);
          const at = commit({ test: command, nested: `suite-program && ${path.join(bin, name)} ${args}` });
          expect(contextOf(command, [at]).reuse).toBe(true);
          for (const run of ["npm test", "bun run test", "npm run nested"]) expect([run, contextOf(run, [at]).reuse]).toEqual([run, false]);
        });
      }

      test("a link to one under another name is unverified, and python with a file is read", () => {
        program("make");
        program("python3");
        symlinkSync(path.join(bin, "make"), path.join(bin, "build-tool"));
        const at = commit({ linked: "build-tool test", file: "python3 run.py" });
        expect(contextOf("npm run linked", [at]).reuse).toBe(false);
        expect(contextOf("npm run file", [at]).reuse).toBe(true);
      });
    });

    test("an install counts the project's own install scripts", () => {
      const plain = commit({ postinstall: "suite-program" });
      const wrapped = commit({ prepare: "./wrapper.sh" });
      expect(contextOf("bun install --frozen-lockfile && bun test", [plain]).reuse).toBe(true);
      expect(contextOf("bun install --frozen-lockfile && bun test", [wrapped]).reuse).toBe(false);
    });

    test("a program a package could put first on a script's path is not read", () => {
      const at = commit({ test: "suite-program" });
      expect(contextOf("npm test", [at]).reuse).toBe(true);
      write("node_modules/.bin/suite-program", "");
      expect(contextOf("npm test", [at]).reuse).toBe(false);
      expect(contextOf("suite-program", [at]).reuse).toBe(true);
    });

    describe("a script's program in the project's own node_modules/.bin", () => {
      const COMMANDS = ["npm test", "bun run test"];
      const NODE_SCRIPT = "#!/usr/bin/env node\n";
      const reuses = (script: string, shared: readonly string[] = ["node_modules"]) => {
        const at = commit({ test: script });
        return COMMANDS.map((command) => contextOf(command, [at], {}, shared).reuse);
      };
      /** Installs `file` in node_modules, with the link `name` to it in .bin. */
      const install = (name: string, file: string, text: string | null = NODE_SCRIPT) => {
        const target = path.join(repo, "node_modules", file);
        mkdirSync(path.dirname(target), { recursive: true });
        if (text === null) copyFileSync(Bun.which("true")!, target);
        else writeFileSync(target, text);
        chmodSync(target, 0o755);
        link(name, path.join("..", file));
      };
      const link = (name: string, target: string) => {
        mkdirSync(path.join(repo, "node_modules", ".bin"), { recursive: true });
        symlinkSync(target, path.join(repo, "node_modules", ".bin", name));
      };

      beforeEach(() => {
        writeFileSync(path.join(repo, ".gitignore"), "node_modules\n");
        install("jest", "jest/bin/jest.js");
        install("vitest", "vitest/vitest.mjs");
      });

      for (const script of ["jest", "vitest run"]) {
        test(`\`${script}\` is reused, and its scope follows the runner, its packages and the runtime`, () => {
          const at = commit({ test: script });
          for (const command of COMMANDS) {
            const scope = () => {
              const context = contextOf(command, [at], {}, ["node_modules"]);
              expect(context.reuse).toBe(true);
              expect(contextOf(command, [at], {}, ["node_modules"])).toEqual(context);
              return context.scope;
            };
            let last = scope();
            for (const change of [
              () => write(script === "jest" ? "node_modules/jest/bin/jest.js" : "node_modules/vitest/vitest.mjs", `${NODE_SCRIPT}// ${command}\n`),
              () => write("node_modules/other/index.js", command),
              () => program("node"),
            ]) {
              change();
              const next = scope();
              expect(next).not.toBe(last);
              last = next;
            }
          }
        });
      }

      test("a binary and a script of another runtime are reused", () => {
        install("native", "native/bin/native", null);
        install("bunned", "bunned/cli.ts", "#!/usr/bin/env bun\n");
        install("fixed", "fixed/cli.js", `#!${path.join(bin, "node")}\n`);
        for (const script of ["native", "bunned", "fixed"]) expect([script, ...reuses(script)]).toEqual([script, true, true]);
      });

      test("only inside a package script, and only from a shared folder", () => {
        const at = commit({ test: "jest" });
        expect(contextOf("jest", [at], {}, ["node_modules"]).reuse).toBe(false);
        write("deps/a", "");
        for (const shared of [[], ["deps"], ["node_modules/jest"]]) expect(reuses("jest", shared)).toEqual([false, false]);
        mkdirSync(path.join(folder, "node_modules", ".bin"), { recursive: true });
        writeFileSync(path.join(folder, "node_modules", ".bin", "above"), NODE_SCRIPT, { mode: 0o755 });
        expect(reuses("above")).toEqual([false, false]);
      });

      test("the tools' cache folders do not count, and every other dot folder does", () => {
        const at = commit({ test: "jest" });
        const scope = () => {
          const context = contextOf("npm test", [at], {}, ["node_modules"]);
          expect(context.reuse).toBe(true);
          return context.scope;
        };
        const before = scope();
        for (const cache of [".cache", ".vite", ".vite-temp"]) {
          write(`node_modules/${cache}/a/b`, "");
          expect([cache, scope()]).toEqual([cache, before]);
          rmSync(path.join(repo, "node_modules", cache), { recursive: true });
          expect([cache, scope()]).toEqual([cache, before]);
        }
        let last = before;
        for (const file of [".prisma/client/index.js", ".pnpm/a/index.js", ".package-lock.json", "jest/.cache/a", ".vitest/a"]) {
          write(`node_modules/${file}`, "");
          const next = scope();
          expect([file, next === last]).toEqual([file, false]);
          last = next;
        }
        // A program that lives in a cache has the rest of its package there, uncounted.
        install("cached", ".cache/cached/cli.js");
        expect(reuses("cached")).toEqual([false, false]);
      });

      test("a launcher of other scripts stays unverified, by its own name and by its file's", () => {
        const launchers = ["run-s", "run-p", "npm-run-all", "npm-run-all2", "nr", "turbo", "nx", "lerna", "wireit", "concurrently"];
        for (const name of launchers) install(name, `${name}-package/index.js`);
        install("conc", "concurrently/dist/bin/concurrently.js");
        install("native-launcher", "turbo-native/turbo", null);
        for (const script of [...launchers, "conc", "native-launcher"]) expect([script, ...reuses(`${script} a`)]).toEqual([script, false, false]);
      });

      for (const name of ["cross-env", "cross-env-shell", "dotenv", "dotenv-cli", "env-cmd", "start-server-and-test", "start-test", "server-test"]) {
        test(`a runner started through \`${name}\` stays unverified`, () => {
          install(name, `${name}-package/index.js`);
          expect(reuses(`${name} suite-program`)).toEqual([false, false]);
        });
      }

      test("what is no runner of a known runtime inside node_modules stays unverified", () => {
        const outside = path.join(folder, "outside-runner.js");
        writeFileSync(outside, NODE_SCRIPT, { mode: 0o755 });
        link("outside", outside);
        install("shelled", "shelled/cli", "#!/bin/sh\nexec node cli.js\n");
        install("bare", "bare/cli", "exec node cli.js\n");
        install("flagged", "flagged/cli.js", "#!/usr/bin/env -S node --require=/x.js\n");
        install("unknown", "unknown/cli", "#!/usr/bin/env suite-program\n");
        install("plain", "plain/cli.js");
        chmodSync(path.join(repo, "node_modules", "plain", "cli.js"), 0o644);
        program("plain");
        install("npx", "npm/bin/npx-cli.js");
        install("manager", "npm/bin/npm-cli.js");
        install("yarn", "yarn/bin/yarn.js");
        install("packed", "corepack/dist/packed.js");
        for (const script of ["outside", "shelled", "bare", "flagged", "unknown", "plain", "npx jest", "manager test", "yarn jest", "packed"]) {
          expect([script, ...reuses(script)]).toEqual([script, false, false]);
        }
        expect(reuses("jest")).toEqual([true, true]);
        // A folder too deep for the snapshot refuses whole.
        const deep = path.join(repo, "node_modules", "deep");
        mkdirSync(path.join(deep, ...Array<string>(70).fill("d")), { recursive: true });
        expect(reuses("jest")).toEqual([false, false]);
        rmSync(deep, { recursive: true });
        expect(reuses("jest")).toEqual([true, true]);
        // A runtime installed there is the one the runners get, and is not read.
        install("node", "node/bin/node", null);
        expect(reuses("jest")).toEqual([false, false]);
      });
    });

    test("only a command that an earlier tmb read is refused on a change during its run", () => {
      const at = commit(SCRIPTS, { "scripts/run.ts": "" });
      const allows = (command: string, more: Partial<TestSuite> = {}) => {
        const { reuse, allowsChange } = contextOf(command, [at], more);
        expect([command, reuse]).toEqual([command, true]);
        return allowsChange === true;
      };
      for (const command of ["bun test ./tests", 'bun "test" a', "deno test", "suite-program > out.log", "n=1 bun test 2> err.log && echo done", "echo $(suite-program)"]) expect([command, allows(command)]).toEqual([command, false]);
      for (const command of ["bun run test", "npm test", "node scripts/run.ts", "bun install --frozen-lockfile", "(bun test)", "CI=1 bun test", "n=a bun test", "bun 2> err.log test", "echo $(npm test)"]) expect([command, allows(command)]).toEqual([command, true]);
      expect(allows("bun test", { retry: "bun test {files}" })).toBe(false);
      expect(allows("bun test", { retry: "bun run test {files}" })).toBe(true);
    });

    describe("tmb's own program and its update", () => {
      /** The context of `bun test` while `target` has `value` at `key`. */
      const contextWith = (target: object, key: string, value: unknown) => {
        const before = Object.getOwnPropertyDescriptor(target, key);
        Object.defineProperty(target, key, { value, configurable: true, enumerable: true, writable: true });
        try {
          return contextOf("bun test", []);
        } finally {
          if (before === undefined) Reflect.deleteProperty(target, key);
          else Object.defineProperty(target, key, before);
        }
      };

      test("another program file of tmb's leaves the context equal", () => {
        program("tmb");
        const before = contextOf("bun test", []);
        expect(before.reuse).toBe(true);
        expect(contextWith(process, "execPath", path.join(bin, "tmb"))).toEqual(before);
      });

      test("other versions bundled with tmb leave the context equal", () => {
        const before = contextOf("bun test", []);
        expect(contextWith(process, "versions", { ...process.versions, bun: "0.0.1" })).toEqual(before);
      });

      test("the version tmb moved from leaves the context equal", () => {
        const before = process.env.TMB_MOVED_FROM;
        try {
          delete process.env.TMB_MOVED_FROM;
          const unset = contextOf("bun test", []);
          for (const from of ["1.0.0", "1.0.1"]) {
            process.env.TMB_MOVED_FROM = from;
            expect(contextOf("bun test", [])).toEqual(unset);
          }
        } finally {
          if (before === undefined) delete process.env.TMB_MOVED_FROM;
          else process.env.TMB_MOVED_FROM = before;
        }
      });

      test("the bun on PATH counts, also when tmb runs on it", () => {
        const bun = path.join(bin, "bun");
        const before = contextWith(process, "execPath", bun);
        program("bun");
        const after = contextWith(process, "execPath", bun);
        expect([before.reuse, after.reuse]).toEqual([true, true]);
        expect(after.scope).not.toBe(before.scope);
      });
    });

    test("a change of what the command starts changes the scope", () => {
      const base = commit({ test: "suite-program" });
      const same = commit({ test: "suite-program", other: "echo" });
      const tip = commit({ test: "suite-program" });
      const changed = commit({ test: "suite-program --all" });
      write("deps/a", "before");
      write("bun.lock", "before");
      const scope = (commits = [tip, base]) => {
        const context = contextOf("npm test", commits, {}, ["deps"]);
        expect(context.reuse).toBe(true);
        return context.scope;
      };
      let last = scope();
      expect(scope()).toBe(last);
      expect(scope([same, base])).toBe(last);
      expect(scope([changed, base])).not.toBe(last);
      expect(scope([tip, changed])).not.toBe(last);
      const npm = path.join(folder, "lib", "npm-cli.js");
      for (const change of [
        () => program("suite-program"), () => program("node"), () => writeFileSync(npm, "#!/usr/bin/env node\n// newer\n"),
        () => write("deps/a", "after!"), () => write("bun.lock", "after!"),
      ]) {
        change();
        const next = scope();
        expect(next).not.toBe(last);
        last = next;
      }
      writeFileSync(npm, "#!/bin/sh\n");
      expect(contextOf("npm test", [base]).reuse).toBe(false);
    });
  });

  test.skipIf(process.platform === "win32")("keeps direct package-manager test commands and declines opaque dispatch, including retries", () => {
    for (const name of ["bun", "deno", "node", "npm", "npx", "pnpm", "yarn", "corepack"]) {
      symlinkSync(name === "bun" ? process.execPath : Bun.which("true")!, path.join(folder, name));
    }
    const suite = { command: "true", report: "out.xml" };
    const context = (name: string, args: string, asRetry = false) => {
      const command = `"${path.join(folder, name)}" ${args}`;
      return prTestRunContext(folder, folder, [], 30_000, [], asRetry ? { ...suite, retry: command } : { ...suite, command });
    };
    expect(context("bun", "test ./tests").reuse).toBe(true);
    expect(context("deno", "test ./tests").reuse).toBe(true);
    expect(context("bun", '"test" ./tests').reuse).toBe(true);
    for (const [name, args] of [["bun", "run test"], ["bun", "some-script"], ["deno", "task test"], ["node", "--run=test"], ["node", "--test --run=test"], ["npm", "test"], ["npx", "vitest"], ["pnpm", "test"], ["yarn", "test"], ["corepack", "pnpm test"]] as const) {
      expect(context(name, args).reuse).toBe(false);
      expect(context(name, args, true).reuse).toBe(false);
    }
    symlinkSync(path.join(folder, "bun"), path.join(folder, "renamed-runner"));
    expect(context("renamed-runner", "run test").reuse).toBe(false);
  });

  describe("a run whose inputs changed, in a context that allows it", () => {
    const NAMED: TestSuite = { command: "t {base} {tip}", report: "out.xml" };
    const context = { scope: "scope", reuse: true, allowsChange: true as const };
    const clean: SuiteRun = { outcomes: { a: "passed" }, exitedZero: true, finished: true };
    const failing: SuiteRun = { outcomes: { a: "passed", b: "failed" }, exitedZero: false, finished: true };
    /** Compares `tip`, each run in turn giving one of `gives`; returns the commits and commands that ran. */
    const compare = async (tip: string, gives: SuiteRun[], earlier: string[] = []) => {
      const ran: string[] = [];
      const found = await comparePrTests(NAMED, tip, "b", folder, async (commit, { command }) => {
        ran.push(`${commit}: ${command}`);
        return gives.shift()!;
      }, undefined, undefined, () => earlier, undefined, context);
      expect(found).toEqual({ regressions: [], missing: [] });
      return ran;
    };
    const changed = (run: SuiteRun): SuiteRun => ({ ...run, inputsChanged: true });

    test("counts for its call alone, at the tip and at the base, and is not built on", async () => {
      expect(await compare("t1", [changed(clean)])).toEqual(["t1: t b t1"]);
      expect(await compare("t1", [changed(failing), failing])).toEqual(["t1: t b t1", "b: t b t1"]);
      expect(await compare("t1", [failing, changed(failing)])).toEqual(["t1: t b t1", "b: t b t1"]);
      expect(await compare("t2", [clean], ["t1"])).toEqual(["t2: t b t2"]);
      expect(await compare("t2", [])).toEqual([]);
    });

    test("that started from an earlier clean commit runs from the base", async () => {
      await compare("t1", [clean]);
      expect(await compare("t2", [changed(clean), clean], ["t1"])).toEqual(["t2: t t1 t2", "t2: t b t2"]);
      expect(await compare("t2", [clean], ["t1"])).toEqual(["t2: t t1 t2"]);
    });

    test("gives nothing to a call that waited for it, which runs the suite itself", async () => {
      const ran: number[] = [];
      let go = () => {};
      const going = new Promise<void>((resolve) => (go = resolve));
      const sleep = Bun.sleep;
      const sleeping = spyOn(Bun, "sleep").mockImplementation(async (ms) => {
        go();
        await sleep(ms);
      });
      const call = (id: number) => comparePrTests(NAMED, "t1", "b", folder, async () => {
        ran.push(id);
        if (ran.length === 1) await going;
        return ran.length === 1 ? changed(clean) : clean;
      }, undefined, undefined, undefined, undefined, context);
      const found = await Promise.all([call(1), call(2)]).finally(() => sleeping.mockRestore());
      expect(found).toEqual([{ regressions: [], missing: [] }, { regressions: [], missing: [] }]);
      expect(ran).toEqual([1, 2]);
      // Nor is the waiting call's own run kept: it began under inputs its context does not name.
      expect(await compare("t1", [clean])).toEqual(["t1: t b t1"]);
    });
  });

  test("missing run identity never reuses a tip or a base", async () => {
    const outcomes = { tip: { outcomes: { a: "failed" } }, base: { outcomes: { a: "failed" } } } satisfies Record<string, SuiteRun>;
    const context = prTestRunContext(folder, folder, ["missing"], 30_000, []);
    expect(context.reuse).toBe(false);
    for (let run = 0; run < 2; run++) {
      const { runAt, ran } = runner(outcomes);
      expect(await comparePrTests(PR_TESTS, "tip", "base", folder, runAt, undefined, 30_000, undefined, undefined, context)).toEqual({ regressions: [], missing: [] });
      expect(ran).toEqual(["tip", "base"]);
    }
    expect(keptCleanResult(PR_TESTS, "tip", "base", folder, undefined, context.scope)).toMatchObject({ failingOnBoth: ["a"] });
  });

  test("a valid JUnit report from a timed-out command cannot be reused", async () => {
    const suite = { command: `printf '<testsuite name="s"><testcase name="t"/></testsuite>' > out.xml; echo wrote report; sleep 10`, report: "out.xml" };
    const limitMs = 1000;
    const context = prTestRunContext(folder, folder, [], limitMs, []);
    const compare = (runAt: (commit: string, suite: TestSuite) => Promise<SuiteRun>) =>
      comparePrTests(suite, "tip", "base", folder, runAt, undefined, limitMs, undefined, undefined, context);
    expect(await compare((_commit, named) => runTestSuite(named, folder, limitMs))).toEqual({
      commit: "tip", problem: expect.stringMatching(/stopped after the 1 s time limit[\s\S]*wrote report/),
    });
    expect(keptCleanResult(suite, "tip", "base", folder, undefined, context.scope)).toBeNull();

    const rerun = runner({ tip: { outcomes: { "s > t": "passed" }, exitedZero: true, finished: true } });
    expect(await compare(rerun.runAt)).toEqual({ regressions: [], missing: [] });
    expect(await compare(rerun.runAt)).toEqual({ regressions: [], missing: [] });
    expect(rerun.ran).toEqual(["tip"]);
  });

  test("a command that names {base} and {tip} runs with both commits at each, and is kept for that pair only", async () => {
    const named = { command: "t {base} {tip} {base} ${base}", report: "out.xml" };
    const ran: string[] = [];
    const runAt = async (commit: string, { command }: { command: string }): Promise<SuiteRun> => (ran.push(`${commit}: ${command}`), { outcomes: { a: "passed" } });
    const compare = (tip: string) => comparePrTests(named, tip, "b", folder, runAt);
    await compare("t1");
    // ${base} is the shell's own variable.
    expect(ran.splice(0)).toEqual(["t1: t b t1 b ${base}", "b: t b t1 b ${base}"]);
    expect(keptCleanResult(named, "t1", "b", folder)).toMatchObject({ command: "t b t1 b ${base}", passed: 1 });
    await compare("t1");
    expect(ran).toEqual([]);
    await compare("t2");
    expect(ran).toEqual(["t2: t b t2 b ${base}", "b: t b t2 b ${base}"]);
  });

  test("a clean result names apart the tests failing on both and those skipped on the base", async () => {
    await comparePrTests(PR_TESTS, "tip", "base", folder, runner({ tip: { outcomes: { a: "failed", b: "failed", c: "passed" } }, base: { outcomes: { a: "failed", b: "skipped", c: "failed" } } }).runAt);
    expect(keptCleanResult(PR_TESTS, "tip", "base", folder)).toEqual({ command: PR_TESTS.command, buildsOn: null, passed: 1, noTest: false, baseNotRun: false, failingOnBoth: ["a"], skippedOnBase: ["b"] });
  });

  test("a run tmb cannot read names its commit, and a base it cannot read is not kept", async () => {
    expect(await comparePrTests(PR_TESTS, "tip", "base", folder, runner({ tip: { problem: "no report" } }).runAt)).toEqual({ problem: "no report", commit: "tip" });
    const broken = runner({ tip: { outcomes: {} }, base: { problem: "bad report" } });
    expect(await comparePrTests(PR_TESTS, "tip", "base", folder, broken.runAt)).toEqual({ problem: "bad report", commit: "base" });
    const again = runner({ tip: { outcomes: {} }, base: { outcomes: {} } });
    await comparePrTests(PR_TESTS, "tip", "base", folder, again.runAt);
    expect(again.ran).toEqual(["tip", "base"]);
  });
});

describe("a tip's run that is clean on its own", () => {
  const SUITE = { command: "t", report: "out.xml" };
  /** Compares SUITE at `tip`, whose run gives `atTip`, with a base where `a` passed; returns the commits it ran and what it found. */
  async function compare(atTip: SuiteRun, tip = "tip") {
    const ran: string[] = [];
    const found = await comparePrTests(SUITE, tip, "base", folder, async (commit) => (ran.push(commit), commit === tip ? atTip : { outcomes: { a: "passed" }, exitedZero: true }));
    return { ran, found };
  }
  const CLEAN = { regressions: [], missing: [] };

  test("runs nothing at the base, is kept as clean, and a second call runs nothing", async () => {
    const passing: SuiteRun = { outcomes: { a: "passed", b: "skipped" }, exitedZero: true };
    expect(await compare(passing)).toEqual({ ran: ["tip"], found: CLEAN });
    expect(keptOutcomes(folder, "base", SUITE)).toBeNull();
    expect(keptCleanResult(SUITE, "tip", "base", folder)).toEqual({ command: "t", buildsOn: null, passed: 1, noTest: false, baseNotRun: true, failingOnBoth: [], skippedOnBase: [] });
    expect(await compare(passing)).toEqual({ ran: [], found: CLEAN });
  });

  const others: { what: string; atTip: TestReport; found: { regressions: string[]; missing: string[] } }[] = [
    { what: "a failing test, though the command exited 0", atTip: { outcomes: { a: "failed", b: "passed" }, exitedZero: true }, found: { regressions: ["a"], missing: [] } },
    { what: "a non-zero exit with every reported test passing", atTip: { outcomes: { a: "passed" }, exitedZero: false }, found: CLEAN },
    { what: "no test at all", atTip: { outcomes: {}, exitedZero: true }, found: CLEAN },
    { what: "only skipped tests", atTip: { outcomes: { a: "skipped" }, exitedZero: true }, found: CLEAN },
    { what: "no word on its exit, as an earlier tmb kept it", atTip: { outcomes: { a: "passed" } }, found: CLEAN },
  ];
  for (const { what, atTip, found } of others) {
    test(`a run with ${what} runs the base, and the next tip reuses its outcomes`, async () => {
      expect(await compare(atTip)).toEqual({ ran: ["tip", "base"], found });
      expect(await compare(atTip, "tip2")).toEqual({ ran: ["tip2"], found });
      if (found === CLEAN) expect(keptCleanResult(SUITE, "tip", "base", folder)).toMatchObject({ baseNotRun: false });
      else expect(keptCleanResult(SUITE, "tip", "base", folder)).toBeNull();
    });
  }

  /** Rewrites the one file of the kept outcomes whose name starts with `commit` and ends with `end`, as an earlier tmb wrote it. */
  function withoutExit(commit: string, end: string, change: (kept: any) => void): void {
    const dir = path.join(folder, "pr-tests");
    const file = path.join(dir, readdirSync(dir).find((name) => name.startsWith(`${commit}-`) && name.endsWith(end))!);
    const kept = JSON.parse(readFileSync(file, "utf8"));
    change(kept);
    writeFileSync(file, JSON.stringify(kept));
  }

  test("outcomes an earlier tmb kept, without the exit code, are clean only beside the base's", async () => {
    keepOutcomes(folder, "tip", SUITE, { outcomes: { a: "passed" }, exitedZero: true });
    withoutExit("tip", ".json", (kept) => delete kept.exitedZero);
    expect(keptOutcomes(folder, "tip", SUITE)).toMatchObject({ outcomes: { a: "passed" }, exitedZero: false });
    expect(keptCleanResult(SUITE, "tip", "base", folder)).toBeNull();
    keepOutcomes(folder, "base", SUITE, { outcomes: { a: "passed" } });
    expect(keptCleanResult(SUITE, "tip", "base", folder)).toMatchObject({ passed: 1, baseNotRun: false });
  });

  test("a run still waiting to be compared is used without a second run, and without the exit code needs the base", async () => {
    const atTip = { outcomes: { a: "passed" as const }, exitedZero: true };
    const waiting = async () => {
      await compare(atTip);
      withoutExit("tip", ".last", (last) => (last.uncompared = true));
      rmSync(path.join(folder, "pr-tests", readdirSync(path.join(folder, "pr-tests")).find((name) => /^tip-.*\.json$/.test(name))!));
    };
    await waiting();
    expect(await compare(atTip)).toEqual({ ran: [], found: CLEAN });
    await waiting();
    withoutExit("tip", ".last", (last) => delete last.result.exitedZero);
    expect(await compare(atTip)).toEqual({ ran: ["base"], found: CLEAN });
  });
});

describe("a later tip starts from the newest clean commit before it", () => {
  const SUITE = { command: "t {base} {tip}", report: "out.xml" };
  const CLEAN = { regressions: [], missing: [] };
  const PASSING: SuiteRun = { outcomes: { a: "passed", b: "passed" }, exitedZero: true };
  /** Compares `suite` at `tip` with the base "b", the branch holding `earlier` before it, newest first; returns each run, its commit first, and what it found. */
  async function compare(tip: string, earlier: string[], atTip: SuiteRun, { suite = SUITE, atBase = PASSING, base = "b" } = {}) {
    const ran: string[] = [];
    const runAt = async (commit: string, { command }: { command: string }) => (ran.push(`${commit}: ${command}`), commit === tip ? atTip : atBase);
    const found = await comparePrTests(suite, tip, base, folder, runAt, undefined, undefined, () => earlier);
    return { ran, found };
  }

  test("each clean tip can be built on in turn, is found as clean at its commit, and names the commit it builds on with that one's passed tests", async () => {
    expect(await compare("t1", [], PASSING)).toEqual({ ran: ["t1: t b t1"], found: CLEAN });
    const one: SuiteRun = { outcomes: { a: "passed" }, exitedZero: true };
    expect(await compare("t2", ["t1"], one)).toEqual({ ran: ["t2: t t1 t2"], found: CLEAN });
    expect(keptCleanResult(SUITE, "t2", "b", folder)).toMatchObject({ command: "t t1 t2", passed: 1, baseNotRun: true, buildsOn: { commit: "t1", passed: 2 } });
    expect(keptCleanResult(SUITE, "t2", "b", folder)!.buildsOn).not.toHaveProperty("start");
    expect(await compare("t2", ["t1"], one)).toEqual({ ran: [], found: CLEAN });
    // The base moved on and was merged in since: the clean commit still takes its place.
    expect(await compare("t3", ["t2", "t1"], one, { base: "b2" })).toEqual({ ran: ["t3: t t2 t3"], found: CLEAN });
    expect(keptCleanResult(SUITE, "t3", "b2", folder)).toMatchObject({ buildsOn: { commit: "t2", passed: 1, start: { commit: "t1", passed: 2 } } });
    await compare("t4", ["t3", "t2", "t1"], one);
    expect(keptCleanResult(SUITE, "t4", "b", folder)).toMatchObject({ buildsOn: { commit: "t3", passed: 1, start: { commit: "t1", passed: 2 } } });
  });

  for (const command of ["t", "t {base}", "t {tip}", "t ${base} {tip}"]) {
    test(`the command "${command}" does not name both commits, so it runs as before`, async () => {
      const suite = { command, report: "out.xml" };
      const filled = (tip: string) => command.replace(/(?<!\$)\{base\}/, "b").replace("{tip}", tip);
      await compare("t1", [], PASSING, { suite });
      expect((await compare("t2", ["t1"], PASSING, { suite })).ran).toEqual([`t2: ${filled("t2")}`]);
      expect(keptCleanResult(suite, "t2", "b", folder)).toMatchObject({ buildsOn: null });
    });
  }

  test("a run that reports no test and exits 0 is clean only when it builds on a clean result", async () => {
    const none: SuiteRun = { outcomes: {}, exitedZero: true };
    expect((await compare("t0", [], none)).ran).toEqual(["t0: t b t0", "b: t b t0"]);
    await compare("t1", [], PASSING);
    expect(await compare("t2", ["t1"], none)).toEqual({ ran: ["t2: t t1 t2"], found: CLEAN });
    expect(keptCleanResult(SUITE, "t2", "b", folder)).toMatchObject({ noTest: true, baseNotRun: true, passed: 0 });
    expect((await compare("t3", ["t1"], { outcomes: {}, exitedZero: false })).ran).toEqual(["t3: t t1 t3", "b: t t1 t3", "t3: t b t3", "b: t b t3"]);
  });

  test("a test the change breaks, or a new one that fails, is found by the same command at the base, and the refused tip is never built on", async () => {
    await compare("t1", [], PASSING);
    const broken: SuiteRun = { outcomes: { a: "failed", c: "failed" }, exitedZero: false };
    expect(await compare("t2", ["t1"], broken)).toEqual({ ran: ["t2: t t1 t2", "b: t t1 t2"], found: { regressions: ["a", "c"], missing: [] } });
    expect(keptCleanResult(SUITE, "t2", "b", folder)).toBeNull();
    expect((await compare("t3", ["t2", "t1"], PASSING)).ran).toEqual(["t3: t t1 t3"]);
  });

  /** Compares SUITE at `tip` with `base`, `runs` giving what each run reports, by its commit and its command. */
  async function compareRuns(tip: string, base: string, earlier: string[], runs: Record<string, SuiteRun>, fileExistsAtTip?: (file: string) => boolean) {
    const ran: string[] = [];
    const runAt = async (commit: string, { command }: { command: string }) => (ran.push(`${commit}: ${command}`), runs[`${commit}: ${command}`]!);
    const found = await comparePrTests(SUITE, tip, base, folder, runAt, fileExistsAtTip, undefined, () => earlier);
    return { ran, found };
  }

  test("a test that failed at an earlier tip and on its base, which the base then fixed, refuses a later tip that merged the fix and still fails it", async () => {
    const failing: SuiteRun = { outcomes: { x: "failed", y: "passed" }, exitedZero: false };
    expect((await compareRuns("t1", "b0", [], { "t1: t b0 t1": failing, "b0: t b0 t1": failing })).found).toEqual(CLEAN);
    expect(keptCleanResult(SUITE, "t1", "b0", folder)).toMatchObject({ failingOnBoth: ["x"] });
    // What changed from t1 to t2 does not reach x, so a run from t1 would report y alone.
    const runs: Record<string, SuiteRun> = { "t2: t t1 t2": { outcomes: { y: "passed" }, exitedZero: true }, "t2: t b1 t2": failing, "b1: t b1 t2": { outcomes: { x: "passed", y: "passed" }, exitedZero: true } };
    expect(await compareRuns("t2", "b1", ["t1"], runs)).toEqual({ ran: ["t2: t b1 t2", "b1: t b1 t2"], found: { regressions: ["x"], missing: [] } });
    expect(keptCleanResult(SUITE, "t2", "b1", folder)).toBeNull();
  });

  test("a test file that crashes on load by a module the base lacks refuses, though the same command picks nothing for it at the base", async () => {
    await compare("t1", [], PASSING);
    const crashed: SuiteRun = { outcomes: {}, exitedZero: false };
    const runs: Record<string, SuiteRun> = {
      "t2: t t1 t2": crashed,
      "b: t t1 t2": { outcomes: {}, exitedZero: true },
      "t2: t b t2": crashed,
      "b: t b t2": { outcomes: { a: "passed" }, origins: { a: { file: "a.test.ts" } }, exitedZero: true },
    };
    expect(await compareRuns("t2", "b", ["t1"], runs, (file) => file === "a.test.ts")).toEqual({ ran: Object.keys(runs), found: { regressions: [], missing: ["a"] } });
    expect(keptCleanResult(SUITE, "t2", "b", folder)).toBeNull();
  });

  test("a run from a clean commit with a failure the base shares runs again from the base, whose result makes the tip clean and is not built on", async () => {
    await compare("t1", [], PASSING);
    const failing: SuiteRun = { outcomes: { a: "failed", b: "passed" }, exitedZero: false };
    expect(await compare("t2", ["t1"], failing, { atBase: failing })).toEqual({ ran: ["t2: t t1 t2", "b: t t1 t2", "t2: t b t2", "b: t b t2"], found: CLEAN });
    expect(keptCleanResult(SUITE, "t2", "b", folder)).toMatchObject({ command: "t b t2", failingOnBoth: ["a"], baseNotRun: false, buildsOn: null });
    expect((await compare("t2", ["t1"], failing)).ran).toEqual([]);
    expect((await compare("t3", ["t2", "t1"], PASSING)).ran).toEqual(["t3: t t1 t3"]);
  });

  test("a first result with no test is not built on", async () => {
    await compare("t1", [], { outcomes: {}, exitedZero: true });
    expect((await compare("t2", ["t1"], PASSING)).ran).toEqual(["t2: t b t2"]);
  });

  test("a call that dies while the tests run from the base leaves the earlier runs to the next call", async () => {
    await compare("t1", [], PASSING);
    const failing: SuiteRun = { outcomes: { a: "failed" }, exitedZero: false };
    const dying = comparePrTests(SUITE, "t2", "b", folder, async (_, { command }) => {
      if (command === "t b t2") throw new Error("disk full");
      return failing;
    }, undefined, undefined, () => ["t1"]);
    await expect(dying).rejects.toThrow("disk full");
    expect((await compare("t2", ["t1"], failing, { atBase: failing })).ran).toEqual(["t2: t b t2", "b: t b t2"]);
  });

  test("outcomes at a commit follow what it builds on, the newest first", async () => {
    await compare("t1", [], { outcomes: { a: "passed", b: "passed", c: "passed" }, exitedZero: true });
    await compare("t2", ["t1"], { outcomes: { a: "passed", b: "skipped" }, exitedZero: true });
    await compare("t3", ["t2", "t1"], { outcomes: { a: "skipped", e: "passed" }, exitedZero: true });
    const endedAt = (commit: string) => Object.fromEntries(outcomesOfNames(keptOutcomesAt(folder, commit), ["a", "b", "c", "d"]));
    expect(endedAt("t3")).toEqual({ a: "skipped", b: "skipped", c: "passed", d: "not_in_run" });
  });

  test("a result of another command or report, one an earlier tmb kept, and a base's own run are not built on", async () => {
    keepOutcomes(folder, "t1", { command: "t b t1", report: "out.xml" }, { outcomes: { a: "passed" }, exitedZero: true });
    expect(keptCleanResult(SUITE, "t1", "b", folder)).toMatchObject({ passed: 1, buildsOn: null });
    await compare("t1", [], PASSING, { suite: { ...SUITE, command: "u {base} {tip}" } });
    await compare("t1", [], PASSING, { suite: { ...SUITE, report: "b.xml" } });
    await compare("other", [], { outcomes: { a: "failed" } }, { base: "t1", atBase: PASSING });
    expect((await compare("t2", ["t1"], PASSING)).ran).toEqual(["t2: t b t2"]);
  });
});

test("a historical comparison labels a legacy base report and rejects a known retry mismatch", () => {
  const suite = { command: "run", report: "out.xml", retry: "retry {files}" };
  const outcomes: TestOutcomes = { flaky: "passed", failing: "failed" };
  keepOutcomes(folder, "tip", suite, { outcomes }, { setting: suite.command, buildsOn: null, base: "base", flaky: ["flaky"] });
  const suiteHash = createHash("sha256").update(JSON.stringify([suite.command, suite.report])).digest("hex").slice(0, 16);
  writeFileSync(path.join(folder, "pr-tests", `base-${suiteHash}.json`), JSON.stringify({
    base: "base",
    command: suite.command,
    report: suite.report,
    outcomes: { failing: "failed" },
    origins: {},
    exitedZero: false,
  }));

  expect(keptHistoricalPrTestResult(suite, "tip", "base", folder)).toMatchObject({
    result: { flaky: ["flaky"], failingOnBoth: ["failing"], baseNotRun: false },
    retryUnknown: true,
  });
  expect(keptCleanResult(suite, "tip", "base", folder, undefined, "current context")).toBeNull();
  keepOutcomes(folder, "base", { command: suite.command, report: suite.report }, { outcomes: { failing: "failed" } });
  expect(keptHistoricalPrTestResult(suite, "tip", "base", folder)).toBeNull();
});

describe("a suite with a retry", () => {
  const SUITE = { command: "t", report: "out.xml", retry: "r {files}" };
  const CLEAN = { regressions: [], missing: [] };
  /** A run whose tests are named "<file> > <name>", each living in that file. */
  const run = (outcomes: TestOutcomes, exitedZero = !Object.values(outcomes).includes("failed")): TestReport => ({ outcomes, origins: Object.fromEntries(Object.keys(outcomes).map((key) => [key, { file: key.split(" > ")[0]! }])), exitedZero, finished: true });
  /** Files whose tests pass, so that no more than half of a first run's files fail. */
  const REST: TestOutcomes = { "v > ok": "passed", "w > ok": "passed" };
  /** A first run at the tip, with REST beside `outcomes`. */
  const first = (outcomes: TestOutcomes) => run({ ...outcomes, ...REST });
  /** Compares `suite` at tip `t` with base `b`, each run answered by `runs` under "<commit>: <command>"; the files `atTip` and `atBase` exist there. */
  async function compare(runs: Record<string, SuiteRun>, { suite = SUITE, tip = "t", base = "b", atTip = ["x", "y", "it's"], atBase = atTip, earlier = [] }: { suite?: TestSuite; tip?: string; base?: string; atTip?: string[]; atBase?: string[]; earlier?: string[] } = {}) {
    const ran: string[] = [];
    const runAt = async (commit: string, { command }: { command: string }) => {
      ran.push(`${commit}: ${command}`);
      const given = runs[ran.at(-1)!];
      if (given === undefined) throw new Error(`no answer for ${ran.at(-1)}`);
      return given;
    };
    const found = await comparePrTests(suite, tip, base, folder, runAt, (file) => atTip.includes(file), undefined, () => earlier, (file) => atBase.includes(file));
    return { ran, found };
  }
  const kept = (suite: TestSuite = SUITE, tip = "t", base = "b") => keptCleanResult(suite, tip, base, folder);

  test("a test that passes the second time is flaky, the base does not run, and the result is kept", async () => {
    const runs = { "t: t": first({ "x > a": "failed", "x > b": "failed", "it's > c": "failed", "y > d": "passed" }), "t: r 'x' 'it'\\''s'": run({ "x > a": "passed", "x > b": "passed", "it's > c": "passed" }) };
    expect(await compare(runs)).toEqual({ ran: Object.keys(runs), found: CLEAN });
    expect(kept()).toEqual({ command: "t", buildsOn: null, passed: 6, noTest: false, baseNotRun: true, failingOnBoth: [], skippedOnBase: [], flaky: ["x > a", "x > b", "it's > c"] });
    expect((await compare({})).ran).toEqual([]);
  });

  describe("tests that fail alone at the tip and the base too", () => {
    const alone = { "t: t": first({ "x > a": "failed", "x > s": "failed", "y > d": "failed" }), "t: r 'x' 'y'": run({ "x > a": "failed", "x > s": "failed", "y > d": "passed" }), "b: r 'x'": run({ "x > a": "failed", "x > s": "skipped" }) };

    test("get the base's whole run, which refuses when one passed there", async () => {
      const runs = { ...alone, "b: t": first({ "x > a": "passed", "x > s": "skipped", "y > d": "passed" }) };
      expect(await compare(runs)).toEqual({ ran: Object.keys(runs), found: { regressions: ["x > a"], missing: [], retried: true } });
      expect(kept()).toBeNull();
    });

    test("make a result that counts for that base alone when none passed in its whole run, and the flaky test stays named", async () => {
      const runs = { ...alone, "b: t": first({ "x > a": "failed", "x > s": "skipped", "y > d": "passed" }) };
      expect(await compare(runs)).toEqual({ ran: Object.keys(runs), found: CLEAN });
      expect(kept()).toMatchObject({ passed: 3, baseNotRun: false, failingOnBoth: ["x > a"], skippedOnBase: ["x > s"], flaky: ["y > d"] });
      expect(kept(SUITE, "t", "b2")).toBeNull();
      expect((await compare({})).ran).toEqual([]);
    });
  });

  for (const outcome of ["passed", "failed"] as const) {
    test(`the base's kept outcomes decide without a run there, a still failing test having ${outcome} in them`, async () => {
      keepOutcomes(folder, "b", SUITE, first({ "x > a": outcome, "y > d": "passed" }));
      const runs = { "t: t": first({ "x > a": "failed", "y > d": "failed" }), "t: r 'x' 'y'": run({ "x > a": "failed", "y > d": "passed" }) };
      expect(await compare(runs)).toEqual({ ran: Object.keys(runs), found: outcome === "passed" ? { regressions: ["x > a"], missing: [], retried: true } : CLEAN });
    });
  }

  test("half of the test files failing are retried, more than half take the base's whole run", async () => {
    const half = { "t: t": run({ "x > a": "failed", "y > d": "passed" }), "t: r 'x'": run({ "x > a": "passed" }) };
    expect(await compare(half)).toEqual({ ran: Object.keys(half), found: CLEAN });
    const more = { "t2: t": run({ "x > a": "failed", "y > d": "failed", "w > ok": "passed" }), "b: t": run({ "x > a": "failed", "y > d": "failed", "w > ok": "passed" }) };
    expect(await compare(more, { tip: "t2" })).toEqual({ ran: Object.keys(more), found: CLEAN });
  });

  test("on Windows the base's whole run decides", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    try {
      expect((await compare({ "t: t": failed, "b: t": failed })).ran).toEqual(["t: t", "b: t"]);
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  });

  const regressing: { what: string; second: TestOutcomes; atBase: TestOutcomes; regressions: string[] }[] = [
    { what: "fails twice and passes at the base", second: { "x > a": "failed" }, atBase: { "x > a": "passed" }, regressions: ["x > a"] },
    { what: "fails twice and is absent at the base", second: { "x > a": "failed" }, atBase: { "x > old": "passed" }, regressions: ["x > a"] },
    { what: "is skipped the second time", second: { "x > a": "skipped" }, atBase: { "x > a": "passed" }, regressions: ["x > a"] },
    { what: "is not reported the second time", second: {}, atBase: { "x > a": "passed" }, regressions: ["x > a"] },
    { what: "fails only the second time", second: { "x > a": "passed", "x > b": "failed" }, atBase: { "x > a": "passed", "x > b": "passed" }, regressions: ["x > b"] },
  ];
  for (const { what, second, atBase, regressions } of regressing) {
    test(`a test that ${what} regresses, and nothing is kept`, async () => {
      const runs = { "t: t": first({ "x > a": "failed", "x > b": "passed" }), "t: r 'x'": run(second), "b: r 'x'": run(atBase) };
      expect(await compare(runs)).toEqual({ ran: Object.keys(runs), found: { regressions, missing: [], retried: true } });
      expect(kept()).toBeNull();
    });
  }

  test("a test of a file the base lacks regresses, and only the files there run at the base", async () => {
    const failing = first({ "x > a": "failed", "y > d": "failed" });
    const runs = { "t: t": failing, "t: r 'x' 'y'": failing, "b: r 'x'": run({ "x > a": "failed", "y > d": "failed" }) };
    expect(await compare(runs, { atBase: ["x"] })).toEqual({ ran: Object.keys(runs), found: { regressions: ["y > d"], missing: [], retried: true } });
    expect((await compare({ "t: t": first({ "y > d": "failed" }), "t: r 'y'": run({ "y > d": "failed" }) }, { atBase: ["x"] })).found).toMatchObject({ regressions: ["y > d"] });
  });

  const failed = first({ "x > a": "failed" });
  const shared = parseJunit('<testsuites><testsuite name="s"><testcase name="a" file="x"><failure/></testcase><testcase name="a" file="y"/><testcase name="b" file="v"/><testcase name="c" file="w"/></testsuite></testsuites>');
  const stopped = { ...failed, finished: false };
  const wholeBase: { what: string; atTip: TestReport; more?: Record<string, SuiteRun>; suite?: TestSuite }[] = [
    { what: "no retry set", atTip: failed, suite: { command: "t", report: "out.xml" } },
    { what: "a first run that was stopped", atTip: stopped },
    { what: "a non-zero exit and no failed test", atTip: run(REST, false) },
    { what: "a failed test with no known file", atTip: { ...failed, origins: {} } },
    { what: "a failed test whose file is not at the tip", atTip: first({ "x > a": "failed", "gone > b": "failed" }) },
    { what: "a failed test whose name another file has too", atTip: { ...shared, exitedZero: false, finished: true } },
    { what: "a second run with a problem", atTip: failed, more: { "t: r 'x'": { problem: "no report" } } },
    { what: "a second run that was stopped", atTip: failed, more: { "t: r 'x'": { ...run({ "x > a": "passed" }), finished: false } } },
    { what: "a second run that exits non-zero with no failed test", atTip: failed, more: { "t: r 'x'": run({ "x > a": "passed" }, false) } },
    { what: "a second run with a failure the first did not report", atTip: failed, more: { "t: r 'x'": run({ "x > a": "passed", "x > load": "failed" }) } },
  ];
  const atBaseUnsettled: { what: string; atBase: SuiteRun }[] = [
    { what: "a problem at the base", atBase: { problem: "no report" } },
    { what: "a run at the base that was stopped", atBase: { ...run({ "x > a": "passed" }), finished: false } },
    { what: "a run at the base that exits non-zero with no failed test", atBase: run({}, false) },
  ];
  for (const { what, atTip, more = {}, suite = SUITE } of wholeBase) {
    test(`with ${what}, the base's whole run decides`, async () => {
      const runs = { "t: t": atTip, ...more, "b: t": run(Object.fromEntries(Object.keys(atTip.outcomes).map((key) => [key, "passed" as const]))) };
      expect(await compare(runs, { suite })).toEqual({ ran: Object.keys(runs), found: { regressions: Object.keys(atTip.outcomes).filter((key) => atTip.outcomes[key] === "failed"), missing: [] } });
    });
  }
  for (const { what, atBase } of atBaseUnsettled) {
    test(`with ${what}, the base's whole run decides`, async () => {
      const runs = { "t: t": failed, "t: r 'x'": failed, "b: r 'x'": atBase, "b: t": failed };
      expect(await compare(runs)).toEqual({ ran: Object.keys(runs), found: CLEAN });
    });
  }

  test("too many files for one command take the base's whole run", async () => {
    const files = Array.from({ length: 1000 }, (_, index) => `${index}${"x".repeat(120)}`);
    const outcomes = Object.fromEntries(files.flatMap((file) => [[`${file} > a`, "failed" as const], [`${file}-other > a`, "passed" as const]]));
    const { ran } = await compare({ "t: t": run(outcomes), "b: t": run({}) }, { atTip: files });
    expect(ran).toEqual(["t: t", "b: t"]);
  });

  describe("whose command names both commits", () => {
    const NAMED = { command: "t {base} {tip}", report: "out.xml", retry: "r {base} {tip} {files} ${files}" };
    const passing = run({ "x > a": "passed", "y > d": "passed" });
    const from = (tip: string, runs: Record<string, SuiteRun>, earlier: string[] = []) => compare(runs, { suite: NAMED, tip, earlier });

    test("a result a retry cleared is built on, by a run whose own retry starts from it", async () => {
      await from("t1", { "t1: t b t1": failed, "t1: r b t1 'x' ${files}": run({ "x > a": "passed" }) });
      const runs = { "t2: t t1 t2": failed, "t2: r t1 t2 'x' ${files}": run({ "x > a": "passed" }) };
      expect(await from("t2", runs, ["t1"])).toEqual({ ran: Object.keys(runs), found: CLEAN });
      expect(kept(NAMED, "t2")).toMatchObject({ buildsOn: { commit: "t1" }, flaky: ["x > a"] });
    });

    test("a result with a test failing on both is not built on", async () => {
      await from("t1", { "t1: t b t1": failed, "t1: r b t1 'x' ${files}": failed, "b: r b t1 'x' ${files}": failed, "b: t b t1": failed });
      expect(kept(NAMED, "t1")).toMatchObject({ failingOnBoth: ["x > a"] });
      expect((await from("t2", { "t2: t b t2": passing }, ["t1"])).ran).toEqual(["t2: t b t2"]);
    });

    test("a shorter run with a test failing on both runs again from the base", async () => {
      await from("t1", { "t1: t b t1": passing });
      const runs = { "t2: t t1 t2": failed, "t2: r t1 t2 'x' ${files}": failed, "b: r t1 t2 'x' ${files}": failed, "b: t t1 t2": failed, "t2: t b t2": failed, "t2: r b t2 'x' ${files}": failed, "b: r b t2 'x' ${files}": failed, "b: t b t2": failed };
      expect(await from("t2", runs, ["t1"])).toEqual({ ran: Object.keys(runs), found: CLEAN });
      expect(kept(NAMED, "t2")).toMatchObject({ buildsOn: null, failingOnBoth: ["x > a"] });
    });

    test("a problem of a shorter run at the base leaves the verdict to the run from the base", async () => {
      await from("t1", { "t1: t b t1": passing });
      const crashed = run({}, false);
      const runs = { "t2: t t1 t2": crashed, "b: t t1 t2": { problem: "no report" }, "t2: t b t2": crashed, "b: t b t2": passing };
      expect(await from("t2", runs, ["t1"])).toEqual({ ran: Object.keys(runs), found: { regressions: [], missing: ["x > a", "y > d"] } });
    });
  });

  test("two calls at once share each run, and the flaky test stays named", async () => {
    const ran: string[] = [];
    const runAt = async (_: string, { command }: { command: string }) => {
      ran.push(command);
      await Bun.sleep(150);
      return command === "t" ? failed : run({ "x > a": "passed" });
    };
    const call = () => comparePrTests(SUITE, "t", "b", folder, runAt, () => true, undefined, undefined, () => true);
    expect(await Promise.all([call(), call()])).toEqual([CLEAN, CLEAN]);
    expect(ran).toEqual(["t", "r 'x'"]);
    expect(kept()).toMatchObject({ flaky: ["x > a"] });
  });
});

describe("one run for one suite", () => {
  const SUITE = { command: "t", report: "out.xml" };
  const log = () => path.join(folder, "ran.log");
  const ran = () => (existsSync(log()) ? readFileSync(log(), "utf8").trim().split("\n") : []);
  /** A process that compares SUITE at `tip` and `base`, its runs logged and as long as told. */
  const opener = (tipMs: number, baseMs: number) => Bun.spawn([process.execPath, path.join(import.meta.dir, "suite-opener.ts"), folder, log(), String(tipMs), String(baseMs)], { stdout: "pipe", stderr: "inherit" });
  const until = async (done: () => boolean) => {
    while (!done()) await Bun.sleep(10);
  };
  /** Compares SUITE here, and returns the commits it ran and what it found. */
  async function compareHere(outcome: TestOutcome = "passed") {
    const here: string[] = [];
    const found = await comparePrTests(SUITE, "tip", "base", folder, async (commit) => (here.push(commit), { outcomes: { a: commit === "tip" ? outcome : "passed" } }));
    return { here, found };
  }

  test("processes that compare one tip at once run each commit once, and all have the result", async () => {
    const openers = [opener(400, 400), opener(400, 400), opener(400, 400)];
    const said = await Promise.all(openers.map(({ stdout }) => new Response(stdout).json()));
    await Promise.all(openers.map(({ exited }) => exited));
    expect(said).toEqual(Array.from({ length: 3 }, () => ({ regressions: [], missing: [] })));
    expect(ran()).toEqual(["tip", "base"]);
  });

  test("a run whose process died is taken over", async () => {
    const dying = opener(20_000, 0);
    await until(() => ran().length === 1);
    const joined = compareHere();
    dying.kill("SIGKILL");
    await dying.exited;
    expect(await joined).toEqual({ here: ["tip", "base"], found: { regressions: [], missing: [] } });
  });

  test("a process that dies during the base's run loses only that, and the tip's outcomes are clean nowhere until compared", async () => {
    const dying = opener(0, 20_000);
    await until(() => ran().length === 2);
    dying.kill("SIGKILL");
    await dying.exited;
    expect(keptOutcomes(folder, "tip", SUITE)).toBeNull();
    // Another branch keeps this base's outcomes meanwhile.
    keepOutcomes(folder, "base", SUITE, { outcomes: { a: "passed" } });
    expect(keptCleanResult(SUITE, "tip", "base", folder)).toBeNull();
    expect((await compareHere()).here).toEqual([]);
    expect(keptCleanResult(SUITE, "tip", "base", folder)).toMatchObject({ passed: 1 });
  });

  test("the outcomes of a refused comparison are used by no later call", async () => {
    expect((await compareHere("failed")).found).toEqual({ regressions: ["a"], missing: [] });
    expect(keptCleanResult(SUITE, "tip", "base", folder)).toBeNull();
    expect(await compareHere()).toEqual({ here: ["tip"], found: { regressions: [], missing: [] } });
  });

  test("a wait ends at the run's own time limit, naming it", async () => {
    const { promise: held, resolve: letGo } = Promise.withResolvers<void>();
    const compare = () => comparePrTests(SUITE, "tip", "base", folder, async () => (await held, { outcomes: { a: "passed" } }), undefined, 300);
    const slow = compare();
    // The run is still going when the wait ends, so only its limit can have ended it.
    const waited = await compare();
    letGo();
    expect(waited).toEqual({ commit: "tip", problem: expect.stringContaining("time limit") });
    expect(await slow).toEqual({ regressions: [], missing: [] });
  });

  test("a run that throws leaves the next call free, and its waiter runs the suite itself", async () => {
    const broken = comparePrTests(SUITE, "tip", "base", folder, async () => {
      await Bun.sleep(50);
      throw new Error("disk full");
    });
    const joined = compareHere();
    expect(broken).rejects.toThrow("disk full");
    expect((await joined).here).toEqual(["tip", "base"]);
  });
});

describe("runTestSuite", () => {
  test("a command exiting non-zero is fine: its report is read", async () => {
    const run = await runTestSuite({ command: `printf '<testsuite name="s"><testcase name="t"><failure/></testcase></testsuite>' > out.xml; exit 1`, report: "out.xml" }, folder);
    expect(run).toEqual({ outcomes: { "s > t": "failed" }, origins: { "s > t": { suite: "s" } }, exitedZero: false, finished: true });
  });

  test("a run says that its command exited 0 and finished, and one cut off after its report was written says neither", async () => {
    const writes = `printf '<testsuite name="s"><testcase name="t"/></testsuite>' > out.xml`;
    expect(await runTestSuite({ command: writes, report: "out.xml" }, folder)).toMatchObject({ outcomes: { "s > t": "passed" }, exitedZero: true, finished: true });
    expect(await runTestSuite({ command: `${writes}; sleep 10`, report: "out.xml" }, folder, 1000)).toMatchObject({ outcomes: { "s > t": "passed" }, exitedZero: false, finished: false });
  });

  test("a runner that a signal killed inside a compound command did not finish, though the shell exits with a code; 128 itself is finished", async () => {
    const writes = `printf '<testsuite name="s"><testcase name="t"><failure/></testcase></testsuite>' > out.xml`;
    const killed = await runTestSuite({ command: `${writes}; sh -c 'kill -KILL $$'; exit $?`, report: "out.xml" }, folder);
    expect(killed).toMatchObject({ outcomes: { "s > t": "failed" }, exitedZero: false, finished: false });
    expect(await runTestSuite({ command: `${writes}; exit 129`, report: "out.xml" }, folder)).toMatchObject({ finished: false });
    expect(await runTestSuite({ command: `${writes}; exit 128`, report: "out.xml" }, folder)).toMatchObject({ finished: true });
  });

  test("a missing report is a problem naming the exit and the output tail; an old report in the folder is not read", async () => {
    writeFileSync(path.join(folder, "out.xml"), '<testsuite name="old"/>');
    const run = await runTestSuite({ command: "echo the suite crashed; exit 3", report: "out.xml" }, folder);
    expect("problem" in run && run.problem).toContain("exited 3 and wrote no report at out.xml");
    expect("problem" in run && run.problem).toContain("the suite crashed");
  });

  test("a report that does not parse is a problem naming why", async () => {
    const run = await runTestSuite({ command: "echo '<html/>' > out.xml", report: "out.xml" }, folder);
    expect("problem" in run && run.problem).toContain("does not parse as JUnit XML (the root element is <html>");
  });

  test("pr_tests time limit: one run gets 30 minutes by default, while a close check keeps its 10", () => {
    expect(PR_TESTS_TIMEOUT_MS).toBe(30 * 60 * 1000);
    expect(CHECK_TIMEOUT_MS).toBe(10 * 60 * 1000);
  });

  test("pr_tests time limit: a run past its limit is stopped and is a problem naming the limit", async () => {
    const run = await runTestSuite({ command: "sleep 10; echo '<testsuite name=\"s\"/>' > out.xml", report: "out.xml" }, folder, 1000);
    expect("problem" in run && run.problem).toContain("stopped after the 1 s time limit and wrote no report at out.xml");
  });
});

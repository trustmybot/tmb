// Opening a review: the planner's feature_brief with a review runs the review's tests once, before any reviewer
// starts, and every brief shows the result. The suite is a stand-in that copies a committed JUnit report and logs each run.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { takeTestPlace } from "../../../../../src/engine/gates/index.ts";
import { registerRoleCommand, writeSetting } from "../../../../../src/engine/index.ts";
import type { GhResult, GithubGuardReader } from "../../../../../src/engine/platform/index.ts";
import type { Actor, Panel, Review } from "../../../../../src/engine/record/index.ts";
import { featureStart, featureWaive, issueCreate, reviewRecord, taskClose, taskStart, toolCatalog } from "../../../../../src/engine/tools/handlers/index.ts";
import type { FeatureBrief, PanelStatus } from "../../../../../src/engine/tools/handlers/review-inputs.ts";
import { panelChangeOf } from "../../../../../src/engine/tools/handlers/panel-review.ts";
import { ReviewBaseRule } from "../../../../../src/engine/tools/handlers/review-base.ts";
import { docsOnlyAt, reviewRangeOf } from "../../../../../src/engine/tools/handlers/review-brief.ts";
import { featureBriefOnGraph } from "../../../../../src/engine/tools/handlers/reviews.ts";
import { allDone, doneMarks } from "../../../../lib/checklist.ts";
import { git } from "../../../../lib/git.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";
import { asyncRefusal, commitFile, context, FEATURE, HUMAN, mergeInto, PLANNER, preparedProject, project, scratch, startTask, store, tip, useFeatureProject, verdictItems, WORKER } from "./feature-branch-fixtures.ts";

setDefaultTimeout(30_000);

useFeatureProject();

const [A, B] = ["host-a", "host-b"];
for (const host of [A, B]) registerRoleCommand(host, (role, prompt, folder, projectDir) => ({ argv: ["run", role.name, folder, projectDir, prompt] }));
beforeEach(() => writeSetting(store, HUMAN, "host_roles", { [A]: "planner", [B]: "planner" }));

type Outcomes = Record<string, "passed" | "failed" | "skipped">;
const REVIEWS = ["standard", "deep", "panel"] as const;
const asked = (review: string) => ({ feature: FEATURE, review, ...(review === "panel" ? { approval: "yes" } : {}) });
const reviewer = (host = A): Actor & { kind: "agent" } => ({ kind: "agent", role: "reviewer", host });
const feature = () => store.findFeature(FEATURE)!;
const brief = async (actor: Actor, input: Record<string, unknown> = { feature: FEATURE }) =>
  (await featureBriefOnGraph(store, actor, input, { ...context(), tmbCommand: ["tmb"], spawnName: (title, suffix = "") => title.replaceAll("/", "_").toLowerCase() + suffix })) as FeatureBrief;
const open = (review: string) => brief(PLANNER, asked(review));
/** Every start line or command the brief hands out. */
const startsOf = (given: FeatureBrief) => [given.reviewLine, given.spawnName, given.startOn, ...((given.panel as PanelStatus | undefined)?.starts ?? []), ...((given.panel as PanelStatus | undefined)?.replacements ?? [])].filter((each) => each !== undefined);

/** A JUnit report with one testcase per entry, in the suite file `file`. */
function report(cases: Outcomes, file = "suite.test.ts"): string {
  const body = Object.entries(cases).map(([name, outcome]) => (outcome === "passed" ? `<testcase name="${name}"/>` : `<testcase name="${name}"><${outcome === "failed" ? "failure" : "skipped"}/></testcase>`));
  return `<testsuites><testsuite name="${file}">${body.join("")}</testsuite></testsuites>\n`;
}

/** The log is in the project, and the commands name it by a variable, so that an opened review can be copied with what ran. */
const logged = () => path.join(project, ".tmb", "runs.log");
const LOG = "TMB_TEST_RUNS_LOG";
beforeEach(() => void (process.env[LOG] = logged()));
afterAll(() => void delete process.env[LOG]);
const runs = () => (existsSync(logged()) ? readFileSync(logged(), "utf8").trim().split("\n").length : 0);
const command = () => `cp results.xml out.xml; echo run >> "$${LOG}"`;

/** A feature branch whose suite gives `base` on the base and `atTip`, a report's text or its outcomes, on the tip; the base holds `more` files too. */
async function branch(base: Outcomes, atTip: Outcomes | string, setPrTests = true, more: Record<string, string> = {}): Promise<void> {
  await preparedProject("review-opening's branch", [base, atTip, more], async () => {
    for (const [file, text] of Object.entries(more)) commitFile(project, file, text);
    commitFile(project, "suite.test.ts");
    commitFile(project, "results.xml", report(base));
    featureStart(store, HUMAN, { name: FEATURE }, context());
    const task = startTask(["results.xml"], { feature: FEATURE });
    commitFile(task.worktree, "results.xml", typeof atTip === "string" ? atTip : `${report(atTip)}\n`);
    await taskClose(store, WORKER, allDone(store, task.id), context());
  });
  if (setPrTests) writeSetting(store, HUMAN, "pr_tests", { command: command(), report: "out.xml" });
}
const clean = () => branch({ greets: "passed", waves: "failed" }, { greets: "passed", waves: "failed" });
/** The project `made` makes, with `review` then opened on it: made once for each name of `made`, and copied. Returns the tests that opening showed. */
const opened = (review: string, made: () => Promise<void> = clean) =>
  preparedProject("review-opening's opened review", [review, made.name], async () => {
    await made();
    return (await open(review)).tests!;
  });

/** A pass by the reviewer on `host`, or one part of a panel. */
async function hand(host = A) {
  const run = store.appendRun(reviewer(host), { role: "reviewer", featureId: feature().id });
  const result = await reviewRecord(store, reviewer(host), { feature: FEATURE, commit: tip(), verdict: "pass", checklist: doneMarks(verdictItems(host)) }, context());
  store.endRun(reviewer(host), run, { outcome: "finished" });
  return result;
}

async function freshBranchForRunnerEvidence(): Promise<void> {
  commitFile(project, "results.xml", report({ greets: "passed" }));
  featureStart(store, HUMAN, { name: FEATURE }, context());
  const task = startTask(["results.xml"], { feature: FEATURE });
  commitFile(task.worktree, "results.xml", report({ greets: "passed", waves: "passed" }));
  await taskClose(store, WORKER, allDone(store, task.id), context());
}

describe("opening a review", () => {
  test("runs the tests once, at the tip and its base, every brief carries the result, and a raise to deep and to a panel, its reports and its ruling run nothing more", async () => {
    await clean();
    let shown: FeatureBrief["tests"];
    for (const review of REVIEWS) {
      const opened = await open(review);
      expect(opened.groups[0]?.impactEvidence).toMatchObject({
        status: "unavailable",
        gaps: ["The base code graph is missing. Read the affected files directly until the graph is built."],
      });
      expect(runs()).toBe(2);
      expect(startsOf(opened).length).toBeGreaterThan(0);
      expect(opened.tests).toEqual({
        results: [{ strategy: "standard", command: command(), commit: tip(), base: git(project, "rev-parse", "main"), passed: 1, failingOnBoth: ["suite.test.ts > waves"] }],
        noCleanResult: [],
        noTestsSet: review === "standard" ? [] : review === "deep" ? ["deep"] : ["deep", "panel"],
        means: expect.stringContaining("does not run them again: with a doubt it runs that one test and says why in its report"),
      });
      expect(opened.tests!.means).not.toContain("baseNotRun");
      // The planner's brief of a panel is read below, once its reports are in.
      if (review !== "panel") expect((await brief(PLANNER)).tests).toEqual(opened.tests!);
      shown = opened.tests;
      expect(opened.tests!.means.includes("sets no tests of its own")).toBe(review !== "standard");
      const read = await brief(reviewer());
      expect(read.tests).toEqual(opened.tests!);
      expect(existsSync(read.worktree!)).toBe(true);
      expect(runs()).toBe(2);
    }
    for (const host of [A, B]) await hand(host);
    const { checklist, tests } = await brief(PLANNER);
    expect(tests).toEqual(shown!);
    const ruling = await reviewRecord(store, PLANNER, { feature: FEATURE, commit: tip(), verdict: "pass", checklist: doneMarks(checklist!) }, context());
    expect(ruling.covered).toBe(true);
    expect(runs()).toBe(2);
  });

  test("a tip whose tests all pass opens each review without the base, says so in every brief, and a second opening runs nothing", async () => {
    await branch({ greets: "passed", waves: "failed" }, { greets: "passed", waves: "passed" });
    for (const review of REVIEWS) {
      const opened = await open(review);
      expect(runs()).toBe(1);
      expect(startsOf(opened).length).toBeGreaterThan(0);
      expect(opened.tests!.results).toEqual([{ strategy: "standard", command: command(), commit: tip(), base: git(project, "rev-parse", "main"), passed: 2, baseNotRun: true, failingOnBoth: [] }]);
      expect(opened.tests!.means).toContain("The standard tests did not run on the base (baseNotRun), because every test that ran at the tip passed.");
      expect((await brief(reviewer())).tests).toEqual(opened.tests!);
    }
    await open("panel");
    expect(runs()).toBe(1);
  });

  test("the opening and later briefs show the exact report accepted for each runner context", async () => {
    await freshBranchForRunnerEvidence();
    const originalPath = process.env.PATH;
    const key = "TMB_REVIEW_CONTEXT_REPORT";
    const originalReport = process.env[key];
    writeSetting(store, HUMAN, "pr_tests", { command: `cp "$${key}" out.xml; echo run >> "$${LOG}"`, report: "out.xml" });
    const openWith = async (count: number) => {
      const file = path.join(scratch, `report-${count}.xml`);
      writeFileSync(file, report(Object.fromEntries(Array.from({ length: count }, (_, index) => [`case-${index}`, "passed"]))));
      process.env[key] = file;
      const opened = await open("standard");
      expect(opened.reviewLine).toBeDefined();
      expect(opened.tests!.results).toMatchObject([{ passed: count, baseNotRun: true }]);
      expect((await brief(reviewer())).tests!.results).toEqual(opened.tests!.results);
    };
    try {
      for (const count of [1, 2, 3, 4, 5, 1]) await openWith(count);
      expect(runs()).toBe(5);
      process.env.PATH = ["relative-bin", originalPath].join(path.delimiter);
      await openWith(6);
      await openWith(7);
      expect(runs()).toBe(7);
      await openWith(7);
      expect(runs()).toBe(8);
    } finally {
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
      if (originalReport === undefined) delete process.env[key];
      else process.env[key] = originalReport;
    }
  });

  test("opening refuses a PATH runner that stopped writing its report after a successful opening", async () => {
    await freshBranchForRunnerEvidence();
    const executable = path.join(scratch, "suite-runner");
    symlinkSync(Bun.which("cp")!, executable);
    const original = process.env.PATH;
    process.env.PATH = [scratch, original].join(path.delimiter);
    writeSetting(store, HUMAN, "pr_tests", { command: `suite-runner results.xml out.xml && echo run >> "$${LOG}"`, report: "out.xml" });
    try {
      expect((await open("standard")).reviewLine).toBeDefined();
      expect((await open("standard")).reviewLine).toBeDefined();
      expect(runs()).toBe(1);
      rmSync(executable);
      symlinkSync(Bun.which("false")!, executable);
      for (const strategy of ["standard", "panel"]) {
        const { message } = await asyncRefusal(() => open(strategy));
        expect(message).toStartWith("the review was not opened:");
        expect(message).toContain("wrote no report at out.xml");
      }
      expect(feature().panel).toBeNull();
    } finally {
      if (original === undefined) delete process.env.PATH;
      else process.env.PATH = original;
    }
  });

  describe.skipIf(process.platform === "win32")("with a package script as the command", () => {
    const suiteProgram = () => path.join(scratch, "suite-program");
    let originalPath: string | undefined;
    /** A branch whose script logs its run and starts a program on PATH, `rest` after it. */
    async function scripted(rest = ""): Promise<void> {
      symlinkSync(Bun.which("true")!, suiteProgram());
      process.env.PATH = [scratch, originalPath].join(path.delimiter);
      const test = `cp results.xml out.xml; echo run >> "$${LOG}"; suite-program${rest}`;
      await branch({ greets: "passed" }, { greets: "passed", waves: "passed" }, false, { "package.json": JSON.stringify({ scripts: { test } }) });
      writeSetting(store, HUMAN, "pr_tests", { command: "bun run test", report: "out.xml", deep: { command: "bun run test", report: "out.xml", retry: "bun run test {files}" } });
    }
    beforeEach(() => {
      originalPath = process.env.PATH;
    });
    afterEach(() => {
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
    });

    test("an opening, a second one and the pass run each suite once, and a changed program behind the script runs them again", async () => {
      await scripted();
      const first = await open("deep");
      expect(first.reviewLine).toBeDefined();
      expect(runs()).toBe(2);
      await open("deep");
      await hand();
      expect(runs()).toBe(2);
      rmSync(suiteProgram());
      // A copy of `true`, as a program of a multi-call binary may fail under another name.
      copyFileSync(Bun.which("true")!, suiteProgram());
      expect(Bun.spawnSync([suiteProgram()]).exitCode, "the swapped program must exit 0 under its new name").toBe(0);
      await open("deep");
      expect(runs()).toBe(4);
    });

    test("a second opening while the first one's run goes on waits for it", async () => {
      const go = path.join(scratch, "go");
      await scripted(`; while [ ! -e '${go}' ] && [ "$(date +%s)" -lt ${Math.floor(Date.now() / 1000) + 20} ]; do /bin/sleep 0.1; done`);
      const sleep = Bun.sleep;
      let waited = false;
      // A waiting call sleeps between its looks, and nothing else in these calls does.
      const sleeping = spyOn(Bun, "sleep").mockImplementation(async (ms) => {
        waited = true;
        writeFileSync(go, "");
        await sleep(ms);
      });
      const opened = await Promise.all([open("standard"), open("standard")]).finally(() => sleeping.mockRestore());
      expect(waited).toBe(true);
      expect(opened.map(({ reviewLine }) => reviewLine !== undefined)).toEqual([true, true]);
      expect(runs()).toBe(1);
    });
  });

  describe.skipIf(process.platform === "win32")("with a runner installed in a shared node_modules", () => {
    const modules = (...file: string[]) => path.join(project, "node_modules", ...file);
    const RUN = `fs.copyFileSync("results.xml", "out.xml"); fs.appendFileSync(process.env.${LOG}, \`run \${process.argv.slice(2).join(" ")}\\n\`);`;
    const CHANGE = 'fs.appendFileSync("node_modules/other/state", "x");';
    const ran = () => readFileSync(logged(), "utf8").trim().split("\n");
    /** A branch whose script `test` is the installed `jest`, which logs its run and does `also`; `command` is the suite's. */
    async function installed(also: string, command = "bun run test", atBase: Outcomes = { greets: "passed" }, atTip = atBase): Promise<void> {
      await branch(atBase, atTip, false, { "package.json": JSON.stringify({ scripts: { test: "jest" } }) });
      for (const dir of ["jest", "other", ".bin"]) mkdirSync(modules(dir), { recursive: true });
      writeFileSync(modules("jest", "jest.js"), `#!${process.execPath}\nconst fs = require("node:fs");\n${RUN}\n${also}\n`, { mode: 0o755 });
      symlinkSync("../jest/jest.js", modules(".bin", "jest"));
      writeFileSync(modules("other", "state"), "");
      writeSetting(store, HUMAN, "shared_folders", ["node_modules"]);
      writeSetting(store, HUMAN, "pr_tests", { command, report: "out.xml" });
    }

    for (const cache of [".vite/vitest", ".cache/runner", ".vite-temp"]) {
      test(`an opening and the pass make one run, which writes to the cache in node_modules/${cache}`, async () => {
        await installed(`fs.appendFileSync("node_modules/${cache}/results.json", "x");`);
        // The worktree links each entry the main folder's node_modules has, so only a cache already there is written through it.
        mkdirSync(modules(cache), { recursive: true });
        expect((await open("standard")).reviewLine).toBeDefined();
        expect(readFileSync(modules(cache, "results.json"), "utf8")).toBe("x");
        expect((await hand()).covered).toBe(true);
        expect(runs()).toBe(1);
      });
    }

    test("a run that changes another file of node_modules opens and passes, and each call runs again", async () => {
      await installed(CHANGE);
      expect((await open("standard")).reviewLine).toBeDefined();
      expect((await open("standard")).reviewLine).toBeDefined();
      expect((await hand()).covered).toBe(true);
      expect(runs()).toBe(3);
    });

    test("a run that changes the folder and needs the base is compared with a run there, and a new failure still refuses", async () => {
      await installed(CHANGE, "bun run test", { greets: "passed", waves: "failed" });
      expect((await open("standard")).tests!.results).toMatchObject([{ passed: 1, failingOnBoth: ["suite.test.ts > waves"] }]);
      await open("standard");
      expect(runs()).toBe(4);
      const task = startTask(["results.xml"], { feature: FEATURE });
      commitFile(task.worktree, "results.xml", report({ greets: "failed", waves: "failed" }));
      await taskClose(store, WORKER, allDone(store, task.id), context());
      expect((await asyncRefusal(() => open("standard"))).message).toContain('"suite.test.ts > greets"');
    });

    test("the result of a changed run is not taken again once the folder reads as before, by a later tip neither", async () => {
      const target = path.join(scratch, "made-by-the-run");
      await installed(`fs.writeFileSync(${JSON.stringify(target)}, "");`, "bun run test {base} {tip}");
      symlinkSync(target, modules("other", "link"));
      const base = git(project, "rev-parse", "main");
      const first = tip();
      for (let count = 1; count <= 2; count++) {
        expect((await open("standard")).reviewLine).toBeDefined();
        expect(ran()).toEqual(Array(count).fill(`run ${base} ${first}`));
        rmSync(target);
      }
      const task = startTask(["results.xml"], { feature: FEATURE });
      commitFile(task.worktree, "results.xml", report({ greets: "passed", waves: "passed" }));
      await taskClose(store, WORKER, allDone(store, task.id), context());
      expect((await open("standard")).tests!.results[0]).not.toHaveProperty("buildsOn");
      expect(ran().at(-1)).toBe(`run ${base} ${tip()}`);
    });

    test("the same change under `bun test ./tests` is refused", async () => {
      await installed("", `cp results.xml out.xml; echo run >> "$${LOG}"; echo x >> node_modules/other/state; bun test ./tests || true`);
      expect((await asyncRefusal(() => open("standard"))).message).toContain("the test environment or shared dependencies changed during the run");
      expect(runs()).toBe(1);
      appendFileSync(modules("other", "state"), "y");
      expect((await asyncRefusal(() => open("standard"))).message).toContain("changed during the run");
      expect(runs()).toBe(2);
    });
  });

  test("a later tip runs from the last clean one, a test it breaks refuses, and the pass, the waiver and every brief find the result", async () => {
    await branch({ greets: "passed", waves: "passed" }, { greets: "passed", waves: "passed" });
    const base = git(project, "rev-parse", "main");
    const named = `cp results.xml out.xml; echo "$(git rev-parse HEAD) {base} {tip}" >> "$${LOG}"`;
    writeSetting(store, HUMAN, "pr_tests", { command: named, report: "out.xml" });
    const ran = () => readFileSync(logged(), "utf8").trim().split("\n");
    /** Lands a task that sets the suite's outcomes; returns the new tip. */
    const land = async (cases: Outcomes) => {
      const task = startTask(["results.xml"], { feature: FEATURE });
      commitFile(task.worktree, "results.xml", report(cases));
      await taskClose(store, WORKER, allDone(store, task.id), context());
      return tip();
    };
    const first = tip();
    expect((await open("standard")).tests!.results[0]).not.toHaveProperty("buildsOn");
    const broken = await land({ greets: "failed" });
    expect((await asyncRefusal(() => open("standard"))).message).toContain('"suite.test.ts > greets"');
    const fixed = await land({ greets: "passed" });
    const { tests } = await open("standard");
    expect(tests!.results).toMatchObject([{ commit: fixed, base, passed: 1, baseNotRun: true, buildsOn: { commit: first, passed: 2 } }]);
    expect(tests!.means).toContain("started from an earlier clean commit of the branch (buildsOn)");
    const unreached = await land({});
    const last = await open("standard");
    expect(last.tests!.results).toMatchObject([{ commit: unreached, passed: 0, noTest: true, buildsOn: { commit: fixed, passed: 1, start: { commit: first, passed: 2 } } }]);
    expect(last.tests!.means).toContain("buildsOn.start");
    expect(last.tests!.means).toContain("nothing they can reach changed since that commit");
    expect(last.tests!.means).not.toContain("shows nothing");
    expect((await brief(reviewer())).tests).toEqual(last.tests!);
    expect((await hand()).covered).toBe(true);
    await featureWaive(store, HUMAN, { feature: FEATURE, reason: "seen" }, context());
    expect(ran()).toEqual([`${first} ${base} ${first}`, `${broken} ${first} ${broken}`, `${base} ${first} ${broken}`, `${fixed} ${first} ${fixed}`, `${unreached} ${fixed} ${unreached}`]);
  });

  describe("with a retry", () => {
    /** Sets a retry that copies `from` to the report and logs its files, and returns what the retries logged, one line each. */
    const retryFrom = (from: string) => {
      writeSetting(store, HUMAN, "pr_tests", { command: command(), report: "out.xml", retry: `cp ${from} out.xml; echo retry {files} >> "$${LOG}"` });
      return () => readFileSync(logged(), "utf8").trim().split("\n");
    };

    /** The report of the suite file with `cases`, and of another whose test passes, so that no more than half of the files fail. */
    const besideOther = (cases: Outcomes) => report(cases).replace("</testsuites>", '<testsuite name="other.test.ts"><testcase name="rests"/></testsuite></testsuites>');

    test("a test that passes the second time opens the review, every brief names it, the base does not run, and the record times both runs", async () => {
      await branch({ greets: "passed" }, besideOther({ greets: "failed", waves: "passed" }), false, { "again.xml": report({ greets: "passed" }) });
      const ran = retryFrom("again.xml");
      const { tests } = await open("standard");
      expect(tests!.results).toMatchObject([{ passed: 3, baseNotRun: true, failingOnBoth: [], flaky: ["suite.test.ts > greets"] }]);
      expect(tests!.means).toContain("Those in flaky failed at the tip and passed");
      expect((await brief(reviewer())).tests).toEqual(tests!);
      expect((await hand()).covered).toBe(true);
      expect(ran()).toEqual(["run", "retry suite.test.ts"]);
      expect(store.listSuiteRuns(feature().id)).toMatchObject([{ at: "tip", problem: null }, { at: "tip", problem: null }]);
    });

    test("a test that fails twice and passed on the base refuses, saying so, with no whole run at the base", async () => {
      await branch({ greets: "passed", waves: "failed" }, besideOther({ greets: "failed", waves: "failed" }), false);
      const ran = retryFrom("results.xml");
      const { message } = await asyncRefusal(() => open("standard"));
      expect(message).toContain('"suite.test.ts > greets". Each failed twice at the tip');
      expect(message).not.toContain("waves");
      expect(ran()).toEqual(["run", "retry suite.test.ts", "retry suite.test.ts"]);
      expect(store.listSuiteRuns(feature().id).map(({ at }) => at)).toEqual(["tip", "tip", "base"]);
    });
  });

  test("the answers of a panel carry the result too", async () => {
    const tests = await opened("panel");
    const run = store.appendRun(reviewer(A), { role: "reviewer", featureId: feature().id });
    await reviewRecord(store, reviewer(A), { feature: FEATURE, commit: tip(), verdict: "fail", blocking: ["one"], checklist: doneMarks(verdictItems(A)) }, context());
    store.endRun(reviewer(A), run, { outcome: "finished" });
    await hand(B);
    expect(await brief(reviewer(B))).toMatchObject({ panel: { part: "answer" }, tests });
    expect(runs()).toBe(2);
  });

  test("the pass reuses the result, and runs the tests when it is gone", async () => {
    await opened("standard");
    expect((await hand()).covered).toBe(true);
    expect(runs()).toBe(2);
    const checklist = verdictItems(A);
    rmSync(path.join(project, ".tmb", "pr-tests"), { recursive: true });
    store.appendRun(reviewer(), { role: "reviewer", featureId: feature().id });
    await reviewRecord(store, reviewer(), { feature: FEATURE, commit: tip(), verdict: "pass", checklist: doneMarks(checklist) }, context());
    expect(runs()).toBe(4);
  });

  test("a named reviewer can record a pass after the opening result disappears", async () => {
    await clean();
    const reading = await brief(PLANNER);
    expect(reading.spawnName).toBe("feat_goal");
    const early = await brief(reviewer());
    const opened = await open("standard");
    expect(opened.spawnName).toBe("feat_goal");
    const read = await brief(reviewer());
    expect(read.worktree).toBe(opened.worktree);
    store.appendRun(reviewer(), { role: "reviewer", featureId: feature().id, spawnName: opened.spawnName });
    rmSync(path.join(project, ".tmb", "pr-tests"), { recursive: true });
    const verdict = await reviewRecord(store, reviewer(), { feature: FEATURE, commit: tip(), verdict: "pass", checklist: doneMarks(read.checklist!) }, context());
    expect(verdict.covered).toBe(true);
    expect(runs()).toBe(4);
    expect(early.reviewInstructions).toContain("without recording a verdict");
    expect(read.reviewInstructions).toBeUndefined();
  });

  const bad = [
    { what: "a new failure", atTip: { greets: "failed" } as Outcomes, says: '"suite.test.ts > greets"' },
    { what: "a missing test", atTip: report({ other: "passed" }, "other.test.ts"), says: '"suite.test.ts > greets"' },
    { what: "a report tmb cannot read", atTip: "not a report\n", says: "does not parse as JUnit XML" },
  ];
  for (const { what, atTip, says } of bad) {
    test(`${what} refuses, stores no panel, and the next brief gives only a reading name`, async () => {
      await branch({ greets: "passed" }, atTip);
      // A test file that crashes on load leaves its tests out of the report, and only the exit code tells.
      if (what === "a missing test") writeSetting(store, HUMAN, "pr_tests", { command: `${command()}; exit 1`, report: "out.xml" });
      const { message } = await asyncRefusal(() => open("panel"));
      expect(message).toStartWith("the review was not opened: ");
      expect(message).toContain(says);
      expect(message).toContain(`The planner fixes ${what === "a report tmb cannot read" ? "it" : "them"} in a task on ${FEATURE}`);
      expect(feature().panel).toBeNull();
      expect(startsOf(await brief(PLANNER))).toEqual(["feat_goal"]);
    });
  }

  test("the call's other checks come first, so none runs a suite", async () => {
    await clean();
    expect((await asyncRefusal(() => brief(PLANNER, { feature: FEATURE, review: "panel" }))).message).toContain("ask the user first");
    const task = startTask(["b.txt"], { feature: FEATURE });
    for (const review of REVIEWS) expect((await asyncRefusal(() => open(review))).message).toContain(task.id);
    commitFile(task.worktree, "b.txt");
    await taskClose(store, WORKER, allDone(store, task.id), context());
    const made = tip();
    git(project, "update-ref", `refs/heads/${FEATURE}`, git(project, "commit-tree", `${made}^{tree}`, "-p", made, "-m", "stray"));
    for (const review of REVIEWS) expect((await asyncRefusal(() => open(review))).message).toContain(`the last tip tmb made is ${made}`);
    git(project, "update-ref", `refs/heads/${FEATURE}`, made);
    commitFile(project, "moved.txt");
    for (const review of REVIEWS) {
      const { message } = await asyncRefusal(() => open(review));
      expect(message).toContain("does not hold the tip of its base branch");
      // The project has no remote.
      expect(message).toContain(`Merge the local base branch main into ${FEATURE}, then the branch is reviewed at its new tip`);
      expect(message).not.toMatch(/fetch|push|pull request/u);
    }
    expect(runs()).toBe(0);
  });

  // A panel is refused for an open task and a moved base where it opens too, which panel-review.test.ts holds.
  const changes = [
    { reviews: ["deep"], what: "a task opened", change: () => startTask(["b.txt"], { feature: FEATURE }), says: "not done or abandoned" },
    { reviews: ["deep"], what: "the base moved", change: () => commitFile(project, "moved.txt"), says: "does not hold the tip of its base branch" },
    { reviews: ["panel", "deep"], what: "the tip moved", change: () => mergeIntoTip(), says: "while its tests ran" },
  ];
  const mergeIntoTip = () => {
    commitFile(project, "moved.txt", `after ${runs()} runs\n`);
    mergeInto(project, path.join(scratch, "holder"), FEATURE);
  };
  for (const { reviews, what, change, says } of changes) {
    test(`${reviews.join(" and ")}: ${what} while the tests ran refuses, and stores no panel`, async () => {
      await clean();
      for (const review of reviews) {
        const ranBefore = runs();
        const pending = asyncRefusal(() => open(review));
        while (runs() === ranBefore) await Bun.sleep(5);
        change();
        expect((await pending).message).toContain(says);
        expect(feature().panel).toBeNull();
      }
    });
  }

  test("a panel whose result is gone runs them again against the base its commit holds, wherever the base went", async () => {
    const tests = await opened("panel");
    rmSync(path.join(project, ".tmb", "pr-tests"), { recursive: true });
    commitFile(project, "moved.txt");
    expect(startsOf(await brief(PLANNER))).toEqual([]);
    const again = await open("panel");
    expect(again.tests).toEqual(tests);
    expect(startsOf(again).length).toBeGreaterThan(0);
    expect(runs()).toBe(4);
  });
});

describe("a run whose shared folder was withheld, since the lockfiles differ", () => {
  const kept = { greets: "passed", waves: "failed" } as const;
  const regressed = { greets: "failed", waves: "failed" } as const;
  /** Gives the suite's outcomes with node_modules there, and fails every test without it. */
  const needsPackages = "if [ -d node_modules ]; then cp results.xml out.xml; else cp none.xml out.xml; fi";

  /** The feature branch with `atTip`, a main folder whose lockfile fits neither the tip nor the base, and `run` as the pr_tests command. */
  async function withheld(atTip: Outcomes, run: string, folders = ["node_modules"]): Promise<void> {
    await branch(kept, atTip, false, { "bun.lock": "new\n", "none.xml": report({ greets: "failed", waves: "failed" }) });
    writeFileSync(path.join(project, "bun.lock"), "old\n");
    for (const folder of folders) mkdirSync(path.join(project, folder));
    writeSetting(store, HUMAN, "shared_folders", folders);
    writeSetting(store, HUMAN, "pr_tests", { command: `echo run >> "$${LOG}"; ${run}`, report: "out.xml" });
  }

  test("refuses, a waiver too, when the folder is still missing, though the new failure looks like an old one, and names that failure once the command makes the folder", async () => {
    await withheld(regressed, needsPackages);
    const { message } = await asyncRefusal(() => open("panel"));
    expect(message).toStartWith("the review was not opened: tmb cannot compare the tests");
    expect(message).toContain("node_modules is still missing");
    expect(message).toContain("bun.lock differs");
    expect(message).toContain("the pr_tests command must install the dependencies when the folder is missing");
    expect(feature().panel).toBeNull();
    expect(startsOf(await brief(PLANNER))).toEqual(["feat_goal"]);
    const waiver = await asyncRefusal(() => featureWaive(store, HUMAN, { feature: FEATURE, reason: "urgent" }, context()));
    expect(waiver.message).toContain("node_modules is still missing");
    // With the folder made, the failure is seen as the new one it is.
    writeSetting(store, HUMAN, "pr_tests", { command: `mkdir -p node_modules; ${needsPackages}`, report: "out.xml" });
    expect((await asyncRefusal(() => open("panel"))).message).toContain('"suite.test.ts > greets"');
  });

  test("refuses when no test failed either, and the next opening runs the command again", async () => {
    await withheld(kept, "cp results.xml out.xml");
    for (const ran of [1, 2]) {
      expect((await asyncRefusal(() => open("standard"))).message).toContain("node_modules is still missing");
      expect(runs()).toBe(ran);
    }
  });

  test("a command that makes the folder opens the review", async () => {
    await withheld(kept, `mkdir -p node_modules; ${needsPackages}`);
    const given = await open("standard");
    expect(given.reviewLine).toBeDefined();
    expect(given.tests!.results).toMatchObject([{ passed: 1, failingOnBoth: ["suite.test.ts > waves"] }]);
  });

  test("names only the folders the command did not make", async () => {
    await withheld(kept, "mkdir node_modules; cp results.xml out.xml", ["node_modules", "vendor"]);
    const { message } = await asyncRefusal(() => open("standard"));
    expect(message).toContain("vendor is still missing");
    expect(message).not.toContain("node_modules");
  });

  test("a command that makes the lockfiles equal, and not the folder, is still refused", async () => {
    await withheld(regressed, `cp '${path.join(project, "bun.lock")}' bun.lock; ${needsPackages}`);
    expect((await asyncRefusal(() => open("standard"))).message).toContain("bun.lock differs");
  });

  test("a command that wrote no report gives both reasons", async () => {
    await withheld(kept, "echo no packages");
    const { message } = await asyncRefusal(() => open("standard"));
    expect(message).toContain("node_modules is still missing");
    expect(message).toContain("wrote no report at out.xml");
    expect(message).toContain("no packages");
  });
});

describe("a project in a subfolder of its repo", () => {
  const outcomes = { greets: "passed", waves: "failed" } as const;
  const writeReport = "cp results.xml out.xml";

  const PACKAGE = path.join("node_modules", "left-pad");
  const OPENS = [{ passed: 1, failingOnBoth: ["suite.test.ts > waves"] }];

  /**
   * Has `check` open standard reviews for the project in `app` of the repo, whose main folder has a package in node_modules and
   * `mainLock` as its lockfile: `opens` opens one with `run` as the tests' command, which no earlier opening ran.
   */
  async function inSubfolder(mainLock: string, check: (opens: (run: string) => Promise<FeatureBrief>) => Promise<void>): Promise<void> {
    const projectDir = path.join(project, "app");
    commitFile(project, "app/bun.lock", "new\n");
    commitFile(project, "app/results.xml", report(outcomes));
    const made = openCopiedProjectStore(projectDir);
    if (!made.ok) throw made.error;
    const own = made.store;
    try {
      const at = { projectDir, toolCatalog: toolCatalog() };
      writeSetting(own, HUMAN, "base_branch", "main");
      writeSetting(own, HUMAN, "checks", ["true"]);
      featureStart(own, HUMAN, { name: FEATURE }, at);
      const { id } = issueCreate(own, HUMAN, { title: "The goal" });
      const task = taskStart(own, PLANNER, { issue_id: id, kind: "code", intent: "Change results.xml", files: ["results.xml"], criteria: ["SC1"], feature: FEATURE }, at);
      commitFile(task.worktree, "app/results.xml", `${report(outcomes)}\n`);
      await taskClose(own, WORKER, allDone(own, task.id), at);
      writeFileSync(path.join(projectDir, "bun.lock"), mainLock);
      mkdirSync(path.join(projectDir, PACKAGE), { recursive: true });
      writeFileSync(path.join(projectDir, PACKAGE, "index.js"), "");
      writeSetting(own, HUMAN, "shared_folders", ["node_modules"]);
      await check(async (run) => {
        writeSetting(own, HUMAN, "pr_tests", { command: run, report: "out.xml" });
        return (await featureBriefOnGraph(own, PLANNER, asked("standard"), at)) as FeatureBrief;
      });
    } finally {
      own.close();
    }
  }

  /** A command that makes the folder opens the review, in the project's folder or at the repo's top. */
  async function opensWhereMade(opens: (run: string) => Promise<FeatureBrief>): Promise<void> {
    const given = await opens(`mkdir node_modules; ${writeReport}`);
    expect(given.reviewLine).toBeDefined();
    expect(given.tests!.results).toMatchObject(OPENS);
    expect((await opens(`mkdir ../node_modules; ${writeReport}`)).reviewLine).toBeDefined();
  }

  test("equal lockfiles: a command that makes the folder, in the project's folder or at the repo's top, or makes none opens the review, with the main folder's packages linked", async () => {
    await inSubfolder("new\n", async (opens) => {
      await opensWhereMade(opens);
      const given = await opens(`test -L node_modules/left-pad && test -f node_modules/left-pad/index.js && ${writeReport}`);
      expect(given.reviewLine).toBeDefined();
      expect(given.tests!.results).toMatchObject(OPENS);
    });
  });

  test("differing lockfiles: a command that makes the folder, in the project's folder or at the repo's top, opens the review, and one that makes none is refused, naming it", async () => {
    await inSubfolder("old\n", async (opens) => {
      expect((await asyncRefusal(() => opens(writeReport))).message).toContain("node_modules is still missing");
      await opensWhereMade(opens);
    });
  });
});

describe("a brief read without a clean result", () => {
  test("gives the planner a title for a reading start and tells the reviewer to report without a verdict", async () => {
    await clean();
    const read = await brief(PLANNER);
    expect(startsOf(read)).toEqual(["feat_goal"]);
    for (const given of [read, await brief(reviewer()), await brief(reviewer(), { feature: FEATURE, review: "deep" })]) {
      expect(given).toMatchObject({ worktree: null, projectFolder: null, checklist: [], reviewInstructions: expect.stringContaining("without recording a verdict"), tests: { results: [], noCleanResult: ["standard"], means: expect.stringContaining("the planner opens the review") } });
    }
    expect(startsOf(await brief(reviewer()))).toEqual([]);
    expect(runs()).toBe(0);
    expect(store.openRuns("reviewer")).toEqual([]);
    store.appendRun(reviewer(), { role: "reviewer", featureId: feature().id, spawnName: read.spawnName });
    expect(store.listFeatureReviews(feature().id)).toEqual([]);
    const opened = await open("standard");
    const result = await reviewRecord(store, reviewer(), { feature: FEATURE, commit: tip(), verdict: "pass", checklist: doneMarks(opened.checklist!) }, context());
    expect(result.covered).toBe(true);
  });

  test("gives a panel's reviewer nothing of the panel or of earlier reviews", async () => {
    await opened("panel");
    rmSync(path.join(project, ".tmb", "pr-tests"), { recursive: true });
    const read = await brief(reviewer(B));
    expect(read).toMatchObject({ worktree: null, checklist: [], reviews: [], tests: { results: [] } });
    expect(read.panel).toBeUndefined();
  });
});

describe("a project that names no suite", () => {
  test("opens each review and reads as before, and each brief says that none ran", async () => {
    await branch({ greets: "passed" }, { greets: "failed" }, false);
    for (const review of REVIEWS) {
      const opened = await open(review);
      expect(startsOf(opened).length).toBeGreaterThan(0);
      const read = await brief(reviewer());
      expect(existsSync(read.worktree!)).toBe(true);
      for (const given of [opened, read]) expect(given.tests).toEqual({ results: [], noCleanResult: [], noTestsSet: REVIEWS.slice(0, REVIEWS.indexOf(review) + 1), means: expect.stringContaining("names no full suite") });
      expect(runs()).toBe(0);
    }
  });

  test("an open task still leaves the planner its brief", async () => {
    await branch({ greets: "passed" }, { greets: "passed" }, false);
    startTask(["b.txt"], { feature: FEATURE });
    expect(startsOf(await open("deep")).length).toBeGreaterThan(0);
  });
});

describe("why the tests refused a review, in the next brief", () => {
  /** The brief without a review, as another call's own store reads it. */
  const readFresh = async (): Promise<FeatureBrief> => {
    const made = openCopiedProjectStore(project);
    if (!made.ok) throw made.error;
    try {
      return (await featureBriefOnGraph(made.store, PLANNER, { feature: FEATURE }, context())) as FeatureBrief;
    } finally {
      made.store.close();
    }
  };
  const TIME = expect.stringMatching(/^\d{4}-\d\d-\d\dT/);
  const passing = () => `${logged()}.passing`;
  /** The suite gives the tip's report, or the one at passing() once a test wrote it. */
  const flaky = () => `cp results.xml out.xml; if [ -f "$${LOG}.passing" ]; then cp "$${LOG}.passing" out.xml; fi; echo run >> "$${LOG}"`;

  test("failed tests are named, a second opening runs them again with no reason beside it, and a pass removes the reason", async () => {
    await branch({ greets: "passed" }, { greets: "failed" });
    const suite = { command: `${flaky()}; while [ -f "$${LOG}.hold" ]; do sleep 0.05; done`, report: "out.xml" };
    writeSetting(store, HUMAN, "pr_tests", suite);
    await asyncRefusal(() => open("standard"));
    const refused = await readFresh();
    expect(refused.reviewLine).toBeUndefined();
    expect(refused.tests!.refused).toEqual([{ strategy: "standard", at: TIME, failed: ["suite.test.ts > greets"] }]);
    expect(refused.tests!.means).toContain("Those in refused stopped the last opening at this tip");

    const before = runs();
    writeFileSync(passing(), report({ greets: "passed" }));
    writeFileSync(`${logged()}.hold`, "");
    const again = open("standard");
    try {
      while (runs() === before) await Bun.sleep(20);
      expect((await readFresh()).tests).not.toHaveProperty("refused");
    } finally {
      rmSync(`${logged()}.hold`);
    }
    expect((await again).tests!.results).toMatchObject([{ strategy: "standard", passed: 1 }]);
    expect(runs()).toBe(before + 1);
    const { tests } = await readFresh();
    expect(tests).not.toHaveProperty("refused");
    expect(tests!.means).not.toContain("refused");
  });

  test("tests missing from the tip's report are named", async () => {
    // suite.test.ts reports no test at the tip, and the command exits non-zero, as when a file crashes on load.
    await branch({ greets: "passed" }, `${report({ other: "passed" }, "other.test.ts")}\n`);
    writeSetting(store, HUMAN, "pr_tests", { command: `${command()}; exit 1`, report: "out.xml" });
    await asyncRefusal(() => open("standard"));
    expect((await readFresh()).tests!.refused).toEqual([{ strategy: "standard", at: TIME, missing: ["suite.test.ts > greets"] }]);
  });

  test("a run stopped by its time limit gives that problem", async () => {
    await branch({ greets: "passed" }, { greets: "passed" });
    writeSetting(store, HUMAN, "pr_tests", { command: "sleep 10 && cp results.xml out.xml", report: "out.xml" });
    await asyncRefusal(() => featureBriefOnGraph(store, PLANNER, asked("standard"), { ...context(), prTestsTimeoutMs: 1000 }));
    expect((await readFresh()).tests!.refused).toEqual([{ strategy: "standard", at: TIME, problem: expect.stringContaining("stopped after the 1 s time limit") }]);
  });

  test("a run that waits for a place says since when and behind which runs, and the wait counts neither as its time nor to its limit", async () => {
    await branch({ greets: "passed" }, { greets: "passed" });
    const testPlaces = { folder: path.join(scratch, "places"), count: 1 };
    const placed = { ...context(), testPlaces, prTestsTimeoutMs: 1_500 };
    const read = async () => (await featureBriefOnGraph(store, PLANNER, { feature: FEATURE }, placed)) as FeatureBrief;
    const theirs = await takeTestPlace(testPlaces, { project: "shop", branch: "feat/cart", feature: "theirs", limitMs: 60_000 });
    const began = Date.now();
    const opening = featureBriefOnGraph(store, PLANNER, asked("standard"), placed);
    let freed = 0;
    try {
      await Bun.sleep(2_000);
      const { tests } = await read();
      expect(tests!.waiting).toEqual({ since: TIME, waitsFor: [{ project: "shop", branch: "feat/cart" }] });
      expect(Date.parse(tests!.waiting!.since)).toBeGreaterThanOrEqual(began);
      expect(tests!.means).toContain("waits for a place on this machine");
      expect(store.listSuiteRuns(feature().id)).toEqual([]);
      expect(runs()).toBe(0);
    } finally {
      freed = Date.now();
      theirs.release();
    }
    expect(((await opening) as FeatureBrief).tests!.results).toMatchObject([{ passed: 1 }]);
    const [recorded] = store.listSuiteRuns(feature().id);
    expect(Date.parse(recorded!.startedAt)).toBeGreaterThanOrEqual(freed);
    expect((await read()).tests).not.toHaveProperty("waiting");
  });

  test("a reason that cannot be written hides no refusal", async () => {
    await branch({ greets: "passed" }, { greets: "failed" });
    const folder = path.join(project, ".tmb", "pr-tests", "refused");
    mkdirSync(path.dirname(folder), { recursive: true });
    writeFileSync(folder, "");
    expect((await asyncRefusal(() => open("standard"))).message).toContain('"suite.test.ts > greets"');
    expect((await readFresh()).tests).not.toHaveProperty("refused");
    rmSync(folder);
    await asyncRefusal(() => open("standard"));
    expect((await readFresh()).tests!.refused).toMatchObject([{ failed: ["suite.test.ts > greets"] }]);
  });
});

describe("tests of each strategy's own", () => {
  type Part = (typeof REVIEWS)[number];
  const suite = (part: Part) => ({ command: `cp ${part}.xml out.xml; echo ${part} >> "$${LOG}"`, report: "out.xml" });
  /** The suites run so far, in order: once at the tip, and again at its base when the tip's run was not clean. */
  const ran = () => (existsSync(logged()) ? readFileSync(logged(), "utf8").trim().split("\n") : []);
  const strategies = async (review: string) => (await open(review)).tests!.results.map(({ strategy }) => strategy);
  const isOpen = async (actor: Actor) => (await brief(actor)).reviewLine !== undefined;

  /** A branch, its task picked for `pick`, whose suites of `parts` pass but for the tests that `atTip` gives on the tip. */
  async function branchOf({ parts = REVIEWS, pick = "standard", base = {}, atTip = {} }: { parts?: readonly Part[]; pick?: string; base?: Partial<Record<Part, Outcomes>>; atTip?: Partial<Record<Part, Outcomes>> } = {}): Promise<void> {
    await preparedProject("review-opening's branch of parts", [pick, base, atTip], async () => {
      for (const part of REVIEWS) commitFile(project, `${part}.xml`, report(base[part] ?? { [part]: "passed" }));
      commitFile(project, "suite.test.ts");
      featureStart(store, HUMAN, { name: FEATURE }, context());
      const task = startTask(["work.ts"], { feature: FEATURE, review: pick, review_reason: "its risk" });
      commitFile(task.worktree, "work.ts");
      for (const [part, outcomes] of Object.entries(atTip)) commitFile(task.worktree, `${part}.xml`, report(outcomes));
      await taskClose(store, WORKER, allDone(store, task.id), context());
    });
    writeSetting(store, HUMAN, "pr_tests", { ...(parts.includes("standard") ? suite("standard") : {}), ...(parts.includes("deep") ? { deep: suite("deep") } : {}), ...(parts.includes("panel") ? { panel: suite("panel") } : {}) });
  }

  test("a panel runs its own and those below, in order", async () => {
    const tests = await opened("panel", branchOf);
    expect(ran()).toEqual([...REVIEWS]);
    expect(tests.results.map(({ strategy, command, passed }) => ({ strategy, command, passed }))).toEqual(REVIEWS.map((part) => ({ strategy: part, command: suite(part).command, passed: 1 })));
    expect(tests.noCleanResult).toEqual([]);
  });

  test("raising the strategy at one commit runs only what is added, and every brief then shows it", async () => {
    await branchOf();
    expect(await strategies("standard")).toEqual(["standard"]);
    expect(await strategies("deep")).toEqual(["standard", "deep"]);
    expect(ran()).toEqual(["standard", "deep"]);
    expect((await brief(reviewer())).tests).toMatchObject({ results: [{ strategy: "standard" }, { strategy: "deep" }], noCleanResult: ["panel"] });
    expect(await strategies("panel")).toEqual([...REVIEWS]);
    expect(ran()).toEqual([...REVIEWS]);
  });

  test("the first new failure stops the opening, naming its part, how to try a flaky one and then who fixes it, and the suites before it are kept", async () => {
    await branchOf({ atTip: { deep: { deep: "failed" } } });
    const { message } = await asyncRefusal(() => open("panel"));
    expect(message).toStartWith("the review was not opened: ");
    expect(message).toContain('"suite.test.ts > deep"');
    expect(message).toContain("pr_tests.deep");
    const flaky = message.indexOf("A failure that looks flaky can be tried by opening the review again");
    expect(flaky).toBeGreaterThan(0);
    expect(message.indexOf(`The planner fixes them in a task on ${FEATURE}`)).toBeGreaterThan(flaky);
    expect(ran()).toEqual(["standard", "deep", "deep"]);
    expect(feature().panel).toBeNull();
    expect(await strategies("standard")).toEqual(["standard"]);
    expect(ran()).toEqual(["standard", "deep", "deep"]);
  });

  test("the pick counts when it is stricter than the review asked for, in the opening, the brief and the pass", async () => {
    await branchOf({ pick: "deep" });
    expect(await strategies("standard")).toEqual(["standard", "deep"]);
    const checklist = verdictItems(A);
    rmSync(path.join(project, ".tmb", "pr-tests"), { recursive: true });
    expect(await isOpen(reviewer())).toBe(false);
    store.appendRun(reviewer(), { role: "reviewer", featureId: feature().id });
    await reviewRecord(store, reviewer(), { feature: FEATURE, commit: tip(), verdict: "pass", checklist: doneMarks(checklist) }, context());
    expect(ran()).toEqual(["standard", "deep", "standard", "deep"]);
  });

  test("a deep pick with only the standard tests clean opens no reviewer's brief, and refuses the pass on a new failure", async () => {
    await branchOf({ pick: "deep", atTip: { deep: { deep: "failed" } } });
    await asyncRefusal(() => open("deep"));
    const read = await brief(reviewer());
    expect(read).toMatchObject({ worktree: null, checklist: [], tests: { results: [{ strategy: "standard" }], noCleanResult: ["deep", "panel"] } });
    writeSetting(store, HUMAN, "pr_tests", suite("standard"));
    const { checklist } = await brief(reviewer());
    writeSetting(store, HUMAN, "pr_tests", { ...suite("standard"), deep: suite("deep") });
    store.appendRun(reviewer(), { role: "reviewer", featureId: feature().id });
    const { message } = await asyncRefusal(() => reviewRecord(store, reviewer(), { feature: FEATURE, commit: tip(), verdict: "pass", checklist: doneMarks(checklist!) }, context()));
    expect(message).toStartWith("the pass was not recorded: ");
    expect(message).toContain('"suite.test.ts > deep"');
    expect(store.listFeatureReviews(feature().id)).toEqual([]);
  });

  test("two parts with one command and different reports each run and compare, so a new failure in the later refuses the opening and the pass", async () => {
    await branchOf({ pick: "deep", atTip: { deep: { deep: "failed" } } });
    const both = `cp standard.xml a.xml; cp deep.xml b.xml; echo both >> "$${LOG}"`;
    writeSetting(store, HUMAN, "pr_tests", { command: both, report: "a.xml" });
    await open("deep");
    const { checklist } = await brief(reviewer());
    writeSetting(store, HUMAN, "pr_tests", { command: both, report: "a.xml", deep: { command: both, report: "b.xml" } });
    const { message } = await asyncRefusal(() => open("deep"));
    expect(message).toStartWith("the review was not opened: ");
    expect(message).toContain('"suite.test.ts > deep"');
    expect((await brief(PLANNER)).tests).toMatchObject({ results: [{ strategy: "standard" }], noCleanResult: ["deep"] });
    store.appendRun(reviewer(), { role: "reviewer", featureId: feature().id });
    const pass = await asyncRefusal(() => reviewRecord(store, reviewer(), { feature: FEATURE, commit: tip(), verdict: "pass", checklist: doneMarks(checklist!) }, context()));
    expect(pass.message).toStartWith("the pass was not recorded: ");
    expect(pass.message).toContain('"suite.test.ts > deep"');
    expect(store.listFeatureReviews(feature().id)).toEqual([]);
  });

  /** A reviewer's pass at the tip, with the checklist of `from`. */
  async function pass({ checklist }: Pick<FeatureBrief, "checklist"> = { checklist: verdictItems(A) }) {
    store.appendRun(reviewer(), { role: "reviewer", featureId: feature().id });
    return await reviewRecord(store, reviewer(), { feature: FEATURE, commit: tip(), verdict: "pass", checklist: doneMarks(checklist!) }, context());
  }
  /** Closes a task on the branch that writes `file`. */
  async function land(file: string, text: string): Promise<void> {
    const task = startTask([file], { feature: FEATURE });
    commitFile(task.worktree, file, text);
    await taskClose(store, WORKER, allDone(store, task.id), context());
  }

  test("a raise to deep whose tests fail holds at that tip and at later ones, until the deep tests are clean", async () => {
    await branchOf({ atTip: { deep: { deep: "failed" } } });
    const standard = await open("standard");
    expect(standard.review).toMatchObject({ value: "standard", opened: { value: "standard" } });
    await asyncRefusal(() => open("deep"));
    expect(feature().openedReview).toBe("deep");
    const refusesBoth = async (from: FeatureBrief) => {
      for (const actor of [PLANNER, reviewer()]) {
        const read = await brief(actor);
        expect(startsOf(read)).toEqual(actor === PLANNER ? ["feat_goal"] : []);
        expect(read).toMatchObject({ worktree: null, checklist: [], review: { value: "deep", opened: { value: "deep", why: expect.stringContaining("the planner opened a deep review") } } });
      }
      expect((await asyncRefusal(() => pass(from))).message).toContain('"suite.test.ts > deep"');
    };
    await refusesBoth(standard);
    git(project, "worktree", "remove", "--force", standard.worktree!);
    await land("more.txt", "more\n");
    await refusesBoth(standard);
    await land("deep.xml", `${report({ deep: "passed" })}\n`);
    expect(startsOf(await brief(PLANNER))).toEqual(["feat_goal"]);
    expect(startsOf(await open("deep")).length).toBeGreaterThan(0);
    expect((await pass()).covered).toBe(true);
  });

  test("asking for standard replaces an earlier deep, never the tasks' pick", async () => {
    await branchOf({ atTip: { deep: { deep: "failed" } } });
    await asyncRefusal(() => open("deep"));
    const standard = await open("standard");
    expect(startsOf(standard).length).toBeGreaterThan(0);
    expect((await brief(PLANNER)).review.value).toBe("standard");
    expect((await pass()).covered).toBe(true);
    const task = startTask(["b.txt"], { feature: FEATURE, review: "deep", review_reason: "its risk" });
    commitFile(task.worktree, "b.txt");
    await taskClose(store, WORKER, allDone(store, task.id), context());
    await asyncRefusal(() => open("standard"));
    expect((await brief(PLANNER)).review).toMatchObject({ value: "deep", opened: { value: "standard" } });
  });

  test("a panel leaves the opened review as it was, and a reviewer's ask or a refused call writes none", async () => {
    await opened("panel", branchOf);
    const held = feature();
    expect(held).toMatchObject({ openedReview: null, panel: { commit: tip() } });
    await brief(reviewer(), { feature: FEATURE, review: "deep" });
    expect(feature()).toEqual(held);
    const run = store.appendRun(reviewer(), { role: "reviewer", featureId: held.id });
    expect((await asyncRefusal(() => open("deep"))).message).toContain("cannot end");
    expect(feature()).toEqual(held);
    store.endRun(reviewer(), run, { outcome: "finished" });
    await open("deep");
    expect(feature()).toMatchObject({ openedReview: "deep", panel: null });
  });

  describe("a stray or blank approval changes nothing", () => {
    const APPROVALS = ["yes", "", " "];
    const [BESIDE_PANEL, ALONE] = [true, false];
    /** The branch's panel, or none, and as the opened review another than `review`, for a call that asks for `review`. */
    const row = (beside: boolean, panel: Panel, review?: string) => ({ panel: beside ? panel : null, openedReview: review === "deep" ? ("standard" as const) : ("deep" as const) });

    test("in what the call does to the panel, with a standard, a deep or no review, at a tip with a panel or none", async () => {
      await opened("panel", branchOf);
      const panel = feature().panel!;
      for (const review of ["standard", "deep", undefined] as const) {
        for (const beside of [BESIDE_PANEL, ALONE]) {
          const change = (approval?: string) => panelChangeOf(store, new ReviewBaseRule(store), project, PLANNER, { ...feature(), ...row(beside, panel, review) }, tip(), { review, approval });
          expect(change()).toBe(review !== undefined && beside ? null : undefined);
          for (const approval of APPROVALS) expect(change(approval)).toBe(change());
        }
      }
    });

    // A blank approval goes through the whole tool in one case, for the check of its input.
    for (const [review, beside, approvals] of [["standard", BESIDE_PANEL, ["yes", ""]], ["deep", ALONE, ["yes"]], [undefined, ALONE, ["yes"]]] as const) {
      test(`in the whole answer and the row it leaves, with ${review ?? "no"} review at a tip with ${beside ? "a panel" : "none"}`, async () => {
        await opened("panel", branchOf);
        const before = row(beside, feature().panel!, review);
        /** The answer to `extra` beside the review, and the row it leaves, from the same row each time; without the review's time, which grows while the calls run. */
        const outcomeOf = async (extra: Record<string, unknown>) => {
          store.updateFeature(PLANNER, feature().id, before);
          const { took: _took, ...answer } = await brief(PLANNER, { feature: FEATURE, ...(review === undefined ? {} : { review }), ...extra });
          const { updatedAt: _, ...left } = feature();
          return { answer, left };
        };
        const without = await outcomeOf({});
        expect(without.left).toMatchObject(review === undefined ? before : { panel: null, openedReview: review });
        for (const approval of approvals) expect(await outcomeOf({ approval })).toEqual(without);
      });
    }
  });

  test("a panel with a missing or blank approval is refused before any suite runs, and writes nothing", async () => {
    await branchOf();
    await brief(PLANNER);
    const before = feature();
    for (const extra of [{}, { approval: "" }, { approval: " " }]) {
      expect((await asyncRefusal(() => brief(PLANNER, { feature: FEATURE, review: "panel", ...extra }))).message).toContain("ask the user first");
      expect(feature()).toEqual(before);
    }
    expect(ran()).toEqual([]);
    expect(existsSync(path.join(project, ".tmb", "pr-tests"))).toBe(false);
  });

  /**
   * Has the deep suite, once it logged its run, hold it until `count` calls wait for it at once: a refused result is used by
   * the calls that waited for that run alone. It lets go by itself after some 20 s, so a failure leaves no process behind.
   */
  function holdDeepUntilWaitedFor(count: number) {
    const go = path.join(scratch, "go");
    const deadline = Math.floor(Date.now() / 1000) + 20;
    const wait = `while [ ! -e '${go}' ] && [ "$(date +%s)" -lt ${deadline} ]; do /bin/sleep 0.1; done`;
    writeSetting(store, HUMAN, "pr_tests", { ...suite("standard"), deep: { ...suite("deep"), command: `${suite("deep").command}; ${wait}` } });
    const sleep = Bun.sleep;
    let waiting = 0;
    // A waiting call sleeps between its looks, and nothing else in these calls does.
    return spyOn(Bun, "sleep").mockImplementation(async (ms) => {
      if (!ran().includes("deep")) return await sleep(ms);
      waiting += 1;
      if (waiting === count) writeFileSync(go, "");
      await sleep(ms);
      waiting -= 1;
    });
  }

  test("overlapping openings of one tip run each suite once, and a new failure refuses them all", async () => {
    await branchOf({ atTip: { deep: { deep: "failed" } } });
    const sleeping = holdDeepUntilWaitedFor(2);
    const calls = await Promise.allSettled([open("deep"), open("deep"), open("deep")]).finally(() => sleeping.mockRestore());
    expect(calls.map(({ status }) => status)).toEqual(["rejected", "rejected", "rejected"]);
    for (const call of calls) expect(String((call as PromiseRejectedResult).reason.message)).toContain('"suite.test.ts > deep"');
    expect(ran()).toEqual(["standard", "deep", "deep"]);
    // What a refused comparison read is not used again: the tip's suite runs anew, as for a flaky test.
    await asyncRefusal(() => open("deep"));
    expect(ran()).toEqual(["standard", "deep", "deep", "deep"]);
  });

  test("the brief tells apart a strategy with no tests set, a report with no test and a suite with no clean result", async () => {
    await branchOf({ parts: ["standard", "panel"], pick: "deep", base: { standard: {} } });
    const { tests } = await open("deep");
    expect(tests).toMatchObject({ results: [{ strategy: "standard", passed: 0, noTest: true }], noCleanResult: ["panel"], noTestsSet: ["deep"] });
    expect(tests!.means).toContain("The report of the standard tests held no test");
    expect(tests!.means).toContain("The setting pr_tests sets no tests of its own for deep");
    expect(tests!.means).toContain("Those in noCleanResult have no accepted test result at this tip.");
  });

  test("a waiver runs the standard part alone, whatever the pick", async () => {
    await branchOf({ pick: "deep", atTip: { deep: { deep: "failed" } } });
    await featureWaive(store, HUMAN, { feature: FEATURE, reason: "urgent" }, context());
    expect(ran()).toEqual(["standard"]);
  });

  test("a panel's tests alone: a lower review and a waiver run none and say so, and a panel runs them", async () => {
    await branchOf({ parts: ["panel"] });
    const { tests, reviewLine } = await open("deep");
    expect(reviewLine).toBeDefined();
    expect(tests).toEqual({ results: [], noCleanResult: ["panel"], noTestsSet: ["standard", "deep"], means: expect.stringContaining("names no tests for this review") });
    await featureWaive(store, HUMAN, { feature: FEATURE, reason: "urgent" }, context());
    expect(ran()).toEqual([]);
    expect(await strategies("panel")).toEqual(["panel"]);
    expect(ran()).toEqual(["panel"]);
  });

  test("the brief says of each suite whether the base ran, and {base} and {tip} in a command are the two commits, in both runs, its result reused for that pair", async () => {
    await branchOf({ base: { deep: { deep: "failed" } } });
    const each = (await open("deep")).tests!;
    expect(ran()).toEqual(["standard", "deep", "deep"]);
    expect(each.results).toMatchObject([{ strategy: "standard", baseNotRun: true, failingOnBoth: [] }, { strategy: "deep", failingOnBoth: ["suite.test.ts > deep"] }]);
    expect(each.results[1]).not.toHaveProperty("baseNotRun");
    expect(each.means).toContain("The standard tests did not run on the base");

    rmSync(logged());
    writeSetting(store, HUMAN, "pr_tests", { deep: { command: `cp deep.xml out.xml; echo {base} {tip} >> "$${LOG}"`, report: "out.xml" } });
    const { tests } = await open("deep");
    const pair = `${git(project, "rev-parse", "main")} ${tip()}`;
    expect(ran()).toEqual([pair, pair]);
    expect(tests!.results[0]!.command).toContain(`echo ${pair} >>`);
    await open("deep");
    expect(ran()).toEqual([pair, pair]);
  });

  test("a test that fails on the tip and was skipped on the base is shown with that reason, and refuses nothing", async () => {
    await branchOf({ parts: ["standard"], base: { standard: { greets: "skipped", waves: "failed" } }, atTip: { standard: { greets: "failed", waves: "failed" } } });
    const { tests } = await open("standard");
    expect(tests!.results).toMatchObject([{ failingOnBoth: ["suite.test.ts > waves"], failingSkippedOnBase: ["suite.test.ts > greets"] }]);
    expect(tests!.means).toContain("skipped on the base");
  });
});

describe("a branch that changes only docs", () => {
  const SUITES = ["standard", "deep", "panel"];
  /** Lands `files` in one task on the feature branch, picked for a deep review. */
  async function land(files: Record<string, string>): Promise<void> {
    const task = startTask(Object.keys(files), { feature: FEATURE, review: "deep", review_reason: "it changes a workflow" });
    for (const [file, text] of Object.entries(files)) commitFile(task.worktree, file, text);
    await taskClose(store, WORKER, allDone(store, task.id), context());
  }
  /** A branch of prose, a prompt and an image, on a base with code, where every strategy has tests. */
  async function docsBranch(): Promise<void> {
    await preparedProject("review-opening's branch of docs", [], async () => {
      commitFile(project, "suite.test.ts");
      commitFile(project, "results.xml", report({ greets: "passed" }));
      featureStart(store, HUMAN, { name: FEATURE }, context());
      await land({ "docs/guide.md": "a guide\n", "prompts/roles/worker/ROLE.md": "a role\n", "docs/flow.svg": "<svg/>\n", LICENSE: "a licence\n" });
    });
    const suite = { command: command(), report: "out.xml" };
    writeSetting(store, HUMAN, "pr_tests", { ...suite, deep: suite, panel: suite });
  }
  const SHORT = [
    "1. Every task's spec and every file of the range read",
    "2. The doc findings judged, and each changed doc, prompt or skill page checked for a contradiction, a gap or drift",
    "3. Each finding given a file, a line, a scenario and a class",
  ];
  const DOC_REVIEW = { text: expect.stringContaining("doc review alone"), blocking: false };

  for (const review of ["standard", "deep"]) {
    test(`${review}: opens and passes with no suite run, on a brief that says it is a doc review with the short checklist`, async () => {
      await docsBranch();
      const opened = await open(review);
      for (const each of [opened, await brief(reviewer())]) {
        expect(each).toMatchObject({ docsOnly: true, docsOnlyMeans: expect.stringContaining("the doc review alone"), checklist: SHORT });
        expect(each.tests).toEqual({ results: [], noCleanResult: [], noTestsSet: [], means: expect.stringContaining("changes only docs") });
      }
      expect(startsOf(opened).length).toBeGreaterThan(0);
      const passed = await hand();
      expect(passed).toMatchObject({ covered: true, review: { findings: [DOC_REVIEW] } });
      expect(runs()).toBe(0);
    });
  }

  test("is not covered until a reviewer passes it, and the planner's own pass is refused", async () => {
    await docsBranch();
    expect(await open("standard")).toMatchObject({ covered: false, coveredBy: null });
    const own = reviewRecord(store, PLANNER, { feature: FEATURE, commit: tip(), verdict: "pass", checklist: doneMarks(SHORT) }, context());
    expect((await asyncRefusal(() => own)).message).toContain("recorded by the reviewer");
    await hand();
    const covered = await brief(PLANNER);
    expect(covered).toMatchObject({ covered: true, coveredBy: "review" });
    expect(covered.reviews.at(-1)!.findings).toEqual([DOC_REVIEW]);
  });

  test("a waiver and a panel with its ruling run no suite either, and each report has the short checklist", async () => {
    await docsBranch();
    await featureWaive(store, HUMAN, { feature: FEATURE, reason: "trivial" }, context());
    await open("panel");
    expect((await brief(reviewer(A))).checklist).toEqual(SHORT);
    for (const host of [A, B]) await hand(host);
    const { checklist, docsOnly } = await brief(PLANNER);
    expect(docsOnly).toBe(true);
    const ruling = await reviewRecord(store, PLANNER, { feature: FEATURE, commit: tip(), verdict: "pass", checklist: doneMarks(checklist!) }, context());
    expect(ruling).toMatchObject({ covered: true, review: { findings: [{ text: expect.stringContaining("Panel review") }, DOC_REVIEW] } });
    expect(runs()).toBe(0);
  });

  test("a later round keeps the item on the last fail and what it left undone", async () => {
    await docsBranch();
    store.appendRun(reviewer(), { role: "reviewer", featureId: feature().id });
    const marks = doneMarks(SHORT).map((mark) => (mark.item === 2 ? { item: 2, done: false, note: "no time" } : mark));
    await reviewRecord(store, reviewer(), { feature: FEATURE, commit: tip(), verdict: "fail", blocking: ["docs/guide.md:1 wrong"], checklist: marks }, context());
    await land({ "docs/guide.md": "a better guide\n" });
    expect((await brief(reviewer())).checklist).toEqual([
      SHORT[0]!,
      "2. Each blocking finding of the last fail checked as fixed",
      expect.stringContaining("3. Left undone by the last fail"),
      SHORT[1]!.replace("2.", "4."),
      SHORT[2]!.replace("3.", "5."),
    ]);
  });

  test("one code file brings the picked review back, with its tests and its whole checklist, also after a pass", async () => {
    await docsBranch();
    await open("deep");
    await hand();
    await land({ "src/a.ts": "export {};\n" });
    await land({ "docs/more.md": "more\n" });
    expect((await brief(PLANNER)).tests!.noCleanResult).toEqual(SUITES as never);
    const opened = await open("standard");
    expect(opened).not.toHaveProperty("docsOnly");
    expect(opened).not.toHaveProperty("docsOnlyMeans");
    expect(opened.tests!.results.map(({ strategy }) => strategy)).toContain("deep");
    expect(opened.checklist!.join("\n")).toContain("The callers and tests of each changed symbol");
    expect(opened.checklist).toHaveLength(9);
    expect(runs()).toBeGreaterThan(0);
    expect((await hand()).review.findings).toEqual([]);
  });

  test("one code, data or plain text file beside the docs is not docs-only", async () => {
    await docsBranch();
    expect(docsOnlyAt(store, project, feature(), tip())).toBe(true);
    git(project, "checkout", "-q", "--detach", FEATURE);
    for (const [file, text] of [["src/a.ts", "export {};\n"], ["package.json", "{}\n"], ["requirements.txt", "left-pad\n"]] as const) {
      expect([file, docsOnlyAt(store, project, feature(), commitFile(project, file, text))]).toEqual([file, false]);
      git(project, "reset", "-q", "--hard", FEATURE);
    }
  });

  test("a branch with only requirements.txt changed, by a docs task, is not docs-only", async () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    const task = startTask(["requirements.txt"], { feature: FEATURE, kind: "docs" });
    commitFile(task.worktree, "requirements.txt", "left-pad\n");
    await taskClose(store, PLANNER, allDone(store, task.id), context());
    expect(await brief(PLANNER)).not.toHaveProperty("docsOnly");
  });

  test("a code file renamed to a doc, or no change at all, makes no docs-only branch", async () => {
    commitFile(project, "old.ts", "a long enough line to be seen as a rename\n");
    featureStart(store, HUMAN, { name: FEATURE }, context());
    expect(await brief(PLANNER)).not.toHaveProperty("docsOnly");
    const task = startTask(["old.ts", "new.md"], { feature: FEATURE });
    git(task.worktree, "mv", "old.ts", "new.md");
    git(task.worktree, "commit", "-qm", "rename");
    await taskClose(store, WORKER, allDone(store, task.id), context());
    expect(await brief(PLANNER)).not.toHaveProperty("docsOnly");
  });

  const [SUBMODULE, SYMLINK] = ["160000", "120000"];
  /** Commits an entry of `mode` at `file` in `dir`, a submodule or a symlink, beside a doc that names `text`. */
  function commitEntry(dir: string, mode: string, file: string, text: string): void {
    writeFileSync(path.join(dir, "beside.md"), text);
    git(dir, "add", "beside.md");
    const object = mode === SUBMODULE ? git(dir, "rev-parse", "HEAD") : git(dir, "hash-object", "-w", "beside.md");
    git(dir, "update-index", "--add", "--cacheinfo", `${mode},${object},${file}`);
    git(dir, "commit", "-q", "-m", `write ${file}`);
    git(dir, "checkout", "-q", "--", file);
  }
  /** Lands a change of the entry at `file` and of a doc in one task on a new feature branch. */
  async function landEntry(mode: string, file: string): Promise<void> {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    const task = startTask([file, "beside.md"], { feature: FEATURE });
    commitEntry(task.worktree, mode, file, "after\n");
    await taskClose(store, WORKER, allDone(store, task.id), context());
  }

  for (const [where, hide] of [
    [".gitmodules", () => commitFile(project, ".gitmodules", '[submodule "dep"]\n\tpath = lib/dep\n\turl = ./dep\n\tignore = all\n')],
    ["the git config", () => git(project, "config", "diff.ignoreSubmodules", "all")],
  ] as const) {
    test(`a submodule change that ${where} hides is in the brief's files, and the branch is not docs-only`, async () => {
      commitEntry(project, SUBMODULE, "lib/dep", "before\n");
      hide();
      await landEntry(SUBMODULE, "lib/dep");
      const given = await brief(PLANNER);
      expect(given.reviewRange.files).toEqual(["beside.md", "lib/dep"]);
      expect(given).not.toHaveProperty("docsOnly");
    });
  }

  test("a folder the git config makes diffs relative to hides no file outside it", async () => {
    git(project, "config", "diff.relative", "true");
    await docsBranch();
    await land({ "src/a.ts": "export {};\n" });
    mkdirSync(path.join(project, "docs"), { recursive: true });
    expect(reviewRangeOf(path.join(project, "docs"), [], git(project, "rev-parse", "main"), tip(), null).files).toContain("src/a.ts");
  });

  test("a later round names a submodule a base merge put back, though the git config hides it", async () => {
    commitEntry(project, SUBMODULE, "lib/dep", "before\n");
    const before = git(project, "rev-parse", "HEAD:lib/dep");
    git(project, "checkout", "-q", "-b", "work");
    commitEntry(project, SUBMODULE, "lib/dep", "after\n");
    const reviewed = git(project, "rev-parse", "HEAD");
    git(project, "config", "diff.ignoreSubmodules", "all");
    git(project, "checkout", "-q", "main");
    const base = commitFile(project, "base.md");
    git(project, "checkout", "-q", "work");
    git(project, "merge", "-q", "--no-commit", "--no-ff", "main");
    git(project, "update-index", "--cacheinfo", `${SUBMODULE},${before},lib/dep`);
    git(project, "commit", "-q", "-m", "merge main");
    const last = { commitSha: reviewed, verdict: "pass" } as Review;
    expect(reviewRangeOf(project, [last], base, git(project, "rev-parse", "HEAD"), base).files).toEqual(["lib/dep"]);
  });

  for (const [what, mode] of [["symlink", SYMLINK], ["submodule", SUBMODULE]] as const) {
    /** Whether the branch is docs-only at the commit checked out. */
    const docsOnlyHere = () => docsOnlyAt(store, project, feature(), git(project, "rev-parse", "HEAD"));

    test(`a ${what} at a doc's path is not docs-only`, () => {
      featureStart(store, HUMAN, { name: FEATURE }, context());
      git(project, "checkout", "-q", "--detach", FEATURE);
      commitFile(project, "docs/page.md");
      expect(docsOnlyHere()).toBe(true);
      commitEntry(project, mode, "docs/link.md", "after\n");
      expect(docsOnlyHere()).toBe(false);
    });

    test(`an ordinary doc that replaces a ${what} is not docs-only`, () => {
      commitEntry(project, mode, "docs/link.md", "before\n");
      featureStart(store, HUMAN, { name: FEATURE }, context());
      git(project, "checkout", "-q", "--detach", FEATURE);
      git(project, "rm", "-q", "--cached", "docs/link.md");
      rmSync(path.join(project, "docs/link.md"), { recursive: true, force: true });
      commitFile(project, "docs/link.md", "a page\n");
      expect(docsOnlyHere()).toBe(false);
    });
  }
});

describe("the base moved on while the branch lacks its tip", () => {
  const BASE = "release/next";
  const QUEUE = JSON.stringify([{ type: "pull_request", parameters: {} }, { type: "merge_queue", parameters: { merge_method: "SQUASH" } }]);
  const LONG = Array.from({ length: 30 }, (_, line) => `line ${line}\n`).join("");
  const edited = (from: string, to: string) => LONG.replace(from, to);
  let calls: string[];
  let answer: GhResult;
  beforeEach(() => {
    calls = [];
    answer = { ok: true, stdout: QUEUE };
  });
  const githubApi: GithubGuardReader = (_dir, repo, endpoint) => {
    calls.push(`${repo.host} ${endpoint}`);
    return answer;
  };
  const queued = () => ({ ...context(), githubApi });
  const planner = async (review?: string) => (await featureBriefOnGraph(store, PLANNER, review === undefined ? { feature: FEATURE } : asked(review), queued())) as FeatureBrief;
  const base = () => git(project, "rev-parse", BASE);

  /** Writes `files` and what the folder `dir` already staged as one commit. */
  function commitAll(dir: string, files: Record<string, string>): void {
    for (const [file, text] of Object.entries(files)) writeFileSync(path.join(dir, file), text);
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "change");
  }

  /** The base branch gets `files`, and the clone knows of it. */
  function advance(files: Record<string, string>): void {
    commitAll(project, files);
    git(project, "push", "-q", "--force", "upstream", BASE);
  }

  /** A fork whose pull requests open on the GitHub repository octo/shop, and a branch that changed results.xml and `files`. */
  async function forked(files: Record<string, string> = {}): Promise<string> {
    return await preparedProject("review-opening's fork", [files], async () => {
      // In the project's ignored folder, so that the copy has them.
      const remotes = path.join(project, ".tmb", "remotes");
      mkdirSync(remotes);
      git(project, "branch", "-m", "main", BASE);
      for (const [name, url] of [["origin", path.join(remotes, "origin.git")], ["upstream", "https://github.com/octo/shop.git"]] as const) {
        git(remotes, "init", "-q", "--bare", `${name}.git`);
        if (name === "upstream") git(project, "config", `url.${path.join(remotes, "upstream.git")}.insteadOf`, url);
        git(project, "remote", "add", name, url);
      }
      writeSetting(store, HUMAN, "base_branch", BASE);
      writeSetting(store, HUMAN, "issue_remote", "upstream");
      advance({ "long.txt": LONG, "suite.test.ts": "", "results.xml": report({ greets: "passed", waves: "failed" }) });
      featureStart(store, HUMAN, { name: FEATURE }, context());
      const task = startTask(["results.xml"], { feature: FEATURE });
      commitAll(task.worktree, { "results.xml": `${report({ greets: "passed", waves: "failed" })}\n`, ...files });
      await taskClose(store, WORKER, allDone(store, task.id), context());
      writeSetting(store, HUMAN, "pr_tests", { command: command(), report: "out.xml" });
      return base();
    });
  }

  async function pass() {
    store.appendRun(reviewer(), { role: "reviewer", featureId: feature().id });
    calls = [];
    return await reviewRecord(store, reviewer(), { feature: FEATURE, commit: tip(), verdict: "pass", checklist: doneMarks(verdictItems(A)) }, queued());
  }

  test("with a merge queue the review opens and passes against the base the tip holds, asking GitHub once a call about the repository the pull request opens on", async () => {
    const held = await forked();
    advance({ "elsewhere.txt": "new\n" });
    const opened = await planner("standard");
    expect(calls).toEqual(["github.com repos/octo/shop/rules/branches/release%2Fnext?per_page=100"]);
    expect(opened).toMatchObject({ base: base(), holdsBase: false, lacksBase: { reviewHolds: true, why: expect.stringContaining(`${BASE} has a merge queue on GitHub`) } });
    expect(opened.reviewLine).toBeDefined();
    expect(opened.tests!.results).toMatchObject([{ commit: tip(), base: held, failingOnBoth: ["suite.test.ts > waves"] }]);
    expect(runs()).toBe(2);
    const passed = await pass();
    expect(passed.covered).toBe(true);
    expect(passed.next).toContain(`its pull request into ${BASE} may then open`);
    expect(calls).toHaveLength(1);
    expect(runs()).toBe(2);
  });

  test("with a merge queue a panel opens, and a waiver that runs tests is recorded", async () => {
    const held = await forked();
    advance({ "elsewhere.txt": "new\n" });
    const opened = await planner("panel");
    expect(feature().panel).toMatchObject({ commit: tip() });
    expect("baseMoved" in opened.panel!).toBe(false);
    rmSync(path.join(project, ".tmb", "pr-tests"), { recursive: true });
    const waived = await featureWaive(store, HUMAN, { feature: FEATURE, reason: "the user waived it" }, queued());
    expect(waived.next).toContain("may then open");
    expect(runs()).toBe(4);
    expect((await planner()).tests!.results).toMatchObject([{ base: held }]);
  });

  for (const { what, files, says } of [
    { what: "to change other files, opens the review", files: { "elsewhere.txt": "new\n" }, says: null },
    { what: "to change a file of the branch, refuses", files: { "results.xml": "other\n" }, says: "the two merge with a conflict" },
  ]) {
    test(`with a merge queue a base that moves while the tests run, ${what}`, async () => {
      const held = await forked();
      const pending = planner("standard").then((given) => given, (error: Error) => error.message);
      while (runs() === 0) await Bun.sleep(5);
      expect(calls).toEqual([]);
      advance(files);
      const given = await pending;
      if (says !== null) expect(given).toContain(says);
      else expect(given).toMatchObject({ holdsBase: false, tests: { results: [{ base: held }] } });
    });
  }

  test("with a merge queue a conflict refuses the review, and says so", async () => {
    await forked({ "long.txt": edited("line 2\n", "the branch's\n") });
    advance({ "long.txt": edited("line 2\n", "the base's\n") });
    const { message } = await asyncRefusal(() => planner("standard"));
    expect(message).toContain(`(${base()}), so the review was not opened. Merge ${BASE} into ${FEATURE}`);
    expect(message).toEndWith("the review does not hold without its new commits: the two merge with a conflict");
    expect((await planner()).lacksBase).toEqual({ reviewHolds: false, why: expect.stringContaining("the two merge with a conflict") });
    expect(runs()).toBe(0);
  });

  for (const { what, move } of [
    { what: "changed other lines of a file the branch changed", move: () => advance({ "long.txt": edited("line 28\n", "the base's\n") }) },
    { what: "renamed a file the branch changed", move: () => (git(project, "mv", "long.txt", "renamed.txt"), advance({})) },
  ]) {
    test(`with a merge queue the review opens and passes when the base ${what} and the two merge cleanly`, async () => {
      const held = await forked({ "long.txt": edited("line 2\n", "the branch's\n") });
      move();
      const opened = await planner("standard");
      expect(opened).toMatchObject({ holdsBase: false, lacksBase: { reviewHolds: true, why: expect.stringContaining("they merge without a conflict") }, tests: { results: [{ base: held }] } });
      expect((await pass()).covered).toBe(true);
    });
  }

  test("without a queue, or when GitHub cannot be asked, the refusal stands, and says which", async () => {
    await forked();
    advance({ "elsewhere.txt": "new\n" });
    const refused = async () => (await asyncRefusal(() => planner("standard"))).message;
    answer = { ok: true, stdout: JSON.stringify([{ type: "pull_request" }]) };
    expect(await refused()).toEndWith("then the branch is reviewed at its new tip");
    expect((await planner()).lacksBase).toMatchObject({ reviewHolds: false, why: expect.stringContaining("names no merge queue") });
    for (const [given, why] of [[{ ok: false, why: "gh: not signed in", notFound: false }, "gh: not signed in"], [{ ok: true, stdout: "<html>" }, "not a list of rules"], [{ ok: true, stdout: "[null]" }, "malformed rules"]] as const) {
      answer = given;
      const message = await refused();
      expect(message).toContain(`GitHub could not be asked whether ${BASE} has a merge queue`);
      expect(message).toContain(why);
    }
    calls = [];
    writeSetting(store, HUMAN, "issue_remote", "origin");
    git(project, "push", "-q", "origin", BASE);
    expect(await refused()).toContain("no remote names the GitHub repository");
    expect(calls).toEqual([]);
    expect(runs()).toBe(0);
  });

  test("GitHub is not asked while the tip holds the base", async () => {
    await forked();
    const opened = await planner("standard");
    expect(opened.holdsBase).toBe(true);
    expect("lacksBase" in opened).toBe(false);
    expect((await pass()).covered).toBe(true);
    expect(calls).toEqual([]);
  });
});

// Opening a review: the planner's feature_brief with a review runs the review's tests once, before any reviewer
// starts, and every brief shows the result. The suite is a stand-in that copies a committed JUnit report and logs each run.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { registerRoleCommand, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor } from "../../../../../src/engine/record/index.ts";
import { featureStart, reviewRecord, taskClose } from "../../../../../src/engine/tools/handlers/index.ts";
import type { FeatureBrief, PanelStatus } from "../../../../../src/engine/tools/handlers/review-inputs.ts";
import { featureBriefOnGraph } from "../../../../../src/engine/tools/handlers/reviews.ts";
import { allDone, doneMarks } from "../../../../lib/checklist.ts";
import { git } from "../../../../lib/git.ts";
import { asyncRefusal, commitFile, context, FEATURE, HUMAN, mergeInto, PLANNER, project, scratch, startTask, store, tip, useFeatureProject, WORKER } from "./feature-branch-fixtures.ts";

setDefaultTimeout(30_000);

useFeatureProject();

const [A, B] = ["host-a", "host-b"];
for (const host of [A, B]) registerRoleCommand(host, (role, prompt, folder, projectDir) => ({ argv: ["run", role.name, folder, projectDir, prompt] }));
beforeEach(() => writeSetting(store, HUMAN, "host_roles", { [A]: "planner", [B]: "planner" }));

type Outcomes = Record<string, "passed" | "failed">;
const REVIEWS = ["standard", "deep", "panel"] as const;
const asked = (review: string) => ({ feature: FEATURE, review, ...(review === "panel" ? { approval: "yes" } : {}) });
const reviewer = (host = A): Actor & { kind: "agent" } => ({ kind: "agent", role: "reviewer", host });
const feature = () => store.findFeature(FEATURE)!;
const brief = async (actor: Actor, input: Record<string, unknown> = { feature: FEATURE }) =>
  (await featureBriefOnGraph(store, actor, input, { ...context(), tmbCommand: ["tmb"], spawnName: (kind, id) => `${kind}_${id.toLowerCase()}` })) as FeatureBrief;
const open = (review: string) => brief(PLANNER, asked(review));
/** Every start line or command the brief hands out. */
const startsOf = (given: FeatureBrief) => [given.reviewLine, given.spawnName, given.startOn, ...((given.panel as PanelStatus | undefined)?.starts ?? []), ...((given.panel as PanelStatus | undefined)?.replacements ?? [])].filter((each) => each !== undefined);

/** A JUnit report with one testcase per entry, in the suite file `file`. */
function report(cases: Outcomes, file = "suite.test.ts"): string {
  const body = Object.entries(cases).map(([name, outcome]) => (outcome === "failed" ? `<testcase name="${name}"><failure message="no"/></testcase>` : `<testcase name="${name}"/>`));
  return `<testsuites><testsuite name="${file}">${body.join("")}</testsuite></testsuites>\n`;
}

const logged = () => path.join(scratch, "runs.log");
const runs = () => (existsSync(logged()) ? readFileSync(logged(), "utf8").trim().split("\n").length : 0);
const command = () => `cp results.xml out.xml; echo run >> '${logged()}'`;

/** A feature branch whose suite gives `base` on the base and `atTip`, a report's text or its outcomes, on the tip. */
async function branch(base: Outcomes, atTip: Outcomes | string, setPrTests = true): Promise<void> {
  commitFile(project, "suite.test.ts");
  commitFile(project, "results.xml", report(base));
  featureStart(store, HUMAN, { name: FEATURE }, context());
  const task = startTask(["results.xml"], { feature: FEATURE });
  commitFile(task.worktree, "results.xml", typeof atTip === "string" ? atTip : `${report(atTip)}\n`);
  await taskClose(store, WORKER, allDone(store, task.id), context());
  if (setPrTests) writeSetting(store, HUMAN, "pr_tests", { command: command(), report: "out.xml" });
}
const clean = () => branch({ greets: "passed", waves: "failed" }, { greets: "passed", waves: "failed" });

/** A pass by the reviewer on `host`, or one part of a panel, with the checklist its own brief gives. */
async function hand(host = A) {
  const run = store.appendRun(reviewer(host), { role: "reviewer", featureId: feature().id });
  const { checklist } = await brief(reviewer(host));
  const result = await reviewRecord(store, reviewer(host), { feature: FEATURE, commit: tip(), verdict: "pass", checklist: doneMarks(checklist!) }, context());
  store.endRun(reviewer(host), run, { outcome: "finished" });
  return result;
}

describe("opening a review", () => {
  for (const review of REVIEWS) {
    test(`${review}: runs the tests once, at the tip and its base, and every brief carries the result`, async () => {
      await clean();
      const opened = await open(review);
      expect(runs()).toBe(2);
      expect(startsOf(opened).length).toBeGreaterThan(0);
      expect(opened.tests).toEqual({
        result: { command: command(), commit: tip(), base: git(project, "rev-parse", "main"), passed: 1, failingOnBoth: ["suite.test.ts > waves"] },
        means: expect.stringContaining("does not run them again: with a doubt it runs that one test and says why in its report"),
      });
      expect((await brief(PLANNER)).tests).toEqual(opened.tests!);
      const read = await brief(reviewer());
      expect(read.tests).toEqual(opened.tests!);
      expect(existsSync(read.worktree!)).toBe(true);
      expect(runs()).toBe(2);
    });
  }

  test("a raise from standard to deep to a panel, its reports and its ruling run nothing more", async () => {
    await clean();
    for (const review of REVIEWS) await open(review);
    for (const host of [A, B]) await hand(host);
    const { checklist, tests } = await brief(PLANNER);
    expect(tests!.result).toMatchObject({ passed: 1 });
    const ruling = await reviewRecord(store, PLANNER, { feature: FEATURE, commit: tip(), verdict: "pass", checklist: doneMarks(checklist!) }, context());
    expect(ruling.covered).toBe(true);
    expect(runs()).toBe(2);
  });

  test("the answers of a panel carry the result too", async () => {
    await clean();
    const { tests } = await open("panel");
    const run = store.appendRun(reviewer(A), { role: "reviewer", featureId: feature().id });
    const { checklist } = await brief(reviewer(A));
    await reviewRecord(store, reviewer(A), { feature: FEATURE, commit: tip(), verdict: "fail", blocking: ["one"], checklist: doneMarks(checklist!) }, context());
    store.endRun(reviewer(A), run, { outcome: "finished" });
    await hand(B);
    expect(await brief(reviewer(B))).toMatchObject({ panel: { part: "answer" }, tests: tests! });
    expect(runs()).toBe(2);
  });

  test("the pass reuses the result, and runs the tests when it is gone", async () => {
    await clean();
    await open("standard");
    expect((await hand()).covered).toBe(true);
    expect(runs()).toBe(2);
    const { checklist } = await brief(reviewer());
    rmSync(path.join(project, ".tmb", "pr-tests"), { recursive: true });
    store.appendRun(reviewer(), { role: "reviewer", featureId: feature().id });
    await reviewRecord(store, reviewer(), { feature: FEATURE, commit: tip(), verdict: "pass", checklist: doneMarks(checklist!) }, context());
    expect(runs()).toBe(4);
  });

  const bad = [
    { what: "a new failure", atTip: { greets: "failed" } as Outcomes, says: '"suite.test.ts > greets"' },
    { what: "a missing test", atTip: report({ other: "passed" }, "other.test.ts"), says: '"suite.test.ts > greets"' },
    { what: "a report tmb cannot read", atTip: "not a report\n", says: "does not parse as JUnit XML" },
  ];
  for (const { what, atTip, says } of bad) {
    for (const review of REVIEWS) {
      test(`${review}: ${what} refuses, stores no panel, and the next brief starts nothing`, async () => {
        await branch({ greets: "passed" }, atTip);
        const { message } = await asyncRefusal(() => open(review));
        expect(message).toStartWith("the review was not opened: ");
        expect(message).toContain(says);
        expect(message).toContain(`The planner fixes ${what === "a report tmb cannot read" ? "it" : "them"} in a task on ${FEATURE}`);
        expect(feature().panel).toBeNull();
        expect(startsOf(await brief(PLANNER))).toEqual([]);
      });
    }
  }

  test("the call's other checks come first, so none runs a suite", async () => {
    await clean();
    expect((await asyncRefusal(() => brief(PLANNER, { feature: FEATURE, review: "panel" }))).message).toContain("ask the user first");
    const task = startTask(["b.txt"], { feature: FEATURE });
    for (const review of REVIEWS) expect((await asyncRefusal(() => open(review))).message).toContain(task.id);
    commitFile(task.worktree, "b.txt");
    await taskClose(store, WORKER, allDone(store, task.id), context());
    commitFile(project, "moved.txt");
    for (const review of REVIEWS) expect((await asyncRefusal(() => open(review))).message).toContain("does not hold the tip of its base branch");
    expect(runs()).toBe(0);
  });

  const changes = [
    { what: "a task opened", change: () => startTask(["b.txt"], { feature: FEATURE }), says: "not done or abandoned" },
    { what: "the base moved", change: () => commitFile(project, "moved.txt"), says: "does not hold the tip of its base branch" },
    { what: "the tip moved", change: () => mergeIntoTip(), says: "while its tests ran" },
  ];
  const mergeIntoTip = () => {
    commitFile(project, "moved.txt");
    mergeInto(project, path.join(scratch, "holder"), FEATURE);
  };
  for (const { what, change, says } of changes) {
    for (const review of ["deep", "panel"]) {
      test(`${review}: ${what} while the tests ran refuses, and stores no panel`, async () => {
        await clean();
        const pending = asyncRefusal(() => open(review));
        while (runs() === 0) await Bun.sleep(5);
        change();
        expect((await pending).message).toContain(says);
        expect(feature().panel).toBeNull();
      });
    }
  }

  test("a panel whose result is gone runs them again against the base its commit holds, wherever the base went", async () => {
    await clean();
    const { tests } = await open("panel");
    rmSync(path.join(project, ".tmb", "pr-tests"), { recursive: true });
    commitFile(project, "moved.txt");
    expect(startsOf(await brief(PLANNER))).toEqual([]);
    const again = await open("panel");
    expect(again.tests).toEqual(tests!);
    expect(startsOf(again).length).toBeGreaterThan(0);
    expect(runs()).toBe(4);
  });

  test("the tests that fail on both are capped, in number and in length", async () => {
    const many = Object.fromEntries(Array.from({ length: 14 }, (_, index) => [`t${index} ${"x".repeat(500)}`, "failed" as const]));
    await branch(many, many);
    const { result } = (await open("standard")).tests!;
    expect(result).toMatchObject({ passed: 0, failingOnBothLeftOut: 4 });
    expect(result!.failingOnBoth).toHaveLength(10);
    expect(Math.max(...result!.failingOnBoth.map((name) => name.length))).toBeLessThanOrEqual(200);
  });
});

describe("a brief read without a clean result", () => {
  test("runs nothing, hands out no start and no worktree, and says to open the review", async () => {
    await clean();
    for (const given of [await brief(PLANNER), await brief(reviewer()), await brief(reviewer(), { feature: FEATURE, review: "deep" })]) {
      expect(startsOf(given)).toEqual([]);
      expect(given).toMatchObject({ worktree: null, projectFolder: null, checklist: [], tests: { result: null, means: expect.stringContaining("the planner opens the review") } });
    }
    expect(runs()).toBe(0);
    expect(store.openRuns("reviewer")).toEqual([]);
  });

  test("gives a panel's reviewer nothing of the panel or of earlier reviews", async () => {
    await clean();
    await open("panel");
    rmSync(path.join(project, ".tmb", "pr-tests"), { recursive: true });
    const read = await brief(reviewer(B));
    expect(read).toMatchObject({ worktree: null, checklist: [], reviews: [], tests: { result: null } });
    expect(read.panel).toBeUndefined();
  });
});

describe("a project that names no suite", () => {
  for (const review of REVIEWS) {
    test(`${review}: opens and reads as before, and each brief says that none ran`, async () => {
      await branch({ greets: "passed" }, { greets: "failed" }, false);
      const opened = await open(review);
      expect(startsOf(opened).length).toBeGreaterThan(0);
      const read = await brief(reviewer());
      expect(existsSync(read.worktree!)).toBe(true);
      for (const given of [opened, read]) expect(given.tests).toEqual({ result: null, means: expect.stringContaining("names no full suite") });
      expect(runs()).toBe(0);
    });
  }

  test("an open task still leaves the planner its brief", async () => {
    await branch({ greets: "passed" }, { greets: "passed" }, false);
    startTask(["b.txt"], { feature: FEATURE });
    expect(startsOf(await open("deep")).length).toBeGreaterThan(0);
  });
});

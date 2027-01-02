// How long a review took and which part took it: the sums over set times, and one review through its opening and its verdict
// with a stand-in suite.
import { Database } from "bun:sqlite";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { projectDbPath, writeSetting } from "../../../../../src/engine/index.ts";
import { PANEL_REPORT } from "../../../../../src/engine/record/index.ts";
import { featureStart, reviewRecord, taskClose } from "../../../../../src/engine/tools/handlers/index.ts";
import type { FeatureBrief } from "../../../../../src/engine/tools/handlers/review-inputs.ts";
import { holdsOwnCommit } from "../../../../../src/engine/tools/handlers/review-brief.ts";
import { overTarget, reviewTookOf, shareOut } from "../../../../../src/engine/tools/handlers/review-took.ts";
import { featureBriefOnGraph } from "../../../../../src/engine/tools/handlers/reviews.ts";
import { allDone, doneMarks } from "../../../../lib/checklist.ts";
import { git } from "../../../../lib/git.ts";
import { asyncRefusal, commitFile, context, FEATURE, HUMAN, issueId, mergeInto, PLANNER, project, REVIEWER, scratch, startTask, store, tip, useFeatureProject, WORKER } from "./feature-branch-fixtures.ts";

setDefaultTimeout(30_000);

useFeatureProject();

const MINUTE = 60_000;
const START = Date.parse("2026-12-26T10:00:00.000Z");
const minute = (at: number) => START + at * MINUTE;
const span = (from: number, to: number) => ({ from: minute(from), to: minute(to) });

describe("the sums", () => {
  const cases = [
    { what: "nothing ran", tests: [], reviewer: [], gives: [10, 0, 0, 10] },
    { what: "overlapping runs count once", tests: [span(0, 4), span(2, 5), span(3, 4)], reviewer: [], gives: [10, 5, 0, 5] },
    { what: "the reviewer counts outside of the tests alone", tests: [span(2, 4)], reviewer: [span(1, 7)], gives: [10, 2, 4, 4] },
    { what: "only the time within the review counts", tests: [span(-5, 1), span(9, 20)], reviewer: [span(-9, -8), span(30, 40)], gives: [10, 2, 0, 8] },
    { what: "part minutes still add up", tests: [span(0, 3.5)], reviewer: [span(3.5, 7)], gives: [10, 4, 3, 3] },
  ];
  for (const { what, tests, reviewer, gives } of cases) {
    test(what, () => {
      const { total, tests: inTests, reviewer: inReviewer, other } = shareOut(span(0, 10), tests, reviewer);
      expect([total, inTests, inReviewer, other]).toEqual(gives);
      expect(inTests + inReviewer + other).toBe(total);
    });
  }

  test("over an hour names the largest part, and an hour itself names none", () => {
    expect(overTarget({ total: 95, tests: 72, reviewer: 13, other: 10 }, 3)).toBe("over an hour: 72 of 95 minutes went to tests, in 3 runs");
    expect(overTarget({ total: 61, tests: 10, reviewer: 31, other: 20 }, 1)).toBe("over an hour: 31 of 61 minutes went to the reviewer");
    expect(overTarget({ total: 61, tests: 0, reviewer: 0, other: 61 }, 0)).toBe("over an hour: 61 of 61 minutes went to waiting");
    expect(overTarget({ total: 60, tests: 60, reviewer: 0, other: 0 }, 1)).toBeNull();
  });
});

describe("a branch's newest review", () => {
  const [TIP, OLD] = ["a".repeat(40), "b".repeat(40)];
  const LIMIT = 30 * MINUTE;
  const at = <T>(when: number, work: () => T): T => store.backdated(new Date(minute(when)).toISOString(), work);
  const newBranch = () => store.createFeature(HUMAN, { name: FEATURE, baseBranch: "main", baseCommit: OLD });
  const close = (featureId: string, when: number) => {
    const id = store.appendTask(PLANNER, { issueId, featureId, title: "Work", state: "in_progress" });
    at(when, () => store.updateTask(WORKER, id, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: TIP }));
  };
  const suite = (featureId: string, from: number, to: number | null, commit = TIP) => {
    const id = at(from, () => store.startSuiteRun(PLANNER, featureId, { strategy: "standard", commit, at: "tip" }));
    if (to !== null) at(to, () => store.endSuiteRun(PLANNER, featureId, id, null));
  };
  const reviewed = (featureId: string, from: number, to: number) => {
    const time = (when: number) => new Date(minute(when)).toISOString();
    store.appendRun(REVIEWER, { role: "reviewer", featureId, startedAt: time(from), endedAt: time(to), outcome: "finished" });
  };
  const started = (featureId: string, when: number) => at(when, () => store.appendRun(REVIEWER, { role: "reviewer", featureId, startedAt: new Date(minute(when)).toISOString() }));
  const verdict = (featureId: string, when: number, value: string, commitSha = TIP, runId: string | null = null) => at(when, () => store.appendReview(REVIEWER, { featureId, commitSha, verdict: value, runId }));
  const ended = (runId: string, when: number) => at(when, () => store.endRun(REVIEWER, runId, { endedAt: new Date(minute(when)).toISOString(), outcome: "finished" }));
  const reopened = (runId: string, when: number) => at(when, () => store.reopenRun(REVIEWER, runId, "agent-1"));
  const took = (featureId: string, now: number, hasOwnCommit = true) => reviewTookOf(store, store.getFeature(featureId)!, TIP, LIMIT, () => hasOwnCommit, minute(now));
  const GOING = "the reviewer's newest run has no recorded end, so it counts as still going, up to now";

  for (const value of ["pass", "fail"]) {
    test(`a ${value} counts from the last close to the verdict, whatever came after`, () => {
      const id = newBranch();
      close(id, 0);
      close(id, 5);
      suite(id, 6, 16);
      suite(id, 20, 24);
      reviewed(id, 23, 40);
      verdict(id, 41, value);
      close(id, 50);
      store.updateFeature(PLANNER, id, { state: "merged" });
      expect(took(id, 500)).toEqual({ total: 36, tests: 14, runs: 2, reviewer: 16, other: 6 });
    });
  }

  test("an open review counts up to now, a run going on included, and says over an hour what took it", () => {
    const id = newBranch();
    close(id, 0);
    suite(id, 10, null);
    expect(took(id, 30)).toEqual({ total: 30, tests: 20, runs: 1, reviewer: 0, other: 10 });
    suite(id, 31, 95);
    expect(took(id, 95)).toEqual({ total: 95, tests: 64, runs: 2, reviewer: 0, other: 31, note: "over an hour: 64 of 95 minutes went to tests, in 2 runs; 1 run of the tests has no recorded end, so the time is not in tests" });
  });

  test("a run past its time limit with no end died, so it is a run with no time", () => {
    const id = newBranch();
    close(id, 0);
    suite(id, 1, null);
    expect(took(id, 40)).toEqual({ total: 40, tests: 0, runs: 1, reviewer: 0, other: 40, note: "1 run of the tests has no recorded end, so the time is not in tests" });
  });

  test("an older reviewer run with no end counts up to its last sign of life and is noted, and one silent since before the review is not", () => {
    const id = newBranch();
    started(id, -20);
    close(id, 0);
    const run = started(id, 5);
    at(12, () => store.setRunFeature(PLANNER, run, id));
    reviewed(id, 14, 14);
    started(id, 40);
    const note = "1 run of the reviewer has no recorded end, so its time counts up to its last sign of life in the record";
    expect(took(id, 45)).toEqual({ total: 45, tests: 0, runs: 0, reviewer: 12, other: 33, note: `${GOING}; ${note}` });
  });

  test("a reviewer still at work counts up to now, and up to its last sign of life once the review has its verdict", () => {
    const id = newBranch();
    close(id, 0);
    const run = started(id, 0);
    expect(took(id, 60)).toEqual({ total: 60, tests: 0, runs: 0, reviewer: 60, other: 0, note: GOING });
    expect(took(id, 70)).toEqual({ total: 70, tests: 0, runs: 0, reviewer: 70, other: 0, note: `over an hour: 70 of 70 minutes went to the reviewer; ${GOING}` });
    verdict(id, 80, "fail", OLD, run);
    expect(took(id, 90)).toEqual({ total: 10, tests: 0, runs: 0, reviewer: 0, other: 10 });
    verdict(id, 100, "pass");
    expect(took(id, 110)).toMatchObject({ total: 20, reviewer: 0, other: 20 });
  });

  test("a reviewer run with no end that did not give the verdict counts up to its last sign of life", () => {
    const id = newBranch();
    close(id, 0);
    started(id, 5);
    verdict(id, 50, "pass");
    expect(took(id, 90)).toEqual({ total: 50, tests: 0, runs: 0, reviewer: 0, other: 50, note: "1 run of the reviewer has no recorded end, so its time counts up to its last sign of life in the record" });
  });

  test("a reviewer run with no end that gave the verdict was at work until then, so there is nothing to note", () => {
    const id = newBranch();
    close(id, 0);
    const runId = started(id, 5);
    at(20, () => store.appendReview(REVIEWER, { featureId: id, commitSha: TIP, verdict: "pass", runId }));
    expect(took(id, 90)).toEqual({ total: 20, tests: 0, runs: 0, reviewer: 15, other: 5 });
  });

  test("a reviewer resumed for a later round counts from its reopening, while it works, after its verdict and once it has ended", () => {
    const id = newBranch();
    close(id, 0);
    const run = started(id, 10);
    verdict(id, 40, "fail", OLD, run);
    ended(run, 42);
    close(id, 100);
    reopened(run, 140);
    const shares = { total: 70, tests: 0, runs: 0, reviewer: 30, other: 40 };
    const over = "over an hour: 40 of 70 minutes went to waiting";
    expect(took(id, 170)).toEqual({ ...shares, note: `${over}; ${GOING}` });
    verdict(id, 170, "pass", TIP, run);
    expect(took(id, 200)).toEqual({ ...shares, note: over });
    ended(run, 175);
    expect(took(id, 200)).toEqual({ ...shares, note: over });
  });

  test("a run resumed twice within one review counts each stretch and no gap, one whose end was not recorded up to its last event", () => {
    const id = newBranch();
    close(id, 0);
    const run = started(id, 5);
    ended(run, 10);
    reopened(run, 20);
    at(26, () => store.setRunFeature(PLANNER, run, id));
    reopened(run, 40);
    expect(took(id, 50)).toMatchObject({ total: 50, reviewer: 21, other: 29 });
    ended(run, 48);
    expect(took(id, 50)).toMatchObject({ total: 50, reviewer: 19, other: 31 });
  });

  test("a run counts up to its verdict and not to its later end, in the review its verdict opens too", () => {
    const id = newBranch();
    close(id, 0);
    const run = started(id, 5);
    verdict(id, 20, "fail", OLD, run);
    ended(run, 30);
    expect(took(id, 40)).toEqual({ total: 20, tests: 0, runs: 0, reviewer: 0, other: 20 });
  });

  test("a tip past the last verdict or waiver opens a review once it holds a commit the base lacks", () => {
    const id = newBranch();
    close(id, 0);
    verdict(id, 10, "pass", OLD);
    expect(took(id, 500, false)).toMatchObject({ total: 10 });
    expect(took(id, 500)).toMatchObject({ total: 490 });
    close(id, 480);
    expect(took(id, 500)).toMatchObject({ total: 20 });
    at(490, () => store.recordWaiver(HUMAN, { featureId: id, commitSha: OLD, reason: "small" }));
    expect(took(id, 500)).toMatchObject({ total: 20 });
    at(495, () => store.recordWaiver(HUMAN, { featureId: id, commitSha: TIP, reason: "small" }));
    expect(took(id, 500)).toMatchObject({ total: 10 });
  });

  test("a run with no report that counts beside kept outcomes is not the run that gave them, so the runs are said not to be known", () => {
    const id = newBranch();
    close(id, 0);
    const failed = at(1, () => store.startSuiteRun(PLANNER, id, { strategy: "standard", commit: TIP, at: "tip" }));
    at(2, () => store.endSuiteRun(PLANNER, id, failed, "it wrote no report"));
    mkdirSync(path.join(store.folder, "pr-tests"), { recursive: true });
    writeFileSync(path.join(store.folder, "pr-tests", `${TIP}-0.json`), JSON.stringify({ outcomes: { greets: "passed" } }));
    expect(took(id, 20)).toEqual({ total: 20, note: "not all its test runs were recorded, so what took the time is not known" });
  });

  test("a later review counts from the verdict before when no task closed since, and a panel's report is no verdict", () => {
    const id = newBranch();
    close(id, 0);
    verdict(id, 10, "fail", OLD);
    suite(id, 5, 8);
    const runId = store.appendRun(REVIEWER, { role: "reviewer", featureId: id, startedAt: new Date(minute(12)).toISOString(), endedAt: new Date(minute(14)).toISOString(), outcome: "finished" });
    at(14, () => store.appendReview(REVIEWER, { featureId: id, commitSha: TIP, verdict: PANEL_REPORT, runId }));
    expect(took(id, 30)).toEqual({ total: 20, tests: 0, runs: 0, reviewer: 2, other: 18 });
    verdict(id, 22, "pass");
    expect(took(id, 30)).toMatchObject({ total: 12 });
  });

  test("a branch with work left, or a waiver at its tip, and no verdict has none", () => {
    const id = newBranch();
    expect(took(id, 5)).toBeNull();
    close(id, 0);
    expect(took(id, 5)).not.toBeNull();
    const open = store.appendTask(PLANNER, { issueId, featureId: id, title: "More", state: "in_progress" });
    expect(took(id, 5)).toBeNull();
    store.updateTask(PLANNER, open, { state: "abandoned", move: { cause: "abandoned", causeRef: null, note: "not needed" } });
    store.recordWaiver(HUMAN, { featureId: id, commitSha: TIP, reason: "small" });
    expect(took(id, 5)).toBeNull();
  });

  test("a branch whose suite ran before runs were recorded gives its total alone and says so", () => {
    const id = newBranch();
    close(id, 0);
    mkdirSync(path.join(store.folder, "pr-tests"), { recursive: true });
    writeFileSync(path.join(store.folder, "pr-tests", `${TIP}-0.json`), JSON.stringify({ outcomes: { greets: "passed" } }));
    verdict(id, 20, "pass");
    expect(took(id, 30)).toEqual({ total: 20, note: "not all its test runs were recorded, so what took the time is not known" });
    store.updateFeature(PLANNER, id, { state: "merged" });
    verdict(id, 100, "pass");
    expect(took(id, 100)!.note).toStartWith("over an hour: not all its test runs were recorded");
  });
});

describe("a review through its opening and its verdict", () => {
  const report = (waves: "passed" | "failed") => `<testsuites><testsuite name="suite.test.ts"><testcase name="greets"/><testcase name="waves">${waves === "failed" ? "<failure/>" : ""}</testcase></testsuite></testsuites>\n`;
  const brief = async (actor: typeof PLANNER, more: Record<string, unknown> = {}) => (await featureBriefOnGraph(store, actor, { feature: FEATURE, ...more }, context())) as FeatureBrief;

  test("each start is recorded with its end, a reused result records none, and the brief and the verdict carry the same took", async () => {
    commitFile(project, "results.xml", report("failed"));
    featureStart(store, HUMAN, { name: FEATURE }, context());
    const task = startTask(["a.ts"], { feature: FEATURE });
    commitFile(task.worktree, "a.ts");
    await taskClose(store, WORKER, allDone(store, task.id), context());
    const id = store.findFeature(FEATURE)!.id;

    writeSetting(store, HUMAN, "pr_tests", { command: "true", report: "out.xml" });
    await asyncRefusal(() => brief(PLANNER, { review: "standard" }));
    expect(store.listSuiteRuns(id)).toMatchObject([{ strategy: "standard", commit: tip(), at: "tip", endedAt: expect.any(String), problem: expect.stringContaining("wrote no report at out.xml") }]);

    writeSetting(store, HUMAN, "pr_tests", { command: "cp results.xml out.xml", report: "out.xml" });
    const opened = await brief(PLANNER, { review: "standard" });
    const runs = store.listSuiteRuns(id);
    expect(runs.slice(1)).toMatchObject([
      { commit: tip(), at: "tip", endedAt: expect.any(String), problem: null },
      { commit: git(project, "rev-parse", "main"), at: "base", endedAt: expect.any(String), problem: null },
    ]);
    expect(opened.took).toEqual({ total: 0, tests: 0, runs: 3, reviewer: 0, other: 0 });

    await brief(PLANNER, { review: "standard" });
    store.appendRun(REVIEWER, { role: "reviewer", featureId: id });
    const { checklist } = await brief(REVIEWER);
    const result = await reviewRecord(store, REVIEWER, { feature: FEATURE, commit: tip(), verdict: "pass", checklist: doneMarks(checklist!) }, context());
    expect(store.listSuiteRuns(id)).toEqual(runs);
    expect(result.took).toEqual({ total: 0, tests: 0, runs: 3, reviewer: 0, other: 0 });
    expect((await brief(PLANNER)).took).toEqual(result.took!);
  });

  /** A feature branch with one finished task, whose review runs `command`; returns the branch's id. */
  const finishedBranch = async (command: string) => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    const task = startTask(["a.ts"], { feature: FEATURE });
    commitFile(task.worktree, "a.ts");
    await taskClose(store, WORKER, allDone(store, task.id), context());
    writeSetting(store, HUMAN, "pr_tests", { command, report: "out.xml" });
    return store.findFeature(FEATURE)!.id;
  };

  const STILL_GOING = "the reviewer's newest run has no recorded end, so it counts as still going, up to now";

  test("a reviewer at work reads nothing in its brief on its own run's end, and the planner reads took with its note", async () => {
    commitFile(project, "results.xml", report("passed"));
    const id = await finishedBranch("cp results.xml out.xml");
    await brief(PLANNER, { review: "standard" });
    store.appendRun(REVIEWER, { role: "reviewer", host: "host-a", featureId: id });

    const own = await brief(REVIEWER);
    expect(own.checklist).not.toBeEmpty();
    expect(own).not.toHaveProperty("took");
    expect(JSON.stringify(own)).not.toContain("no recorded end");
    expect((await brief(PLANNER)).took).toEqual({ total: 0, tests: 0, runs: 1, reviewer: 0, other: 0, note: STILL_GOING });
  });

  test("a question is left out of the brief of the reviewer whose open run asked it, and shown once that run ended", async () => {
    commitFile(project, "results.xml", report("passed"));
    const id = await finishedBranch("cp results.xml out.xml");
    await brief(PLANNER, { review: "standard" });
    const runId = store.appendRun(REVIEWER, { role: "reviewer", host: "host-a", featureId: id });
    const asked = store.questions.ask(REVIEWER, { runId, question: "A or B?" });

    expect(await brief(REVIEWER)).not.toHaveProperty("question");
    expect((await brief(PLANNER)).question).toMatchObject({ id: asked.id, next: expect.stringContaining("its run ended") });
    store.endRun(REVIEWER, runId, { outcome: "finished" });
    expect((await brief(REVIEWER)).question).toMatchObject({ id: asked.id });
  });

  /** Holds the record's write lock from a second connection each time the store writes `name`, past a short busy timeout. */
  const lockDuring = (name: "startSuiteRun" | "endSuiteRun") => {
    store["db"].run("PRAGMA busy_timeout = 20");
    const write = store[name].bind(store) as (...given: unknown[]) => unknown;
    const locked = (...given: unknown[]) => {
      const holder = new Database(projectDbPath(project));
      try {
        holder.run("BEGIN IMMEDIATE");
        return write(...given);
      } finally {
        holder.close();
      }
    };
    Object.assign(store, { [name]: locked });
  };

  for (const { name, recorded, took } of [
    { name: "startSuiteRun", recorded: [], took: { total: 0, note: "not all its test runs were recorded, so what took the time is not known" } },
    { name: "endSuiteRun", recorded: [{ at: "tip", endedAt: null }], took: { runs: 1 } },
  ] as const) {
    test(`a review opens on its one run with the record locked at ${name}, and keeps the outcomes`, async () => {
      commitFile(project, "results.xml", report("passed"));
      const ran = path.join(scratch, "ran");
      const id = await finishedBranch(`echo ran >> '${ran}' && cp results.xml out.xml`);
      lockDuring(name);
      const opened = await brief(PLANNER, { review: "standard" });
      expect(opened.reviewLine).toBe(`feature=${FEATURE}`);
      expect(opened.took).toMatchObject(took);
      await brief(PLANNER, { review: "standard" });
      expect(readFileSync(ran, "utf8")).toBe("ran\n");
      expect(store.listSuiteRuns(id)).toMatchObject([...recorded]);
    });
  }

  test("a suite's own error shows though the record is locked as it ends", async () => {
    await finishedBranch("mkdir out.xml");
    lockDuring("endSuiteRun");
    await expect(brief(PLANNER, { review: "standard" })).rejects.toThrow("EISDIR");
  });

  test("a merged branch that is reopened keeps its last verdict's took, until it has a commit the base lacks", async () => {
    const id = await finishedBranch("true");
    const since = Date.parse(store.getReview(store.appendReview(REVIEWER, { featureId: id, commitSha: tip(), verdict: "pass" }))!.createdAt);
    git(project, "merge", "-q", "--no-ff", "--no-edit", FEATURE);
    commitFile(project, "later.ts");
    store.updateFeature(HUMAN, id, { state: "merged" });
    featureStart(store, HUMAN, { name: FEATURE }, context());
    expect(tip()).toBe(git(project, "rev-parse", "main"));
    const totalLater = () => {
      const feature = store.getFeature(id)!;
      return reviewTookOf(store, feature, tip(), 30 * MINUTE, () => holdsOwnCommit(store, project, feature, tip()), since + 90 * MINUTE)!.total;
    };
    expect(totalLater()).toBe(0);

    const holder = path.join(scratch, "holder");
    git(project, "worktree", "add", "-q", holder, FEATURE);
    commitFile(holder, "b.ts");
    git(project, "worktree", "remove", "--force", holder);
    expect(totalLater()).toBe(90);
    commitFile(project, "newer.ts");
    mergeInto(project, holder, FEATURE);
    expect(totalLater()).toBe(90);
  });

  test("an open review is timed though the base branch is gone", async () => {
    const id = await finishedBranch("true");
    const feature = store.getFeature(id)!;
    expect(holdsOwnCommit(store, project, feature, git(project, "rev-parse", "main"))).toBe(false);
    git(project, "branch", "-m", "main", "gone");
    expect(holdsOwnCommit(store, project, feature, tip())).toBe(true);
    expect(reviewTookOf(store, feature, tip(), 30 * MINUTE, () => holdsOwnCommit(store, project, feature, tip()))).toMatchObject({ total: 0 });
  });
});

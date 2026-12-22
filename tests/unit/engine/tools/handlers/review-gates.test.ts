// The gates on a feature branch's review, waiver and pull request (the Feature branch workflow audit,
// rules 5, 6b, 7 and 9): no review while a task on the branch is open; no review or pull request
// unless the tip holds the base; the tip must be one tmb made at review, waiver and pull request,
// a branch with no fold yet included; and the reviewer wrote none of the branch's tasks.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { featurePr, featureStart, featureUpdate, featureWaive, reviewRecord, taskClose, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { openProjectStore, type PrTests, readSettings, writeSetting } from "../../../../../src/engine/index.ts";
import { git } from "../../../../lib/git.ts";
import { commitFile, context, FEATURE, HUMAN, issueId, PLANNER, project, asyncRefusal, refusal, REVIEWER, scratch, startTask, store, tip, useFeatureProject, WORKER } from "./feature-branch-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useFeatureProject();

/** A feature branch with one task folded into it; returns its id and tip. */
async function featureWithWork(): Promise<{ featureId: string; tip: string }> {
  featureStart(store, HUMAN, { name: FEATURE }, context());
  const started = startTask(["a.txt"], { feature: FEATURE });
  commitFile(started.worktree, "a.txt");
  await taskClose(store, WORKER, { id: started.id }, context());
  return { featureId: store.findFeature(FEATURE)!.id, tip: tip() };
}

/** A pass at `commit` by `reviewer`, from a reviewer run that reviewer's host started. */
function passFeature(commit: string, reviewer: Actor = REVIEWER) {
  store.appendRun(reviewer, { role: "reviewer" });
  return reviewRecord(store, reviewer, { feature: FEATURE, commit, verdict: "pass" }, context());
}

type AgentActor = Extract<Actor, { kind: "agent" }>;

const waive = () => featureWaive(store, HUMAN, { feature: FEATURE, reason: "the Human waived it" }, context());
const openPr = (fields: Record<string, unknown> = {}) => featurePr(store, PLANNER, { feature: FEATURE, title: "The goal", ...fields }, context());

/** Puts a commit on the feature branch outside any task, through a checkout of its own; returns it. */
function outsideCommit(file = "outside.txt"): string {
  const holder = path.join(scratch, `holder-${file}`);
  git(project, "worktree", "add", "-q", holder, FEATURE);
  const commit = commitFile(holder, file);
  git(project, "worktree", "remove", "--force", holder);
  return commit;
}

describe("no review while a task on the branch is open", () => {
  test("a task in progress refuses the verdict, names the task, and records nothing", async () => {
    const goal = await featureWithWork();
    const open = startTask(["b.txt"], { feature: FEATURE });
    const error = refusal(() => passFeature(goal.tip));
    expect(error.message).toContain(open.id);
    expect(error.message).toContain("not done or abandoned");
    expect(store.listFeatureReviews(goal.featureId)).toEqual([]);
  });

  test("once the open task is closed, the verdict is recorded", async () => {
    await featureWithWork();
    const open = startTask(["b.txt"], { feature: FEATURE });
    commitFile(open.worktree, "b.txt");
    await taskClose(store, WORKER, { id: open.id }, context());
    expect(passFeature(tip()).covered).toBe(true);
  });
});

describe("no review or pull request unless the tip holds the base", () => {
  test("feature_review refuses a tip that does not hold the local base, and says to run feature_update", async () => {
    const goal = await featureWithWork();
    const base = commitFile(project, "base.txt");
    const error = refusal(() => passFeature(goal.tip));
    expect(error.message).toContain(base);
    expect(error.message).toContain("feature_update");
    expect(store.listFeatureReviews(goal.featureId)).toEqual([]);
  });

  test("after feature_update the review is recorded", async () => {
    await featureWithWork();
    commitFile(project, "base.txt");
    const updated = featureUpdate(store, PLANNER, { feature: FEATURE }, context());
    expect(passFeature(updated.to).covered).toBe(true);
  });

  test("feature_pr refuses a tip that does not hold the base, even with a waiver at the tip", async () => {
    await featureWithWork();
    waive();
    commitFile(project, "base.txt");
    const error = await asyncRefusal(() => openPr());
    expect(error.message).toContain("feature_update");
    expect(store.findFeature(FEATURE)!.state).toBe("open");
  });

  test("feature_pr with needed_by refuses a tip that does not hold the base too", async () => {
    await featureWithWork();
    waive();
    commitFile(project, "base.txt");
    const error = await asyncRefusal(() => openPr({ needed_by: "feat/other" }));
    expect(error.message).toContain("feature_update");
  });

  test("the fetched base on origin counts: a base commit only origin has refuses the review", async () => {
    const goal = await featureWithWork();
    const origin = path.join(scratch, "origin.git");
    git(scratch, "init", "-q", "--bare", origin);
    git(project, "remote", "add", "origin", origin);
    git(project, "push", "-q", "origin", "refs/heads/main:refs/heads/main");
    const other = path.join(scratch, "other");
    git(scratch, "clone", "-q", "-b", "main", origin, other);
    git(other, "config", "user.name", "t");
    git(other, "config", "user.email", "t@example.com");
    const theirs = commitFile(other, "theirs.txt");
    git(other, "push", "-q", "origin", "main");
    git(project, "fetch", "-q", "origin");
    const error = refusal(() => passFeature(goal.tip));
    expect(error.message).toContain(theirs);
    expect(error.message).toContain("feature_update");
  });
});

describe("the tip must be one tmb made, at review, waiver and pull request", () => {
  test("feature_waive refuses an outside commit after the last fold, and records no waiver", async () => {
    const goal = await featureWithWork();
    const theirs = outsideCommit();
    const error = refusal(waive);
    expect(error.message).toContain(`is at ${theirs}`);
    expect(error.message).toContain(`last tip tmb made is ${goal.tip}`);
    expect(store.listWaivers()).toEqual([]);
  });

  test("feature_pr refuses an outside commit after the last fold, even with a waiver at the tip", async () => {
    await featureWithWork();
    const theirs = outsideCommit();
    // A waiver recorded on the outside commit before this gate existed still opens nothing.
    store.recordWaiver(HUMAN, { featureId: store.findFeature(FEATURE)!.id, commitSha: theirs, reason: "old", detail: {} });
    const error = await asyncRefusal(() => openPr());
    expect(error.message).toContain(`is at ${theirs}`);
    expect(store.findFeature(FEATURE)!.state).toBe("open");
  });

  test("a branch with no fold yet: an outside commit is refused at review, waiver and pull request", async () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    const theirs = outsideCommit();
    for (const call of [async () => passFeature(theirs), async () => waive(), () => openPr()]) {
      const error = await asyncRefusal(call);
      expect(error.message).toContain(`is at ${theirs}`);
      expect(error.message).toContain("tmb made no tip on it yet");
    }
    expect(store.listWaivers()).toEqual([]);
    expect(store.listFeatureReviews(store.findFeature(FEATURE)!.id)).toEqual([]);
  });

  test("a branch with no fold yet, still at the commit it was cut at, is waived", () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    expect(waive().commit).toBe(tip());
  });

  test("the tip a feature_update made counts as tmb's at the waiver", async () => {
    await featureWithWork();
    commitFile(project, "base.txt");
    const updated = featureUpdate(store, PLANNER, { feature: FEATURE }, context());
    expect(waive().commit).toBe(updated.to);
  });
});

describe("a merge of the base that any tool made", () => {
  /** Merges `ref` into the feature branch with plain git, as no tmb tool does; returns the merge. */
  function mergeIntoFeature(ref: string): string {
    const holder = path.join(scratch, "merger");
    git(project, "worktree", "add", "-q", holder, FEATURE);
    git(holder, "merge", "-q", "--no-ff", "-m", `merge ${ref}`, ref);
    const merge = git(holder, "rev-parse", "HEAD");
    git(project, "worktree", "remove", "--force", holder);
    return merge;
  }

  test("is reviewed and passed, and a second one on top of it too", async () => {
    await featureWithWork();
    commitFile(project, "base.txt");
    mergeIntoFeature("main");
    commitFile(project, "base2.txt");
    const merge = mergeIntoFeature("main");
    expect(passFeature(merge).covered).toBe(true);
  });

  test("is taken on a branch tmb made no tip on", () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    commitFile(project, "base.txt");
    // The branch has no commit of its own, so --no-ff is what makes a merge of the base.
    const merge = mergeIntoFeature("main");
    expect(waive().commit).toBe(merge);
  });

  test("leaves a plain commit on top of it refused, with no tool named", async () => {
    const goal = await featureWithWork();
    commitFile(project, "base.txt");
    mergeIntoFeature("main");
    const theirs = outsideCommit();
    const error = refusal(() => passFeature(theirs));
    expect(error.message).toContain(`last tip tmb made is ${goal.tip}`);
    expect(error.message).not.toMatch(/feature_update|git |gh /);
    expect(store.listFeatureReviews(goal.featureId)).toEqual([]);
  });

  test("leaves a plain commit under it refused", async () => {
    await featureWithWork();
    outsideCommit();
    commitFile(project, "base.txt");
    const merge = mergeIntoFeature("main");
    expect(refusal(() => passFeature(merge)).message).toContain(`is at ${merge}`);
  });

  test("a merge of any other branch is refused", async () => {
    await featureWithWork();
    git(project, "checkout", "-q", "-b", "other");
    commitFile(project, "other.txt");
    git(project, "checkout", "-q", "main");
    const merge = mergeIntoFeature("other");
    expect(refusal(() => passFeature(merge)).message).toContain(`is at ${merge}`);
  });
});

describe("the reviewer wrote none of the branch's tasks", () => {
  /** A session of its own on `host`, whose main agent takes `role`; returns the actor of that agent in `as` role. */
  function sessionActor(host: string, sessionRole: string, as: string): AgentActor {
    const session = store.openSession({ host, hostSessionId: `${host}-session`, role: sessionRole });
    return { kind: "agent", role: as, host, session };
  }

  test("a reviewer acting in the session a worker ran one of the branch's tasks in is refused", async () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    const worker = sessionActor("host-w", "worker", "worker");
    const started = startTask(["a.txt"], { feature: FEATURE });
    store.appendRun(worker, { role: "worker", taskId: started.id });
    commitFile(started.worktree, "a.txt");
    await taskClose(store, worker, { id: started.id }, context());
    const sameSession: AgentActor = { ...worker, role: "reviewer" };
    const error = refusal(() => passFeature(tip(), sameSession));
    expect(error.message).toContain(started.id);
    expect(error.message).toContain("wrote");
    expect(store.listFeatureReviews(store.findFeature(FEATURE)!.id)).toEqual([]);
  });

  test("a reviewer acting in the session a task was made in is refused", async () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    const maker = sessionActor("host-m", "reviewer", "planner");
    const started = taskStart(store, maker, { issue_id: issueId, kind: "code", intent: "Change a.txt", files: ["a.txt"], criteria: ["SC1"], feature: FEATURE }, context());
    commitFile(started.worktree, "a.txt");
    await taskClose(store, WORKER, { id: started.id }, context());
    const error = refusal(() => passFeature(tip(), { ...maker, role: "reviewer" }));
    expect(error.message).toContain(started.id);
  });

  test("a reviewer in a session of its own is recorded", async () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    const worker = sessionActor("host-w", "worker", "worker");
    const started = startTask(["a.txt"], { feature: FEATURE });
    store.appendRun(worker, { role: "worker", taskId: started.id });
    commitFile(started.worktree, "a.txt");
    await taskClose(store, worker, { id: started.id }, context());
    expect(passFeature(tip(), sessionActor("host-r", "reviewer", "reviewer")).covered).toBe(true);
  });

  test("subagents of one planner session cannot be told apart, so a reviewer subagent there is recorded", async () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    const planner = sessionActor("host-p", "planner", "planner");
    const started = taskStart(store, planner, { issue_id: issueId, kind: "code", intent: "Change a.txt", files: ["a.txt"], criteria: ["SC1"], feature: FEATURE }, context());
    const worker: AgentActor = { ...planner, role: "worker" };
    store.appendRun(worker, { role: "worker", taskId: started.id });
    commitFile(started.worktree, "a.txt");
    await taskClose(store, worker, { id: started.id }, context());
    expect(passFeature(tip(), { ...planner, role: "reviewer" }).covered).toBe(true);
  });

  test("a reviewer whose session is unknown is not refused on this rule", async () => {
    const goal = await featureWithWork();
    expect(passFeature(goal.tip).covered).toBe(true);
  });
});

/** A JUnit XML report holding one testcase per entry, failed when its outcome says so. */
function report(cases: Record<string, "passed" | "failed">): string {
  const body = Object.entries(cases)
    .map(([name, outcome]) => (outcome === "failed" ? `<testcase name="${name}"><failure message="no"/></testcase>` : `<testcase name="${name}"/>`))
    .join("");
  return `<?xml version="1.0"?><testsuites><testsuite name="suite.test.ts">${body}</testsuite></testsuites>`;
}

describe("feature_pr runs pr_tests on the tip and the base", () => {
  /**
   * The base commits `results.xml`, the feature branch's task replaces it, and pr_tests copies it to
   * the report, logging each run in `runs.log` outside the worktrees.
   */
  async function featureWithResults(base: Record<string, "passed" | "failed">, atTip: Record<string, "passed" | "failed">, setPrTests = true): Promise<{ runs: () => number }> {
    commitFile(project, "results.xml", report(base));
    featureStart(store, HUMAN, { name: FEATURE }, context());
    const started = startTask(["results.xml"], { feature: FEATURE });
    // A newline more, so the task commits a change even when the outcomes are the same.
    commitFile(started.worktree, "results.xml", `${report(atTip)}\n`);
    await taskClose(store, WORKER, { id: started.id }, context());
    const log = path.join(scratch, "runs.log");
    if (setPrTests) writeSetting(store, HUMAN, "pr_tests", { command: `cp results.xml out.xml && echo run >> '${log}'`, report: "out.xml" });
    waive();
    return { runs: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line !== "").length : 0) };
  }

  test("a test that fails on the tip and passes on the base refuses, naming it and both commits, and opens nothing", async () => {
    const { runs } = await featureWithResults({ greets: "passed", waves: "failed" }, { greets: "failed", waves: "failed" });
    const base = git(project, "rev-parse", "main");
    const error = await asyncRefusal(() => openPr());
    expect(error.code).toBe("refused");
    expect(error.message).toContain("1 test fails on its tip");
    expect(error.message).toContain('"suite.test.ts > greets"');
    expect(error.message).not.toContain("waves");
    expect(error.message).toContain(tip());
    expect(error.message).toContain(base);
    expect(error.message).toContain(`fixes them in a task on ${FEATURE}`);
    expect(store.findFeature(FEATURE)!.state).toBe("open");
    expect(runs()).toBe(2);
    expect(readdirSync(path.join(project, ".tmb", "worktrees")).filter((name) => name.startsWith("pr-tests-"))).toEqual([]);
  });

  test("with a remote, the refusal pushes nothing", async () => {
    await featureWithResults({ greets: "passed" }, { greets: "failed" });
    const origin = path.join(scratch, "origin.git");
    git(scratch, "init", "-q", "--bare", origin);
    git(project, "remote", "add", "origin", origin);
    expect((await asyncRefusal(() => openPr())).message).toContain('"suite.test.ts > greets"');
    expect(git(origin, "for-each-ref", "refs/heads")).toBe("");
    expect(store.findFeature(FEATURE)).toMatchObject({ state: "open", prUrl: null });
  });

  test("a new test that fails on the tip refuses too", async () => {
    await featureWithResults({ greets: "passed" }, { greets: "passed", fresh: "failed" });
    expect((await asyncRefusal(() => openPr())).message).toContain('"suite.test.ts > fresh"');
  });

  test("a test failing on both the tip and the base does not block: the branch is ready", async () => {
    await featureWithResults({ greets: "passed", waves: "failed" }, { greets: "passed", waves: "failed" });
    expect((await openPr()).url).toBeNull();
    expect(store.findFeature(FEATURE)!.state).toBe("approved");
  });

  test("a second feature_pr against the same base commit reuses the base's outcomes, running only the tip", async () => {
    const { runs } = await featureWithResults({ greets: "passed" }, { greets: "failed" });
    await asyncRefusal(() => openPr());
    expect(runs()).toBe(2);
    await asyncRefusal(() => openPr());
    expect(runs()).toBe(3);
  });

  test("a report that is missing refuses with the command's output, opening nothing", async () => {
    await featureWithResults({ greets: "passed" }, { greets: "passed" });
    writeSetting(store, HUMAN, "pr_tests", { command: "echo no report here", report: "out.xml" });
    const error = await asyncRefusal(() => openPr());
    expect(error.message).toContain("tmb cannot compare its tests");
    expect(error.message).toContain("wrote no report at out.xml");
    expect(error.message).toContain("no report here");
    expect(store.findFeature(FEATURE)!.state).toBe("open");
  });

  test("pr_tests time limit: feature_pr runs the suite under the gate's own limit, not a close check's", async () => {
    const { runs } = await featureWithResults({ greets: "passed" }, { greets: "passed" });
    const log = path.join(scratch, "runs.log");
    writeSetting(store, HUMAN, "pr_tests", { command: `sleep 1 && cp results.xml out.xml && echo run >> '${log}'`, report: "out.xml" });
    // A close check's limit far below the run's length does not reach the gate.
    expect((await featurePr(store, PLANNER, { feature: FEATURE, title: "The goal" }, { ...context(), checkTimeoutMs: 100, prTestsTimeoutMs: 20_000 })).url).toBeNull();
    expect(runs()).toBe(2);
  });

  test("pr_tests time limit: a run past the gate's limit refuses as before, opening nothing", async () => {
    await featureWithResults({ greets: "passed" }, { greets: "passed" });
    writeSetting(store, HUMAN, "pr_tests", { command: "sleep 10 && cp results.xml out.xml", report: "out.xml" });
    const error = await asyncRefusal(() => featurePr(store, PLANNER, { feature: FEATURE, title: "The goal" }, { ...context(), checkTimeoutMs: 60_000, prTestsTimeoutMs: 1000 }));
    expect(error.code).toBe("refused");
    expect(error.message).toContain("tmb cannot compare its tests");
    expect(error.message).toContain("stopped after the 1 s time limit");
    expect(store.findFeature(FEATURE)!.state).toBe("open");
  });

  test("with pr_tests unset, feature_pr runs no tests and the branch is ready as before", async () => {
    const { runs } = await featureWithResults({ greets: "passed" }, { greets: "failed" }, false);
    expect(readSettings(store).pr_tests).toBeNull();
    expect((await openPr()).url).toBeNull();
    expect(runs()).toBe(0);
  });
});

describe("per-repo pr_tests: feature_pr runs the setting of the feature branch's repo", () => {
  /**
   * A workspace of the repos api and web, each committing `results.xml` with one passing test; the
   * pr_tests command copies it to the report and logs each run, with the repo's name, in `runs.log`.
   */
  function workspace(): { dir: string; own: Store; command: (repo: string) => PrTests; runs: () => string[] } {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-pr-tests-repos-")));
    for (const name of ["api", "web"]) {
      const repoDir = path.join(dir, name);
      mkdirSync(repoDir);
      git(repoDir, "init", "-q", "-b", "main");
      git(repoDir, "config", "user.name", "t");
      git(repoDir, "config", "user.email", "t@example.com");
      writeFileSync(path.join(repoDir, "results.xml"), report({ greets: "passed" }));
      git(repoDir, "add", ".");
      git(repoDir, "commit", "-q", "-m", "first");
    }
    const opened = openProjectStore(dir, { create: true });
    if (!opened.ok) throw opened.error;
    const log = path.join(dir, "runs.log");
    return {
      dir,
      own: opened.store,
      command: (repo) => ({ command: `cp results.xml out.xml && echo ${repo} >> '${log}'`, report: "out.xml" }),
      runs: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line !== "") : []),
    };
  }

  /** Opens the pull request of a waived feature branch cut in `repo`. */
  async function prIn(own: Store, dir: string, repo: string) {
    featureStart(own, HUMAN, { name: FEATURE, repo }, { projectDir: dir });
    featureWaive(own, HUMAN, { feature: FEATURE, reason: "the Human waived it" }, { projectDir: dir });
    return await featurePr(own, PLANNER, { feature: FEATURE, title: "The goal" }, { projectDir: dir });
  }

  test("per-repo pr_tests: a branch of a repo with its own pr_tests runs that repo's command, not the project-wide one", async () => {
    const { dir, own, command, runs } = workspace();
    try {
      writeSetting(own, HUMAN, "repos", { api: { base_branch: "main", checks: ["true"], pr_tests: command("api") }, web: { base_branch: "main", checks: ["true"] } });
      writeSetting(own, HUMAN, "branching_strategy", "feature-branch");
      writeSetting(own, HUMAN, "pr_tests", command("project-wide"));
      expect((await prIn(own, dir, "api")).url).toBeNull();
      expect(runs()).toEqual(["api", "api"]);
    } finally {
      own.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("per-repo pr_tests: a branch of a repo with none, with the project-wide one unset, runs no tests", async () => {
    const { dir, own, command, runs } = workspace();
    try {
      writeSetting(own, HUMAN, "repos", { api: { base_branch: "main", checks: ["true"], pr_tests: command("api") }, web: { base_branch: "main", checks: ["true"] } });
      writeSetting(own, HUMAN, "branching_strategy", "feature-branch");
      expect((await prIn(own, dir, "web")).url).toBeNull();
      expect(own.findFeature(FEATURE)!.state).toBe("approved");
      expect(runs()).toEqual([]);
    } finally {
      own.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("per-repo pr_tests: a branch of a repo with none runs the project-wide one when it is set", async () => {
    const { dir, own, command, runs } = workspace();
    try {
      writeSetting(own, HUMAN, "repos", { api: { base_branch: "main", checks: ["true"], pr_tests: command("api") }, web: { base_branch: "main", checks: ["true"] } });
      writeSetting(own, HUMAN, "branching_strategy", "feature-branch");
      writeSetting(own, HUMAN, "pr_tests", command("project-wide"));
      expect((await prIn(own, dir, "web")).url).toBeNull();
      expect(runs()).toEqual(["project-wide", "project-wide"]);
    } finally {
      own.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

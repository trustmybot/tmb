// The gates on a feature branch's review, waiver and pull request (the Feature branch workflow audit,
// rules 5, 6b, 7 and 9): no review while a task on the branch is open; no review or pull request
// unless the tip holds the base; the tip must be one tmb made at review, waiver and pull request,
// a branch with no fold yet included; and the reviewer wrote none of the branch's tasks.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { featureBrief, featureList, featureStart, featureWaive, reviewRecord, taskClose, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { type PrTests, readSettings, unsetSetting, writeSetting } from "../../../../../src/engine/index.ts";
import { git } from "../../../../lib/git.ts";
import { commitFile, mergeInto, context, FEATURE, HUMAN, issueId, PLANNER, preparedProject, project, asyncRefusal, refusal, REVIEWER, scratch, startTask, store, tip, useFeatureProject, WORKER, featureWithWork } from "./feature-branch-fixtures.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";
import { allDone, reviewTicks } from "../../../../lib/checklist.ts";

setDefaultTimeout(30_000);

useFeatureProject();

/** A pass at `commit` by `reviewer`, from a reviewer run that reviewer's host started. */
async function passFeature(commit: string, reviewer: Actor = REVIEWER) {
  store.appendRun(reviewer, { role: "reviewer" });
  return await reviewRecord(store, reviewer, { feature: FEATURE, commit, verdict: "pass", checklist: reviewTicks(store, project, FEATURE, commit) }, context());
}

type AgentActor = Extract<Actor, { kind: "agent" }>;

const waive = () => featureWaive(store, HUMAN, { feature: FEATURE, reason: "the Human waived it" }, context());

/** Gives the project a remote named origin that holds its main; returns the bare repository. */
function addOrigin(): string {
  const origin = path.join(scratch, "origin.git");
  git(scratch, "init", "-q", "--bare", origin);
  git(project, "remote", "add", "origin", origin);
  git(project, "push", "-q", "origin", "refs/heads/main:refs/heads/main");
  return origin;
}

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
    const error = await asyncRefusal(() => passFeature(goal.tip));
    expect(error.message).toContain(open.id);
    expect(error.message).toContain("not done or abandoned");
    expect(store.listFeatureReviews(goal.featureId)).toEqual([]);
  });

  test("after a cover, the refusal holds the push until the new tip is covered", async () => {
    const goal = await featureWithWork();
    await passFeature(goal.tip);
    commitFile(project, "base.txt");
    addOrigin();
    expect((await asyncRefusal(() => passFeature(goal.tip))).message).toContain("push it only once a pass or a waiver covers the new tip");
  });

  test("with no origin, the merge queue of the remote issue_remote names holds no review, and GitHub is not asked", async () => {
    git(project, "remote", "add", "upstream", "https://github.com/octo/shop.git");
    writeSetting(store, HUMAN, "issue_remote", "upstream");
    const goal = await featureWithWork();
    const checklist = reviewTicks(store, project, FEATURE, goal.tip);
    commitFile(project, "base.txt");
    const asked: string[] = [];
    store.appendRun(REVIEWER, { role: "reviewer" });
    const error = await asyncRefusal(() => reviewRecord(store, REVIEWER, { feature: FEATURE, commit: goal.tip, verdict: "pass", checklist }, {
      ...context(),
      githubApi: (_dir, _repo, endpoint) => {
        asked.push(endpoint);
        return { ok: true, stdout: JSON.stringify([{ type: "merge_queue" }]) };
      },
    }));
    expect(error.message).toContain(`Merge the local base branch main into ${FEATURE}`);
    expect(asked).toEqual([]);
    expect(store.listFeatureReviews(goal.featureId)).toEqual([]);
  });

  test("with the pull request open, the refusal holds the push until the new tip is covered", async () => {
    const goal = await featureWithWork();
    store.updateFeature(PLANNER, goal.featureId, { state: "pr_open" });
    commitFile(project, "base.txt");
    addOrigin();
    expect((await asyncRefusal(() => passFeature(goal.tip))).message).toContain("push it only once a pass or a waiver covers the new tip");
  });

  test("once the open task is closed, the verdict is recorded", async () => {
    await featureWithWork();
    const open = startTask(["b.txt"], { feature: FEATURE });
    commitFile(open.worktree, "b.txt");
    await taskClose(store, WORKER, allDone(store, open.id), context());
    expect((await passFeature(tip())).covered).toBe(true);
  });
});

describe("a close holds its push once a commit of the round was covered", () => {
  test("the backup push goes before the first cover and after a reopen, and is held between them", async () => {
    const origin = addOrigin();
    const onOrigin = () => git(origin, "rev-parse", FEATURE);
    const land = async (file: string) => {
      const started = startTask([file], { feature: FEATURE });
      commitFile(started.worktree, file);
      return await taskClose(store, WORKER, allDone(store, started.id), context());
    };
    const goal = await featureWithWork();
    expect(onOrigin()).toBe(goal.tip);
    await passFeature(goal.tip);

    const held = await land("fix.txt");
    expect(held.push).toMatchObject({ result: "skipped", detail: expect.stringContaining("once it is reviewed or waived") });
    expect(onOrigin()).toBe(goal.tip);

    store.updateFeature(PLANNER, goal.featureId, { state: "merged" });
    featureStart(store, HUMAN, { name: FEATURE }, context());
    expect((await land("next.txt")).push).toMatchObject({ result: "pushed" });
    expect(onOrigin()).toBe(tip());
  });
});

describe("a close with no remote", () => {
  test("says nothing about pushing, also after a pass", async () => {
    const goal = await featureWithWork();
    await passFeature(goal.tip);
    const started = startTask(["fix.txt"], { feature: FEATURE });
    commitFile(started.worktree, "fix.txt");
    expect((await taskClose(store, WORKER, allDone(store, started.id), context())).push).toEqual({ result: "skipped", detail: "the repository has no remote named origin" });
  });
});

describe("no review unless the tip holds the base", () => {
  test("feature_review refuses a tip that does not hold the local base, and says to bring the base in", async () => {
    const goal = await featureWithWork();
    // A review opened before the base moved, as every review is, excuses nothing.
    featureBrief(store, PLANNER, { feature: FEATURE, review: "standard" }, context());
    expect(store.findFeature(FEATURE)!.openedReview).toBe("standard");
    const base = commitFile(project, "base.txt");
    const error = await asyncRefusal(() => passFeature(goal.tip));
    expect(error.message).toContain(base);
    expect(error.message).toContain("Merge the local base branch main into feat/goal");
    expect(store.listFeatureReviews(goal.featureId)).toEqual([]);
  });

  test("once the base is merged in, the review is recorded", async () => {
    await featureWithWork();
    commitFile(project, "base.txt");
    const updated = { to: mergeInto(project, path.join(scratch, "holder"), FEATURE) };
    expect((await passFeature(updated.to)).covered).toBe(true);
  });

  test("the fetched base on origin counts: a base commit only origin has refuses the review", async () => {
    const goal = await featureWithWork();
    const origin = addOrigin();
    const other = path.join(scratch, "other");
    git(scratch, "clone", "-q", "-b", "main", origin, other);
    git(other, "config", "user.name", "t");
    git(other, "config", "user.email", "t@example.com");
    const theirs = commitFile(other, "theirs.txt");
    git(other, "push", "-q", "origin", "main");
    git(project, "fetch", "-q", "origin");
    const error = await asyncRefusal(() => passFeature(goal.tip));
    expect(error.message).toContain(theirs);
    expect(error.message).toContain("Merge main into feat/goal and push it");
  });
});

describe("the steps named on a tip behind its base", () => {
  const REMOTE_STEPS = /fetch|push|pull request/u;

  test("with no origin, a waiver and a refused verdict say to merge the local base and review the new tip", async () => {
    const goal = await featureWithWork();
    const base = commitFile(project, "base.txt");
    const refused = `the feature branch ${FEATURE} at ${goal.tip} does not hold the tip of its base branch main (${base}), so the verdict was not recorded. Merge the local base branch main into ${FEATURE}, then the branch is reviewed at its new tip`;
    expect((await asyncRefusal(() => passFeature(goal.tip))).message).toBe(refused);
    const { next, localMerge } = await waive();
    expect(next).toBe(`the repository has no remote, and ${FEATURE} is not approved yet: ${goal.tip} does not hold the tip of the base branch main (${base}): merge the local base branch main into ${FEATURE}, and review the new tip`);
    expect(localMerge).toBeNull();
    // The waiver covered a commit of the branch, which with an origin holds the push.
    expect((await asyncRefusal(() => passFeature(goal.tip))).message).toBe(refused);
    for (const text of [refused, next]) expect(text).not.toMatch(REMOTE_STEPS);
  });

  test("with an origin, they name the fetch, the push and the pull request", async () => {
    const goal = await featureWithWork();
    const base = commitFile(project, "base.txt");
    addOrigin();
    const refused = (push: string) => `the feature branch ${FEATURE} at ${goal.tip} does not hold the tip of its base branch main (${base}), so the verdict was not recorded. Merge main into ${FEATURE}${push}, then the branch is reviewed at its new tip`;
    expect((await asyncRefusal(() => passFeature(goal.tip))).message).toStartWith(refused(" and push it"));
    expect((await waive()).next).toBe(`the pull request waits: ${goal.tip} does not hold the tip of the base branch main (${base}): fetch main, merge it into ${FEATURE}, and open the pull request only once the new tip is reviewed`);
    expect((await asyncRefusal(() => passFeature(goal.tip))).message).toStartWith(refused(", and push it only once a pass or a waiver covers the new tip"));
  });
});

describe("the tip must be one tmb made, at review and waiver", () => {
  test("feature_waive refuses an outside commit after the last fold, and records no waiver", async () => {
    const goal = await featureWithWork();
    const theirs = outsideCommit();
    const error = await asyncRefusal(waive);
    expect(error.message).toContain(`is at ${theirs}`);
    expect(error.message).toContain(`last tip tmb made is ${goal.tip}`);
    expect(store.listWaivers()).toEqual([]);
  });

  test("a branch with no fold yet: an outside commit is refused at review and waiver", async () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    const theirs = outsideCommit();
    for (const call of [async () => passFeature(theirs), async () => waive()]) {
      const error = await asyncRefusal(call);
      expect(error.message).toContain(`is at ${theirs}`);
      expect(error.message).toContain("tmb made no tip on it yet");
    }
    expect(store.listWaivers()).toEqual([]);
    expect(store.listFeatureReviews(store.findFeature(FEATURE)!.id)).toEqual([]);
  });

  test("a branch with no fold yet, still at the commit it was cut at, is waived", async () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    expect((await waive()).commit).toBe(tip());
  });

  test("the tip a base merge made counts as tmb's at the waiver", async () => {
    await featureWithWork();
    commitFile(project, "base.txt");
    const updated = { to: mergeInto(project, path.join(scratch, "holder"), FEATURE) };
    expect((await waive()).commit).toBe(updated.to);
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
    expect((await passFeature(merge)).covered).toBe(true);
  });

  test("is taken on a branch tmb made no tip on", async () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    commitFile(project, "base.txt");
    // The branch has no commit of its own, so --no-ff is what makes a merge of the base.
    const merge = mergeIntoFeature("main");
    expect((await waive()).commit).toBe(merge);
  });

  test("leaves a plain commit on top of it refused, with no tool named", async () => {
    const goal = await featureWithWork();
    commitFile(project, "base.txt");
    mergeIntoFeature("main");
    const theirs = outsideCommit();
    const error = await asyncRefusal(() => passFeature(theirs));
    expect(error.message).toContain(`last tip tmb made is ${goal.tip}`);
    expect(error.message).not.toMatch(/feature_update|git |gh /);
    expect(store.listFeatureReviews(goal.featureId)).toEqual([]);
  });

  test("leaves a plain commit under it refused", async () => {
    await featureWithWork();
    outsideCommit();
    commitFile(project, "base.txt");
    const merge = mergeIntoFeature("main");
    expect((await asyncRefusal(() => passFeature(merge))).message).toContain(`is at ${merge}`);
  });

  test("a merge of any other branch is refused", async () => {
    await featureWithWork();
    git(project, "checkout", "-q", "-b", "other");
    commitFile(project, "other.txt");
    git(project, "checkout", "-q", "main");
    const merge = mergeIntoFeature("other");
    expect((await asyncRefusal(() => passFeature(merge))).message).toContain(`is at ${merge}`);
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
    const started = startTask(["a.ts"], { feature: FEATURE });
    store.appendRun(worker, { role: "worker", taskId: started.id });
    commitFile(started.worktree, "a.ts");
    await taskClose(store, worker, allDone(store, started.id), context());
    const sameSession: AgentActor = { ...worker, role: "reviewer" };
    const error = await asyncRefusal(() => passFeature(tip(), sameSession));
    expect(error.message).toContain(started.id);
    expect(error.message).toContain("wrote");
    expect(store.listFeatureReviews(store.findFeature(FEATURE)!.id)).toEqual([]);
  });

  test("a reviewer acting in the session a task was made in is refused", async () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    const maker = sessionActor("host-m", "reviewer", "planner");
    const started = taskStart(store, maker, { issue_id: issueId, kind: "code", intent: "Change a.ts", files: ["a.ts"], criteria: ["SC1"], feature: FEATURE }, context());
    commitFile(started.worktree, "a.ts");
    await taskClose(store, WORKER, allDone(store, started.id), context());
    const error = await asyncRefusal(() => passFeature(tip(), { ...maker, role: "reviewer" }));
    expect(error.message).toContain(started.id);
  });

  test("a reviewer in a session of its own is recorded", async () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    const worker = sessionActor("host-w", "worker", "worker");
    const started = startTask(["a.ts"], { feature: FEATURE });
    store.appendRun(worker, { role: "worker", taskId: started.id });
    commitFile(started.worktree, "a.ts");
    await taskClose(store, worker, allDone(store, started.id), context());
    expect((await passFeature(tip(), sessionActor("host-r", "reviewer", "reviewer"))).covered).toBe(true);
  });

  test("subagents of one planner session cannot be told apart, so a reviewer subagent there is recorded", async () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    const planner = sessionActor("host-p", "planner", "planner");
    const started = taskStart(store, planner, { issue_id: issueId, kind: "code", intent: "Change a.ts", files: ["a.ts"], criteria: ["SC1"], feature: FEATURE }, context());
    const worker: AgentActor = { ...planner, role: "worker" };
    store.appendRun(worker, { role: "worker", taskId: started.id });
    commitFile(started.worktree, "a.ts");
    await taskClose(store, worker, allDone(store, started.id), context());
    expect((await passFeature(tip(), { ...planner, role: "reviewer" })).covered).toBe(true);
  });

  test("a reviewer whose session is unknown is not refused on this rule", async () => {
    const goal = await featureWithWork();
    expect((await passFeature(goal.tip)).covered).toBe(true);
  });
});

/** A JUnit XML report holding one testcase per entry, failed when its outcome says so. */
function report(cases: Record<string, "passed" | "failed">): string {
  const body = Object.entries(cases)
    .map(([name, outcome]) => (outcome === "failed" ? `<testcase name="${name}"><failure message="no"/></testcase>` : `<testcase name="${name}"/>`))
    .join("");
  return `<?xml version="1.0"?><testsuites><testsuite name="suite.test.ts">${body}</testsuite></testsuites>`;
}

describe("a pass and a waiver run pr_tests on the tip, and on the base when that run is not clean", () => {
  /**
   * The base commits `results.xml`, the feature branch's task replaces it, and pr_tests copies it to
   * the report, logging each run in `runs.log` outside the worktrees.
   */
  async function featureWithResults(base: Record<string, "passed" | "failed">, atTip: Record<string, "passed" | "failed">, setPrTests = true): Promise<{ runs: () => number }> {
    await preparedProject("review-gates' feature with results", [base, atTip], async () => {
      commitFile(project, "results.xml", report(base));
      featureStart(store, HUMAN, { name: FEATURE }, context());
      const started = startTask(["results.xml"], { feature: FEATURE });
      // A newline more, so the task commits a change even when the outcomes are the same.
      commitFile(started.worktree, "results.xml", `${report(atTip)}\n`);
      await taskClose(store, WORKER, allDone(store, started.id), context());
    });
    const log = path.join(scratch, "runs.log");
    if (setPrTests) writeSetting(store, HUMAN, "pr_tests", { command: `cp results.xml out.xml && echo run >> '${log}'`, report: "out.xml" });
    return { runs: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line !== "").length : 0) };
  }

  const state = () => store.findFeature(FEATURE)!.state;
  const recorded = () => store.listFeatureReviews(store.findFeature(FEATURE)!.id).length;
  const prTestsWorktrees = () => readdirSync(path.join(project, ".tmb", "worktrees")).filter((name) => name.startsWith("pr-tests-"));
  const calls = [
    { what: "pass", call: () => passFeature(tip()), refused: "the pass was not recorded" },
    { what: "waiver", call: () => waive(), refused: "the waiver was not recorded" },
  ];

  for (const { what, call, refused } of calls) {
    test(`a ${what} is refused, nothing recorded, when a test newly fails on the tip, naming it and both commits`, async () => {
      const { runs } = await featureWithResults({ greets: "passed", waves: "failed" }, { greets: "failed", waves: "failed" });
      const base = git(project, "rev-parse", "main");
      const error = await asyncRefusal(call);
      expect(error.code).toBe("refused");
      expect(error.message).toStartWith(`${refused}: 1 test fails on the tip ${tip()}`);
      expect(error.message).toContain('"suite.test.ts > greets"');
      expect(error.message).not.toContain("waves");
      expect(error.message).toContain(base);
      expect(error.message).toContain(`The planner fixes them in a task on ${FEATURE}.`);
      expect(error.message).not.toContain("feature_pr");
      expect(state()).toBe("open");
      expect(recorded()).toBe(0);
      expect(store.listWaivers()).toEqual([]);
      expect(runs()).toBe(2);
      expect(prTestsWorktrees()).toEqual([]);
    });

    test(`a ${what} is recorded when no test newly fails, and without a remote approves the branch with its local merge`, async () => {
      const { runs } = await featureWithResults({ greets: "passed", waves: "failed" }, { greets: "passed", waves: "failed" });
      const answer = await call();
      expect(runs()).toBe(2);
      expect(state()).toBe("approved");
      expect(answer.localMerge!.command).toBe(`git switch main && git merge --no-ff ${FEATURE}`);
      expect(answer.next).toContain("merge locally");
      expect(answer.next).not.toContain("feature_pr");
    });
  }

  for (const { what, call } of calls) {
    test(`a ${what} is recorded without a run at the base when every test passes on the tip, and a second runs nothing`, async () => {
      const { runs } = await featureWithResults({ greets: "failed" }, { greets: "passed" });
      await call();
      expect(runs()).toBe(1);
      await call();
      expect(runs()).toBe(1);
    });
  }

  test("with a remote, the pull request may open and the branch stays open", async () => {
    await featureWithResults({ greets: "passed" }, { greets: "passed" });
    const origin = path.join(scratch, "origin.git");
    git(scratch, "init", "-q", "--bare", origin);
    git(project, "remote", "add", "origin", origin);
    const answer = await passFeature(tip());
    expect(answer.localMerge).toBeNull();
    expect(answer.next).toContain("its pull request into main may then open");
    expect(state()).toBe("open");
  });

  test("a new test that fails on the tip refuses too", async () => {
    await featureWithResults({ greets: "passed" }, { greets: "passed", fresh: "failed" });
    expect((await asyncRefusal(() => passFeature(tip()))).message).toContain('"suite.test.ts > fresh"');
  });

  test("a fail verdict runs no suite", async () => {
    const { runs } = await featureWithResults({ greets: "passed" }, { greets: "failed" });
    store.appendRun(REVIEWER, { role: "reviewer" });
    await reviewRecord(store, REVIEWER, { feature: FEATURE, commit: tip(), verdict: "fail", blocking: ["a.ts:1 wrong"], checklist: reviewTicks(store, project, FEATURE, tip()) }, context());
    expect(runs()).toBe(0);
  });

  test("a refused result is not kept: the tip runs again, the base does not", async () => {
    const { runs } = await featureWithResults({ greets: "passed" }, { greets: "failed" });
    await asyncRefusal(() => waive());
    expect(runs()).toBe(2);
    await asyncRefusal(() => waive());
    expect(runs()).toBe(3);
  });

  const changes = [
    { what: "the tip moved", change: () => git(project, "update-ref", `refs/heads/${FEATURE}`, git(project, "commit-tree", `${FEATURE}^{tree}`, "-p", FEATURE, "-m", "moved")), says: FEATURE },
    { what: "the base moved", change: () => commitFile(project, "moved.txt"), says: "base" },
    { what: "a task opened", change: () => startTask(["b.txt"], { feature: FEATURE }), says: "task" },
    { what: "pr_tests changed", change: () => writeSetting(store, HUMAN, "pr_tests", { command: "false", report: "other.xml" }), says: "the setting pr_tests changed" },
    { what: "pr_tests was unset", change: () => unsetSetting(store, HUMAN, "pr_tests"), says: "the setting pr_tests changed" },
  ];
  for (const { what, change, says } of changes) {
    for (const { what: kind, call } of calls) {
      test(`${what} while the suite ran: the ${kind} is refused, nothing recorded`, async () => {
        const { runs } = await featureWithResults({ greets: "passed" }, { greets: "passed" });
        const pending = asyncRefusal(call);
        change();
        const error = await pending;
        expect(runs()).toBe(1);
        expect(error.message).toContain(says);
        expect(state()).toBe("open");
        expect(recorded()).toBe(0);
        expect(store.listWaivers()).toEqual([]);
        expect(error.code).toBe("refused");
      });
    }
  }

  // The tip holds the new base too, but the suite compared the tip with the old one.
  for (const { what, call, refused } of calls) {
    test(`the base moved to a commit the tip holds while the suite ran: the ${what} is refused, naming both bases`, async () => {
      await featureWithResults({ greets: "passed" }, { greets: "passed" });
      const before = git(project, "rev-parse", "main");
      const origin = path.join(scratch, "origin.git");
      git(scratch, "init", "-q", "--bare", origin);
      git(project, "remote", "add", "origin", origin);
      git(project, "push", "-q", "origin", "main");
      const held = tip();
      const pending = asyncRefusal(call);
      // Someone else's push moves origin's base to a commit the branch already holds.
      git(project, "push", "-q", "origin", `${held}:refs/heads/main`);
      const error = await pending;
      expect(error.message).toContain(`moved from ${before} to ${held}`);
      expect(error.message).toContain(refused.slice("the ".length));
      expect(recorded()).toBe(0);
      expect(store.listWaivers()).toEqual([]);
    });
  }

  test("an approved branch whose base is merged in by hand is open again when features are read", async () => {
    await featureWithResults({ greets: "passed" }, { greets: "passed" }, false);
    await waive();
    expect(state()).toBe("approved");
    commitFile(project, "moved.txt");
    mergeInto(project, path.join(scratch, "holder"), FEATURE);
    featureList(store, PLANNER, {}, context());
    expect(state()).toBe("open");
  });

  test("a fail recorded on an approved branch opens it", async () => {
    await featureWithResults({ greets: "passed" }, { greets: "passed" }, false);
    await passFeature(tip());
    expect(state()).toBe("approved");
    store.appendRun(REVIEWER, { role: "reviewer" });
    await reviewRecord(store, REVIEWER, { feature: FEATURE, commit: tip(), verdict: "fail", blocking: ["a.ts:1 wrong"], checklist: reviewTicks(store, project, FEATURE, tip()) }, context());
    expect(state()).toBe("open");
  });

  test("a second call after a clean run that did not record passes without running the suite again", async () => {
    const { runs } = await featureWithResults({ greets: "passed" }, { greets: "passed" });
    const before = tip();
    const pending = asyncRefusal(() => passFeature(before));
    git(project, "update-ref", `refs/heads/${FEATURE}`, git(project, "commit-tree", `${FEATURE}^{tree}`, "-p", FEATURE, "-m", "moved"));
    await pending;
    git(project, "update-ref", `refs/heads/${FEATURE}`, before);
    expect((await passFeature(before)).covered).toBe(true);
    expect(runs()).toBe(1);
  });

  test("a report that is missing refuses with the command's output, recording nothing", async () => {
    await featureWithResults({ greets: "passed" }, { greets: "passed" });
    writeSetting(store, HUMAN, "pr_tests", { command: "echo no report here", report: "out.xml" });
    const error = await asyncRefusal(() => passFeature(tip()));
    expect(error.message).toContain("tmb cannot compare the tests");
    expect(error.message).toContain("wrote no report at out.xml");
    expect(error.message).toContain("no report here");
    expect(recorded()).toBe(0);
  });

  const under = (limits: Record<string, number>) => {
    store.appendRun(REVIEWER, { role: "reviewer" });
    return reviewRecord(store, REVIEWER, { feature: FEATURE, commit: tip(), verdict: "pass", checklist: reviewTicks(store, project, FEATURE, tip()) }, { ...context(), ...limits });
  };

  test("pr_tests time limit: the suite runs under the gate's own limit, not a close check's", async () => {
    const { runs } = await featureWithResults({ greets: "passed" }, { greets: "passed" });
    const log = path.join(scratch, "runs.log");
    writeSetting(store, HUMAN, "pr_tests", { command: `sleep 1 && cp results.xml out.xml && echo run >> '${log}'`, report: "out.xml" });
    // A close check's limit far below the run's length does not reach the gate.
    expect((await under({ checkTimeoutMs: 100, prTestsTimeoutMs: 20_000 })).covered).toBe(true);
    expect(runs()).toBe(1);
  });

  test("pr_tests time limit: a run past the gate's limit refuses, recording nothing", async () => {
    await featureWithResults({ greets: "passed" }, { greets: "passed" });
    writeSetting(store, HUMAN, "pr_tests", { command: "sleep 10 && cp results.xml out.xml", report: "out.xml" });
    const error = await asyncRefusal(() => under({ checkTimeoutMs: 60_000, prTestsTimeoutMs: 1000 }));
    expect(error.message).toContain("tmb cannot compare the tests");
    expect(error.message).toContain("stopped after the 1 s time limit");
    expect(recorded()).toBe(0);
  });

  test("with pr_tests unset, a pass runs no tests", async () => {
    const { runs } = await featureWithResults({ greets: "passed" }, { greets: "failed" }, false);
    expect(readSettings(store).pr_tests).toBeNull();
    expect((await passFeature(tip())).covered).toBe(true);
    expect(runs()).toBe(0);
  });
});

describe("per-repo pr_tests: a waiver runs the setting of the feature branch's repo", () => {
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
    const opened = openCopiedProjectStore(dir);
    if (!opened.ok) throw opened.error;
    const log = path.join(dir, "runs.log");
    return {
      dir,
      own: opened.store,
      command: (repo) => ({ command: `cp results.xml out.xml && echo ${repo} >> '${log}'`, report: "out.xml" }),
      runs: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line !== "") : []),
    };
  }

  /** Waives a feature branch cut in `repo`. */
  async function prIn(own: Store, dir: string, repo: string) {
    featureStart(own, HUMAN, { name: FEATURE, repo }, { projectDir: dir });
    return await featureWaive(own, HUMAN, { feature: FEATURE, reason: "the Human waived it" }, { projectDir: dir });
  }

  test("per-repo pr_tests: a branch of a repo with its own pr_tests runs that repo's command, not the project-wide one", async () => {
    const { dir, own, command, runs } = workspace();
    try {
      writeSetting(own, HUMAN, "repos", { api: { base_branch: "main", checks: ["true"], pr_tests: command("api") }, web: { base_branch: "main", checks: ["true"] } });
      writeSetting(own, HUMAN, "pr_tests", command("project-wide"));
      expect((await prIn(own, dir, "api")).localMerge).not.toBeNull();
      expect(runs()).toEqual(["api"]);
    } finally {
      own.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the merge queue asked about is the one on the base branch of the feature branch's own repo", () => {
    const { dir, own } = workspace();
    try {
      const web = path.join(dir, "web");
      git(web, "branch", "-m", "main", "trunk");
      // git finds nothing at the address, so nothing is fetched and the local base is the newest.
      git(web, "config", `url.${path.join(dir, "gone.git")}.insteadOf`, "https://github.com/acme/web.git");
      git(web, "remote", "add", "origin", "https://github.com/acme/web.git");
      writeSetting(own, HUMAN, "repos", { api: { base_branch: "main", checks: ["true"] }, web: { base_branch: "trunk", checks: ["true"] } });
      featureStart(own, HUMAN, { name: FEATURE, repo: "web" }, { projectDir: dir });
      commitFile(web, "moved.txt");
      const asked: string[] = [];
      const brief = featureBrief(own, PLANNER, { feature: FEATURE }, {
        projectDir: dir,
        githubApi: (repoDir, _repo, endpoint) => {
          asked.push(`${path.basename(repoDir)} ${endpoint}`);
          return { ok: true, stdout: JSON.stringify([{ type: "merge_queue" }]) };
        },
      });
      expect(brief).toMatchObject({ holdsBase: false, lacksBase: { reviewHolds: true } });
      expect(asked).toEqual(["web repos/acme/web/rules/branches/trunk?per_page=100"]);
    } finally {
      own.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("per-repo pr_tests: a branch of a repo with none, with the project-wide one unset, runs no tests", async () => {
    const { dir, own, command, runs } = workspace();
    try {
      writeSetting(own, HUMAN, "repos", { api: { base_branch: "main", checks: ["true"], pr_tests: command("api") }, web: { base_branch: "main", checks: ["true"] } });
      expect((await prIn(own, dir, "web")).localMerge).not.toBeNull();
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
      writeSetting(own, HUMAN, "pr_tests", command("project-wide"));
      expect((await prIn(own, dir, "web")).localMerge).not.toBeNull();
      expect(runs()).toEqual(["project-wide"]);
    } finally {
      own.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

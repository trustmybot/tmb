// Truest mode's rules on the record, against a real git repository: the mode is fixed when a task
// starts, a task is cut from the base branch, its close waits for review, and what covers its
// commit for the push gate. The whole flow with origin and the push hook is in tests/workflow.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  featureStart,
  HandlerError,
  issueCreate,
  taskBrief,
  taskClose,
  taskPr,
  taskReview,
  taskStart,
  taskWaive,
  truestCoveredCommits,
} from "../../../../../src/engine/tools/handlers/index.ts";
import { OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";
import type { PullRequests } from "../../../../../src/engine/tools/handlers/review-pull-requests.ts";
import { TruestService } from "../../../../../src/engine/tools/handlers/truest.ts";
import { NewerRecordError, openProjectStore, PLUGIN_IMPORT, projectDbPath, SCHEMA_VERSION, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "host-a" };

let project: string;
let store: Store;
let issueId: string;
const context = () => ({ projectDir: project });

function commit(cwd: string, file: string, text: string): string {
  writeFileSync(path.join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", `write ${file}`);
  return git(cwd, "rev-parse", "HEAD");
}

async function refusal(call: () => unknown): Promise<HandlerError> {
  try {
    await call();
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a HandlerError, but the call succeeded");
}

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-truest-")));
  git(project, "init", "-q", "-b", "main");
  git(project, "config", "user.name", "t");
  git(project, "config", "user.email", "t@example.com");
  writeFileSync(path.join(project, ".gitignore"), ".tmb/\n");
  commit(project, "README.md", "hello\n");
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
  writeSetting(store, HUMAN, "checks", ["true"]);
  writeSetting(store, HUMAN, "branching_strategy", "github-flow");
  issueId = issueCreate(store, HUMAN, { title: "The goal" }).id;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const spec = (files = ["src"]) => ({ issue_id: issueId, kind: "code", intent: "Do it", files, criteria: ["SC1: it works"] });

/** A truest task closed into review at its commit. */
async function inReview(file = "a.txt") {
  const started = taskStart(store, PLANNER, spec([file]), context());
  const sha = commit(started.worktree, file, "work\n");
  await taskClose(store, WORKER, { id: started.id }, context());
  return { ...started, sha };
}

function review(id: string, sha: string, verdict: "pass" | "fail") {
  const run = store.appendRun(REVIEWER, { role: "reviewer" });
  try {
    return taskReview(store, REVIEWER, { id, commit: sha, verdict, ...(verdict === "fail" ? { blocking: ["a.txt:1 wrong"] } : {}) }, context());
  } finally {
    store.endRun(REVIEWER, run);
  }
}

describe("truest mode", () => {
  test("a task is cut from the base branch, and no feature branch exists", async () => {
    const main = git(project, "rev-parse", "main");
    expect((await refusal(() => featureStart(store, HUMAN, { name: "feat/x" }, context()))).message).toContain("the project follows github-flow, which has no feature branches");
    expect((await refusal(() => taskStart(store, PLANNER, { ...spec(), feature: "feat/x" }, context()))).message).toContain("the project follows github-flow, which has no feature branches");
    const started = taskStart(store, PLANNER, spec(), context());
    expect(store.getTask(started.id)).toMatchObject({ reviewMode: "truest", featureId: null, baseCommit: main });
  });

  test("close runs the checks and leaves the task in review with its worktree; nothing is folded", async () => {
    const task = await inReview();
    expect(store.getTask(task.id)).toMatchObject({ state: "in_review", commitSha: task.sha, worktree: task.worktree });
    expect(git(project, "rev-parse", "main")).not.toBe(task.sha);
    expect(taskBrief(store, PLANNER, { id: task.id }, context()).review).toMatchObject({ to: task.sha, covered: false, reviewLine: `review_task=${task.id}` });
  });

  test("task_brief gives a task in review its reviewRange from its base to its commit, and none while it has no commit", async () => {
    const main = git(project, "rev-parse", "main");
    const open = taskStart(store, PLANNER, spec(["b.txt"]), context());
    expect(taskBrief(store, PLANNER, { id: open.id }, context()).reviewRange).toBeUndefined();
    const task = await inReview();
    expect(taskBrief(store, PLANNER, { id: task.id }, context()).reviewRange).toMatchObject({ from: main, to: task.sha, round: "first" });
  });

  test("task_pr stopped by a newer record after its rebase leaves the worktree at the reviewed commit, so it can run again", async () => {
    const task = await inReview();
    review(task.id, task.sha, "pass");
    commit(project, "b.txt", "the base moves\n");
    // A newer tmb reshapes the record while the rebased commit's checks run.
    const reshape = path.join(project, ".tmb", "reshape.ts");
    writeFileSync(reshape, `import { Database } from "bun:sqlite"; new Database(${JSON.stringify(projectDbPath(project))}).run("PRAGMA user_version = ${SCHEMA_VERSION + 1}");`);
    writeSetting(store, HUMAN, "checks", [`"${process.execPath}" "${reshape}"`]);
    const pr = () => taskPr(store, PLANNER, { id: task.id, title: "Do it" }, context());
    await expect(pr()).rejects.toBeInstanceOf(NewerRecordError);
    expect(git(task.worktree, "rev-parse", "HEAD")).toBe(task.sha);
    // The second run, on a tmb that reads the record.
    const db = new Database(projectDbPath(project));
    db.run(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.close();
    writeSetting(store, HUMAN, "checks", ["true"]);
    expect((await pr()).commit).not.toBe(task.sha);
  });

  test("a task the worker rebased onto a moved base is reviewed from the commit's real parent on the base, not from where it was cut", async () => {
    const started = taskStart(store, PLANNER, spec(["a.txt"]), context());
    commit(started.worktree, "a.txt", "work\n");
    const moved = commit(project, "base.txt", "the base moved\n");
    git(started.worktree, "rebase", "-q", "main");
    const sha = git(started.worktree, "rev-parse", "HEAD");
    await taskClose(store, WORKER, { id: started.id }, context());
    const range = taskBrief(store, PLANNER, { id: started.id }, context()).reviewRange!;
    expect(range).toMatchObject({ from: moved, to: sha });
    expect(git(project, "rev-parse", `${sha}^`)).toBe(moved);
    expect(git(project, "diff", "--name-only", `${range.from}..${range.to}`)).toBe("a.txt");
  });

  test("a fail reopens the task, and a later pass covers only the commit it names", async () => {
    const task = await inReview();
    expect(review(task.id, task.sha, "fail")).toMatchObject({ state: "in_progress", covered: false });
    expect(truestCoveredCommits(store)).toEqual([]);
    const rework = commit(task.worktree, "a.txt", "better\n");
    await taskClose(store, WORKER, { id: task.id }, context());
    expect((await refusal(() => review(task.id, task.sha, "pass"))).message).toContain(`in review at ${rework}`);
    expect(review(task.id, rework, "pass")).toMatchObject({ state: "in_review", covered: true });
    expect(truestCoveredCommits(store)).toEqual([rework]);
  });

  test("only the reviewer reviews, and a worker may not waive; a waiver covers the commit", async () => {
    const task = await inReview();
    expect((await refusal(() => taskReview(store, HUMAN, { id: task.id, commit: task.sha, verdict: "pass" }, context()))).message).toContain(
      "tmb task waive",
    );
    expect((await refusal(() => taskReview(store, REVIEWER, { id: task.id, commit: task.sha, verdict: "pass" }, context()))).message).toContain(
      "no reviewer run is open",
    );
    expect((await refusal(() => OPERATIONS.task_waive.run(store, WORKER, { id: task.id, reason: "small" }, context()))).message).toContain("the worker may not waive a task's review (task.waive)");
    expect(taskWaive(store, HUMAN, { id: task.id, reason: "small" }, context())).toMatchObject({ task: task.id, commit: task.sha, reason: "small", by: HUMAN });
    expect(taskBrief(store, PLANNER, { id: task.id }, context()).review).toMatchObject({ covered: true, coveredBy: "waiver" });
    expect(truestCoveredCommits(store)).toEqual([task.sha]);
  });

  test("only the Human waives: the planner's task_waive is refused, the Human's runs, and the record names the Human", async () => {
    const task = await inReview();
    expect((await refusal(() => OPERATIONS.task_waive.run(store, PLANNER, { id: task.id, reason: "the Human said: small" }, context()))).message).toContain("only the Human waives a review");
    const HUMAN: Actor = { kind: "human" };
    const waived = await OPERATIONS.task_waive.run(store, HUMAN, { id: task.id, reason: "small" }, context());
    expect(waived).toMatchObject({ task: task.id, commit: task.sha, by: HUMAN });
    expect(taskBrief(store, PLANNER, { id: task.id }, context()).review).toMatchObject({ covered: true, coveredBy: "waiver" });
  });

  test("task_pr is the planner's, is refused without a review, and without origin records the task ready", async () => {
    const task = await inReview();
    expect((await refusal(() => OPERATIONS.task_pr.run(store, WORKER, { id: task.id, title: "x" }, context()))).message).toContain("the worker may not open a task's pull request (task.pr)");
    expect((await refusal(() => taskPr(store, PLANNER, { id: task.id, title: "x" }, context()))).message).toContain("no reviewer has reviewed it");
    review(task.id, task.sha, "pass");
    expect(await taskPr(store, PLANNER, { id: task.id, title: "x" }, context())).toMatchObject({ url: null, push: expect.stringContaining("no remote named origin") });
    expect(taskBrief(store, PLANNER, { id: task.id }, context()).state).toBe("approved");
  });

  test("task_pr leaves the task in review with its worktree and records its pull request; after a reopen and a new reviewed commit it updates the same one (trustmybot/tmb#458)", async () => {
    const origin = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-truest-origin-")));
    try {
      git(origin, "init", "-q", "--bare", "-b", "main");
      git(project, "remote", "add", "origin", origin);
      git(project, "push", "-q", "origin", "main");
      const URL = "https://github.com/o/r/pull/5";
      let open = 0;
      // GitHub opens one pull request per branch: a second create fails, and the open one is found.
      const pullRequests: PullRequests = {
        open: () => (open++ === 0 ? { ok: true, url: URL } : { ok: false, why: "a pull request already exists" }),
        existing: () => (open > 0 ? URL : null),
      };
      const service = new TruestService(store, PLANNER, context(), pullRequests);
      const task = await inReview();
      review(task.id, task.sha, "pass");
      const first = await service.pr({ id: task.id, title: "x" });
      expect(first).toMatchObject({ url: URL, commit: task.sha, cleanedUp: [], cleanupProblems: [] });
      expect(store.getTask(task.id)).toMatchObject({ state: "in_review", worktree: task.worktree, prUrl: URL });
      expect(existsSync(task.worktree)).toBe(true);
      expect(store.history(task.id).some((event) => (event.data as { cause?: string }).cause === "merged")).toBe(false);

      taskStart(store, PLANNER, { reopen: task.id, note: "a review comment asks for a fix" }, context());
      const fix = commit(task.worktree, "a.txt", "work, fixed\n");
      await taskClose(store, WORKER, { id: task.id }, context());
      review(task.id, fix, "pass");
      const second = await service.pr({ id: task.id, title: "x" });
      expect(second).toMatchObject({ url: URL, commit: fix });
      expect(git(project, "ls-remote", "origin", `refs/heads/${task.branch}`)).toStartWith(fix);
      expect(store.getTask(task.id)).toMatchObject({ state: "in_review", prUrl: URL });
      expect(store.mirror.openerOf(URL)).toEqual({ featureId: null, taskId: task.id });
    } finally {
      rmSync(origin, { recursive: true, force: true });
    }
  });

  test("task_pr's body names the GitHub Flow merge style after the caller's body, before tmb's review line", async () => {
    const origin = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-truest-origin-")));
    try {
      git(origin, "init", "-q", "--bare", "-b", "main");
      git(project, "remote", "add", "origin", origin);
      git(project, "push", "-q", "origin", "main");
      const bodies: string[] = [];
      const pullRequests: PullRequests = {
        open: (_dir, args) => {
          bodies.push(args[args.indexOf("--body") + 1]!);
          return { ok: true, url: "https://github.com/o/r/pull/6" };
        },
        existing: () => null,
      };
      const task = await inReview();
      review(task.id, task.sha, "pass");
      writeSetting(store, HUMAN, "required", { labels: true, type: true });
      const opened = await new TruestService(store, PLANNER, context(), pullRequests).pr({ id: task.id, title: "x", body: "What it does." });
      expect(opened.lacks).toEqual(["label"]);
      expect(store.getTask(task.id)!.prUrl).toBe("https://github.com/o/r/pull/6");
      const parts = bodies[0]!.split("\n\n");
      expect(parts.slice(0, 2)).toEqual(["What it does.", "Merge with: merge commit (GitHub Flow)."]);
      expect(parts[2]).toStartWith("Reviewed by the tmb reviewer: pass at");
    } finally {
      rmSync(origin, { recursive: true, force: true });
    }
  });

  test("task_pr refuses a bare record id in its title or body, naming it and how to name it instead; nothing is pushed and no pull request opens", async () => {
    const origin = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-truest-origin-")));
    try {
      git(origin, "init", "-q", "--bare", "-b", "main");
      git(project, "remote", "add", "origin", origin);
      git(project, "push", "-q", "origin", "main");
      const opened: string[][] = [];
      const pullRequests: PullRequests = {
        open: (_dir, args) => (opened.push([...args]), { ok: true, url: "https://github.com/o/r/pull/7" }),
        existing: () => null,
      };
      const task = await inReview();
      review(task.id, task.sha, "pass");
      const service = new TruestService(store, PLANNER, context(), pullRequests);
      for (const given of [{ title: `Task ${task.id}` }, { title: "x", body: `Done in ${task.id.toLowerCase()}.` }]) {
        const error = await refusal(() => service.pr({ id: task.id, ...given }));
        expect(error.code).toBe("refused");
        expect(error.message).toContain(task.id);
        expect(error.message).toContain("name it by its title, with its GitHub link once it is on GitHub, or its dashboard link marked local only");
      }
      expect(git(origin, "for-each-ref", "--format=%(refname)", "refs/heads")).toBe("refs/heads/main");
      expect(opened).toEqual([]);
      expect(store.getTask(task.id)).toMatchObject({ state: "in_review", prUrl: null, pushResult: null });
    } finally {
      rmSync(origin, { recursive: true, force: true });
    }
  });

  test("task_pr on a fork opens on the issue repository with the head on origin's owner, finds an open one there, and keeps the arguments as before otherwise (trustmybot/tmb#411)", async () => {
    const origin = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-truest-origin-")));
    try {
      git(origin, "init", "-q", "--bare", "-b", "main");
      // origin is the Human's copy on GitHub, rewritten to the local bare repository so nothing goes on the network.
      git(project, "remote", "add", "origin", "https://github.com/me/r.git");
      git(project, "config", `url.${origin}.insteadOf`, "https://github.com/me/r.git");
      git(project, "remote", "add", "upstream", "https://github.com/up/r.git");
      git(project, "push", "-q", "origin", "main");
      const calls: { args: readonly string[]; target: unknown }[] = [];
      const listed: { branch: string; target: unknown; base: string }[] = [];
      const pullRequests: PullRequests = {
        open: (_dir, args, target) => (calls.push({ args, target }), { ok: false, why: "a pull request already exists" }),
        existing: (_dir, branch, target, base) => (listed.push({ branch, target, base }), `https://github.com/${target.repo!.owner}/r/pull/7`),
      };
      const service = new TruestService(store, PLANNER, context(), pullRequests);

      const plain = await inReview();
      review(plain.id, plain.sha, "pass");
      await service.pr({ id: plain.id, title: "x" });
      const originTarget = { repo: { host: "github.com", owner: "me", name: "r" } };
      expect(calls[0]!.target).toEqual(originTarget);
      expect(calls[0]!.args.slice(0, 4)).toEqual(["--base", "main", "--head", plain.branch]);
      expect(listed[0]).toEqual({ branch: plain.branch, target: originTarget, base: "main" });

      writeSetting(store, HUMAN, "issue_remote", "upstream");
      const task = await inReview("c.txt");
      review(task.id, task.sha, "pass");
      expect(await service.pr({ id: task.id, title: "x" })).toMatchObject({ url: "https://github.com/up/r/pull/7" });
      const upstream = { repo: { host: "github.com", owner: "up", name: "r" }, headOwner: "me" };
      expect(calls[1]!.target).toEqual(upstream);
      expect(calls[1]!.args.slice(0, 4)).toEqual(["--base", "main", "--head", `me:${task.branch}`]);
      expect(listed[1]).toEqual({ branch: task.branch, target: upstream, base: "main" });
      expect(git(project, "ls-remote", "origin", `refs/heads/${task.branch}`)).toStartWith(task.sha);
      expect(store.getTask(task.id)).toMatchObject({ prUrl: "https://github.com/up/r/pull/7" });
      expect(store.mirror.pullRequestAt("https://github.com/up/r/pull/7")).toMatchObject({ task_id: task.id, head_remote: "github.com/me/r" });
    } finally {
      rmSync(origin, { recursive: true, force: true });
    }
  });

  test("the mode is fixed at the task's start: an agile task stays agile when the mode changes", async () => {
    writeSetting(store, HUMAN, "branching_strategy", "feature-branch");
    featureStart(store, HUMAN, { name: "feat/a" }, context());
    const agile = taskStart(store, PLANNER, spec(["b.txt"]), context());
    writeSetting(store, HUMAN, "branching_strategy", "github-flow");
    commit(agile.worktree, "b.txt", "b\n");
    await taskClose(store, WORKER, { id: agile.id }, context());
    expect(store.getTask(agile.id)?.state).toBe("done");
    expect((await refusal(() => taskWaive(store, HUMAN, { id: agile.id, reason: "x" }, context()))).message).toContain("was started on a feature branch");
  });

  test("while the project is frozen, task_pr refuses naming who froze it, when, why and unfreeze, changing nothing; reviews and waivers still work; after unfreeze it goes through (trustmybot/tmb#64)", async () => {
    const task = await inReview();
    const freezeId = store.recordFreeze(HUMAN, { reason: "the release is out" });
    const at = store.activeFreeze()!.createdAt;
    expect(review(task.id, task.sha, "pass")).toMatchObject({ state: "in_review", covered: true });
    expect(taskWaive(store, HUMAN, { id: task.id, reason: "small" }, context())).toMatchObject({ task: task.id });

    const error = await refusal(() => OPERATIONS.task_pr.run(store, PLANNER, { id: task.id, title: "x" }, context()));
    expect(error.code).toBe("refused");
    expect(error.message).toContain("task_pr is refused and nothing was done");
    expect(error.message).toContain(`the Human froze it at ${at} (${freezeId}), because: the release is out`);
    expect(error.message).toContain("`tmb unfreeze`");
    expect(store.getTask(task.id)!.state).toBe("in_review");

    store.liftFreeze(HUMAN, freezeId, new Date().toISOString());
    expect(await taskPr(store, PLANNER, { id: task.id, title: "x" }, context())).toMatchObject({ url: null });
    expect(store.getTask(task.id)!.state).toBe("approved");
  });
});

describe("a migrated truest task's checkout is left alone (trustmybot/tmb#551)", () => {
  const markMigrated = (id: string) => store.recordImport(HUMAN, { source: PLUGIN_IMPORT, detail: { ids: { tasks: { "7": id } } } });

  test("task_pr with no remote records it ready and keeps its worktree", async () => {
    const task = await inReview();
    review(task.id, task.sha, "pass");
    markMigrated(task.id);
    expect(await taskPr(store, PLANNER, { id: task.id, title: "x" }, context())).toMatchObject({ url: null });
    expect(taskBrief(store, PLANNER, { id: task.id }, context()).state).toBe("approved");
    expect(existsSync(task.worktree)).toBe(true);
  });

  test("task_pr when the base already holds the change closes it with no pull request and keeps its worktree", async () => {
    const task = await inReview();
    review(task.id, task.sha, "pass");
    markMigrated(task.id);
    // The same change, landed on the base branch as its own commit.
    writeFileSync(path.join(project, "a.txt"), "work\n");
    git(project, "add", "a.txt");
    git(project, "commit", "-q", "-m", "the same change, landed another way");
    const error = await refusal(() => taskPr(store, PLANNER, { id: task.id, title: "x" }, context()));
    expect(error.message).toContain(`already holds the change of task ${task.id}`);
    expect(error.message).not.toContain("Not cleaned up");
    expect(store.getTask(task.id)!.state).toBe("done");
    expect(existsSync(task.worktree)).toBe(true);
  });
});

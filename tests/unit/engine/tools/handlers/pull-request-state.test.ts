// A feature branch after its pull request (trustmybot/tmb#131): settled from the record, never by
// asking GitHub (trustmybot/tmb#458). With issue sync off a merge counts once origin's fetched base
// branch holds the feature's tip.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { featureList } from "../../../../../src/engine/tools/handlers/index.ts";
import { handleEvent, PLUGIN_IMPORT, PULL_REQUESTS_ENDED_HEADING } from "../../../../../src/engine/index.ts";
import { CLOSED_UNMERGED, MERGED, refreshLocalMerges, refreshPullRequestStates } from "../../../../../src/engine/tools/handlers/pull-request-state.ts";
import { featureStateAfterPullRequest, settleFeatureByPullRequest, settleTaskByPullRequest } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { writeSetting } from "../../../../../src/engine/workspace/index.ts";
import { git } from "../../../../lib/git.ts";
import { commitFiles, gitRepo, RECORD_IGNORE } from "../../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";
import { SYNC_OFF } from "../../../../lib/values.ts";
import { writeImport } from "../../../../lib/record-rows.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const MERGER: Actor = { kind: "tmb", source: "syncer", remote: "the-merger" };
let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-pr-state-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

function feature(name: string, state: string, prUrl: string | null): string {
  const id = store.createFeature(HUMAN, { name, baseBranch: "main", baseCommit: "0".repeat(40) });
  store.updateFeature(HUMAN, id, { state, prUrl });
  return id;
}

describe("the rule a pull request's end applies to its feature branch", () => {
  test("a merge moves an open, pr_open, ready or in_review feature to merged; a close moves it to closed", () => {
    for (const state of ["open", "pr_open", "approved", "in_review"]) {
      expect(featureStateAfterPullRequest(state, "merged")).toBe(MERGED);
      expect(featureStateAfterPullRequest(state, "closed")).toBe(CLOSED_UNMERGED);
      expect(featureStateAfterPullRequest(state, "open")).toBeNull();
    }
  });

  test("a merged, dropped or closed feature never moves", () => {
    for (const state of ["merged", "abandoned", "closed"]) {
      expect(featureStateAfterPullRequest(state, "merged")).toBeNull();
      expect(featureStateAfterPullRequest(state, "closed")).toBeNull();
    }
  });

  test("settling writes one updated event as the actor, and nothing when the feature stays", () => {
    const id = feature("feat/settle", "approved", "https://github.com/o/r/pull/1");
    const before = store.history(id).length;
    expect(settleFeatureByPullRequest(store, PLANNER, id, "https://github.com/o/r/pull/1", "merged")).toBe(MERGED);
    expect(store.history(id)).toHaveLength(before + 1);
    expect(store.history(id).at(-1)).toMatchObject({ actor: PLANNER, data: { state: MERGED } });
    expect(settleFeatureByPullRequest(store, PLANNER, id, "https://github.com/o/r/pull/1", "closed")).toBeNull();
    expect(store.history(id)).toHaveLength(before + 1);
    expect(settleFeatureByPullRequest(store, PLANNER, "no-such-feature", "https://github.com/o/r/pull/1", "merged")).toBeNull();
  });

  test("only the feature's current pull request moves it: another url, or a feature with no pull request, moves nothing", () => {
    const id = feature("feat/reworked", "pr_open", "https://github.com/o/r/pull/3");
    const before = store.history(id).length;
    expect(settleFeatureByPullRequest(store, PLANNER, id, "https://github.com/o/r/pull/2", "closed")).toBeNull();
    expect(settleFeatureByPullRequest(store, PLANNER, id, "https://github.com/o/r/pull/2", "merged")).toBeNull();
    expect(store.getFeature(id)!.state).toBe("pr_open");
    expect(store.history(id)).toHaveLength(before);
    expect(settleFeatureByPullRequest(store, PLANNER, id, "https://github.com/o/r/pull/3", "merged")).toBe(MERGED);
    const none = feature("feat/no-pr", "approved", null);
    expect(settleFeatureByPullRequest(store, PLANNER, none, "https://github.com/o/r/pull/3", "merged")).toBeNull();
    expect(store.getFeature(none)!.state).toBe("approved");
  });
});

describe("a feature's pull request found by its remote id (trustmybot/tmb#70)", () => {
  const SYNCER: Actor = { kind: "tmb", source: "syncer" };
  const OLD_URL = "https://github.com/o/r/pull/4";
  const NEW_URL = "https://github.com/o/renamed/pull/4";

  /** A feature in pr_open whose pull request row the syncer has mirrored with remote id `remoteId`. */
  function mirroredFeature(name: string, remoteId: string): string {
    const id = feature(name, "pr_open", OLD_URL);
    store.mirror.updateMirrored(SYNCER, "pull_request", store.mirror.pullRequestAt(OLD_URL)!.id, { remote: "github.com/o/r", remote_id: remoteId });
    return id;
  }

  test("a pull request whose url changed but whose remote id matches settles its feature merged or closed", () => {
    const merged = mirroredFeature("feat/renamed-merge", "PR_kw4");
    expect(settleFeatureByPullRequest(store, SYNCER, merged, NEW_URL, "merged", "PR_kw4")).toBe(MERGED);
    expect(store.getFeature(merged)!.state).toBe(MERGED);
    const closed = mirroredFeature("feat/renamed-close", "PR_kw5");
    expect(settleFeatureByPullRequest(store, SYNCER, closed, NEW_URL, "closed", "PR_kw5")).toBe(CLOSED_UNMERGED);
  });

  test("another remote id does not settle it, even at the feature's url", () => {
    const id = mirroredFeature("feat/other-id", "PR_kw6");
    expect(settleFeatureByPullRequest(store, SYNCER, id, OLD_URL, "merged", "PR_other")).toBeNull();
    expect(store.getFeature(id)!.state).toBe("pr_open");
  });

  test("a row with no remote id yet falls back to the url", () => {
    const id = feature("feat/unmirrored", "pr_open", OLD_URL);
    expect(settleFeatureByPullRequest(store, SYNCER, id, NEW_URL, "merged", "PR_kw7")).toBeNull();
    expect(settleFeatureByPullRequest(store, SYNCER, id, OLD_URL, "merged", "PR_kw7")).toBe(MERGED);
  });

  test("a pull request of an earlier round still does not move a reopened feature, matched by remote id or not", () => {
    const id = mirroredFeature("feat/reopened", "PR_kw8");
    store.updateFeature(PLANNER, id, { state: "open" }, { reopened: true });
    expect(settleFeatureByPullRequest(store, SYNCER, id, NEW_URL, "merged", "PR_kw8")).toBeNull();
    expect(settleFeatureByPullRequest(store, SYNCER, id, OLD_URL, "closed", "PR_kw8")).toBeNull();
    expect(store.getFeature(id)!.state).toBe("open");
  });
});

describe("no reader asks GitHub for a pull request's state (trustmybot/tmb#458)", () => {
  let savedPath: string | undefined;
  let calls: string;

  /** A gh on PATH that notes each call in a file and answers MERGED, so a read of GitHub would show. */
  function watchedGh(): void {
    const bin = path.join(project, "bin");
    mkdirSync(bin);
    calls = path.join(project, "gh-calls");
    writeFileSync(path.join(bin, "gh"), `#!/bin/sh\necho "$@" >> ${JSON.stringify(calls)}\necho MERGED\n`);
    chmodSync(path.join(bin, "gh"), 0o755);
    savedPath = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
  }

  afterEach(() => {
    if (savedPath !== undefined) process.env.PATH = savedPath;
    savedPath = undefined;
  });

  test("refreshPullRequestStates, feature_list and the session start leave a pr_open feature as the record has it, and never run gh", () => {
    watchedGh();
    const id = feature("feat/a", "pr_open", "https://github.com/o/r/pull/1");
    expect(refreshPullRequestStates(store, HUMAN, project)).toEqual([]);
    expect(featureList(store, HUMAN, {}, { projectDir: project }).find((f) => f.name === "feat/a")!.state).toBe("pr_open");
    handleEvent({ type: "session-start", projectDir: project, unattended: false, host: "host-a" });
    expect(store.getFeature(id)!.state).toBe("pr_open");
    expect(existsSync(calls)).toBe(false);
  });

  test("the session start names a pull request end the syncer recorded", () => {
    const id = feature("feat/b", "pr_open", "https://github.com/o/r/pull/2");
    settleFeatureByPullRequest(store, MERGER, id, "https://github.com/o/r/pull/2", "closed");
    const context = handleEvent({ type: "session-start", projectDir: project, unattended: false, host: "host-a" }).context;
    expect(context).toContain(PULL_REQUESTS_ENDED_HEADING);
    expect(context).toContain("feat/b");
    // A closed pull request says what the planner can do next (trustmybot/tmb#152).
    expect(context).toContain("Start a task on it to rework it, or open a new pull request once a pass or a waiver covers its tip");
    expect(store.getFeature(id)!.state).toBe(CLOSED_UNMERGED);
  });
});

describe("refreshPullRequestStates with issue sync off (trustmybot/tmb#458)", () => {
  let origin: string;

  /** A project on main pushed to a bare origin, and a pr_open feature branch at its own commit. */
  function featureWithPullRequest(): { id: string; base: string; tip: string } {
    origin = mkdtempSync(path.join(tmpdir(), "tmb-pr-origin-"));
    git(origin, "init", "-q", "--bare", "-b", "main");
    const base = gitRepo(project, { ".gitignore": RECORD_IGNORE, "a.txt": "a\n" });
    git(project, "remote", "add", "origin", origin);
    git(project, "push", "-q", "origin", "main");
    git(project, "checkout", "-q", "-b", "feat/x");
    const tip = commitFiles(project, { "b.txt": "b\n" }, "the feature's change");
    git(project, "checkout", "-q", "main");
    writeSetting(store, HUMAN, "sync", SYNC_OFF);
    const id = store.createFeature(HUMAN, { name: "feat/x", baseBranch: "main", baseCommit: base });
    store.updateFeature(HUMAN, id, { state: "pr_open", prUrl: "https://github.com/o/r/pull/5" });
    return { id, base, tip };
  }

  /** The Human merges the pull request on GitHub: origin's main moves to `tip`, and the local copy of it is left behind at `base`. */
  function mergeOnOrigin(tip: string, base: string): void {
    git(project, "push", "-q", "origin", `${tip}:refs/heads/main`);
    git(project, "update-ref", "refs/remotes/origin/main", base);
  }

  afterEach(() => {
    rmSync(origin, { recursive: true, force: true });
  });

  test("a pr_open feature stays pr_open until origin's base branch holds its tip, then is merged once fetched", () => {
    const { id, base, tip } = featureWithPullRequest();
    expect(refreshPullRequestStates(store, PLANNER, project)).toEqual([]);
    expect(store.getFeature(id)!.state).toBe("pr_open");
    mergeOnOrigin(tip, base);
    const moved = refreshPullRequestStates(store, PLANNER, project);
    expect(moved).toHaveLength(1);
    expect(moved[0]).toContain("feat/x");
    expect(moved[0]).toContain("https://github.com/o/r/pull/5");
    expect(store.getFeature(id)!.state).toBe(MERGED);
    expect(store.history(id).at(-1)).toMatchObject({ actor: PLANNER, data: { state: MERGED } });
  });

  test("feature_list fetches first, so it records a merge no fetch brought yet; a refresh told not to fetch does not", () => {
    const { id, base, tip } = featureWithPullRequest();
    mergeOnOrigin(tip, base);
    expect(refreshPullRequestStates(store, PLANNER, project, { fetch: false })).toEqual([]);
    expect(store.getFeature(id)!.state).toBe("pr_open");
    featureList(store, PLANNER, {}, { projectDir: project });
    expect(store.getFeature(id)!.state).toBe(MERGED);
  });

  test("with pull requests off and issues on, tmb still settles its own merge", () => {
    const { id, base, tip } = featureWithPullRequest();
    writeSetting(store, HUMAN, "sync", { pull_requests: { enabled: false } });
    mergeOnOrigin(tip, base);
    expect(refreshPullRequestStates(store, PLANNER, project)).toHaveLength(1);
    expect(store.getFeature(id)!.state).toBe(MERGED);
  });

  test("a fetch that fails changes nothing and never throws", () => {
    const { id, base, tip } = featureWithPullRequest();
    mergeOnOrigin(tip, base);
    git(project, "remote", "set-url", "origin", path.join(origin, "no-such-repo"));
    expect(refreshPullRequestStates(store, PLANNER, project)).toEqual([]);
    expect(store.getFeature(id)!.state).toBe("pr_open");
  });

  test("with issue sync on, the record is the truth: a merge on origin moves nothing at read time", () => {
    const { id, base, tip } = featureWithPullRequest();
    writeSetting(store, HUMAN, "sync", { issues: { state: "open" } });
    mergeOnOrigin(tip, base);
    expect(refreshPullRequestStates(store, PLANNER, project)).toEqual([]);
    expect(store.getFeature(id)!.state).toBe("pr_open");
  });
});

const TASK_PR = "https://github.com/o/r/pull/7";
/** A body whose required outcomes are settled, so merged work closes its issue. */
const SETTLED = "## Required outcomes\n- [x] it works";

/** A truest task in review whose pull request is `prUrl`, with the worktree given. */
function truestTask(prUrl: string | null, worktree: string | null = null, fields: { commitSha?: string; baseCommit?: string; branch?: string } = {}): string {
  const issueId = store.createIssue(PLANNER, { title: "truest", body: SETTLED });
  const id = store.appendTask(PLANNER, { issueId, title: "own pull request", state: "in_review", worktree, ...fields });
  store.updateTask(PLANNER, id, { reviewMode: "truest" });
  if (prUrl !== null) store.updateTask(PLANNER, id, { prUrl });
  return id;
}

describe("the rule a pull request's end applies to its truest task (trustmybot/tmb#458)", () => {
  test("a merge makes the task in review done, with cause merged resting on the pull request's row, as the actor", () => {
    const id = truestTask(TASK_PR, null, { commitSha: "c".repeat(40) });
    store.appendReview(PLANNER, { taskId: id, commitSha: "c".repeat(40), verdict: "pass" });
    expect(settleTaskByPullRequest(store, MERGER, id, TASK_PR, "merged")).toBe(true);
    expect(store.getTask(id)!.state).toBe("done");
    expect(store.history(id).at(-1)).toMatchObject({ actor: MERGER, data: { state: "done", cause: "merged", cause_ref: store.mirror.pullRequestAt(TASK_PR)!.id } });
  });

  test("a merge no pass or waiver covered closes the task with cause merged_unreviewed, the bypass (trustmybot/tmb#438)", () => {
    const failed = truestTask(TASK_PR, null, { commitSha: "d".repeat(40) });
    store.appendReview(PLANNER, { taskId: failed, commitSha: "d".repeat(40), verdict: "fail" });
    expect(settleTaskByPullRequest(store, MERGER, failed, TASK_PR, "merged")).toBe(true);
    expect(store.history(failed).at(-1)).toMatchObject({ data: { state: "done", cause: "merged_unreviewed", cause_ref: store.mirror.pullRequestAt(TASK_PR)!.id } });
    const waived = truestTask(TASK_PR, null, { commitSha: "e".repeat(40) });
    store.recordWaiver(HUMAN, { taskId: waived, commitSha: "e".repeat(40), reason: "the Human waived it" });
    expect(settleTaskByPullRequest(store, MERGER, waived, TASK_PR, "merged")).toBe(true);
    expect(store.history(waived).at(-1)).toMatchObject({ data: { state: "done", cause: "merged" } });
  });

  test("a close without a merge, or an open pull request, leaves the task in review", () => {
    const id = truestTask(TASK_PR);
    const events = store.history(id).length;
    expect(settleTaskByPullRequest(store, MERGER, id, TASK_PR, "closed")).toBe(false);
    expect(settleTaskByPullRequest(store, MERGER, id, TASK_PR, "open")).toBe(false);
    expect(store.getTask(id)!.state).toBe("in_review");
    expect(store.history(id)).toHaveLength(events);
  });

  test("a task not in review, one whose current pull request is another, or one the record does not hold is left alone", () => {
    const other = truestTask("https://github.com/o/r/pull/8");
    expect(settleTaskByPullRequest(store, MERGER, other, TASK_PR, "merged")).toBe(false);
    expect(store.getTask(other)!.state).toBe("in_review");
    const open = truestTask(TASK_PR);
    store.updateTask(PLANNER, open, { state: "in_progress", move: { cause: "reopened", causeRef: null, note: "a comment asks for a fix" } });
    expect(settleTaskByPullRequest(store, MERGER, open, TASK_PR, "merged")).toBe(false);
    expect(store.getTask(open)!.state).toBe("in_progress");
    expect(settleTaskByPullRequest(store, MERGER, "no-such-task", TASK_PR, "merged")).toBe(false);
  });

  test("being done on the merge removes the task's worktree and keeps its branch", () => {
    gitRepo(project, { ".gitignore": RECORD_IGNORE, "a.txt": "a\n" });
    const worktree = path.join(project, "..", `${path.basename(project)}-wt`);
    git(project, "worktree", "add", "-q", "-b", "tmb/t1", worktree);
    try {
      const id = truestTask(TASK_PR, worktree);
      expect(settleTaskByPullRequest(store, MERGER, id, TASK_PR, "merged")).toBe(true);
      expect(existsSync(worktree)).toBe(false);
      expect(git(project, "branch", "--list", "tmb/t1")).toContain("tmb/t1");
    } finally {
      rmSync(worktree, { recursive: true, force: true });
    }
  });

  test("a migrated task's worktree stays when its pull request merges (trustmybot/tmb#551)", () => {
    gitRepo(project, { ".gitignore": RECORD_IGNORE, "a.txt": "a\n" });
    const worktree = path.join(project, "..", `${path.basename(project)}-wt`);
    git(project, "worktree", "add", "-q", "-b", "tmb/t1", worktree);
    try {
      const id = truestTask(TASK_PR, worktree);
      writeImport(store, HUMAN, { source: PLUGIN_IMPORT, detail: { ids: { tasks: { "7": id } } } });
      expect(settleTaskByPullRequest(store, MERGER, id, TASK_PR, "merged")).toBe(true);
      expect(store.getTask(id)!.state).toBe("done");
      expect(existsSync(worktree)).toBe(true);
      expect(store.listComments(store.getTask(id)!.issueId).filter((each) => each.kind === "note")).toEqual([]);
    } finally {
      rmSync(worktree, { recursive: true, force: true });
    }
  });

  test("a worktree that cannot be removed is kept as a note on the task's issue, and the task is still done", () => {
    gitRepo(project, { ".gitignore": RECORD_IGNORE, "a.txt": "a\n" });
    const worktree = path.join(project, "..", `${path.basename(project)}-wt`);
    git(project, "worktree", "add", "-q", "-b", "tmb/t1", worktree);
    writeFileSync(path.join(worktree, "a.txt"), "not committed\n");
    try {
      const id = truestTask(TASK_PR, worktree);
      expect(settleTaskByPullRequest(store, MERGER, id, TASK_PR, "merged")).toBe(true);
      expect(store.getTask(id)!.state).toBe("done");
      expect(existsSync(worktree)).toBe(true);
      const notes = store.listComments(store.getTask(id)!.issueId).filter((each) => each.kind === "note");
      expect(notes.at(-1)!.body).toContain(`Task ${id} is done: its pull request merged, but it was not cleaned up`);
    } finally {
      rmSync(worktree, { recursive: true, force: true });
    }
  });
});

describe("refreshLocalMerges with issue sync off (trustmybot/tmb#458)", () => {
  let origin: string;
  let worktree: string;

  /** A project on main with an origin, and a truest task in review at its own commit with a pull request. */
  function taskWithPullRequest(): { id: string; commit: string } {
    origin = mkdtempSync(path.join(tmpdir(), "tmb-pr-origin-"));
    git(origin, "init", "-q", "--bare", "-b", "main");
    const base = gitRepo(project, { ".gitignore": RECORD_IGNORE, "a.txt": "a\n" });
    git(project, "remote", "add", "origin", origin);
    git(project, "push", "-q", "origin", "main");
    worktree = mkdtempSync(path.join(tmpdir(), "tmb-pr-wt-"));
    rmSync(worktree, { recursive: true });
    git(project, "worktree", "add", "-q", "-b", "tmb/t1", worktree);
    const commit = commitFiles(worktree, { "b.txt": "b\n" }, "the task's change");
    writeSetting(store, HUMAN, "base_branch", "main");
    const id = truestTask(TASK_PR, worktree, { commitSha: commit, baseCommit: base, branch: "tmb/t1" });
    return { id, commit };
  }

  afterEach(() => {
    rmSync(origin, { recursive: true, force: true });
    rmSync(worktree, { recursive: true, force: true });
  });

  test("the task is done once the fetched base branch holds its commit, cause merged resting on the commit", () => {
    const { id, commit } = taskWithPullRequest();
    writeSetting(store, HUMAN, "sync", SYNC_OFF);
    expect(refreshLocalMerges(store, HUMAN, project)).toEqual([]);
    expect(store.getTask(id)!.state).toBe("in_review");
    // The Human merges the pull request on GitHub; the local main is not pulled.
    git(project, "push", "-q", "origin", `${commit}:refs/heads/main`);
    const moved = refreshLocalMerges(store, HUMAN, project);
    expect(moved.join("\n")).toContain(`task ${id}`);
    expect(store.getTask(id)!.state).toBe("done");
    // No pass or waiver covers the commit, so the merge is a bypass.
    expect(store.history(id).at(-1)).toMatchObject({ actor: HUMAN, data: { state: "done", cause: "merged_unreviewed", cause_ref: commit } });
    expect(existsSync(worktree)).toBe(false);
  });

  test("with issue sync on, the syncer settles the task, so the local check leaves it in review", () => {
    const { id, commit } = taskWithPullRequest();
    git(project, "push", "-q", "origin", `${commit}:refs/heads/main`);
    refreshLocalMerges(store, HUMAN, project);
    expect(store.getTask(id)!.state).toBe("in_review");
  });
});

describe("a feature branch's merge closes the tasks on it whose commit it holds (trustmybot/tmb#438)", () => {
  const FEATURE_PR = "https://github.com/o/r/pull/11";
  let worktrees: string[] = [];

  afterEach(() => {
    for (const worktree of worktrees) rmSync(worktree, { recursive: true, force: true });
    worktrees = [];
  });

  /** A worktree on a new task branch cut from feat/y, with one commit of its own. */
  function taskCommit(name: string): { worktree: string; commit: string } {
    const worktree = path.join(project, "..", `${path.basename(project)}-${name}`);
    worktrees.push(worktree);
    git(project, "worktree", "add", "-q", "-b", `tmb/${name}`, worktree, "feat/y");
    return { worktree, commit: commitFiles(worktree, { [`${name}.txt`]: `${name}\n` }, `task ${name}`) };
  }

  /**
   * feat/y holds task a's commit, then task c's; task b's commit is on its own branch only. Each
   * task is on the feature, in the state given, with no review unless the test records one.
   */
  function featureWithTasks(): { featureId: string; base: string; a: string; b: string; c: string; commits: Record<string, string> } {
    const base = gitRepo(project, { ".gitignore": RECORD_IGNORE, "base.txt": "base\n" });
    git(project, "branch", "feat/y");
    const featureId = store.createFeature(HUMAN, { name: "feat/y", baseBranch: "main", baseCommit: base });
    const issueId = store.createIssue(PLANNER, { title: "agile" });
    const add = (name: string, state: string) => {
      const { worktree, commit } = taskCommit(name);
      const id = store.appendTask(PLANNER, { issueId, title: name, state, worktree, commitSha: commit, baseCommit: base, featureId, branch: `tmb/${name}` });
      return { id, commit };
    };
    const a = add("a", "in_review");
    git(project, "branch", "-f", "feat/y", a.commit);
    const b = add("b", "in_progress");
    const c = add("c", "in_review");
    git(project, "branch", "-f", "feat/y", c.commit);
    return { featureId, base, a: a.id, b: b.id, c: c.id, commits: { a: a.commit, b: b.commit, c: c.commit } };
  }

  test("by the syncer: a task whose commit the merged head holds closes, merged_unreviewed with no pass and merged with one; the rest stay", () => {
    const { featureId, a, b, c, commits } = featureWithTasks();
    // The pull request merged at a: c came to feat/y after, so the merge does not hold it, and the feature stays open (trustmybot/tmb#548).
    store.updateFeature(HUMAN, featureId, { state: "pr_open", prUrl: FEATURE_PR, prHeadCommit: commits.a! });
    expect(settleFeatureByPullRequest(store, MERGER, featureId, FEATURE_PR, "merged")).toBe("open");
    expect(store.history(featureId).at(-1)).toMatchObject({ data: { state: "open", merged_head: commits.a, tip: commits.c, undelivered: [commits.c] } });
    const row = store.mirror.pullRequestAt(FEATURE_PR)!;
    expect(store.getTask(a)!.state).toBe("done");
    expect(store.history(a).at(-1)).toMatchObject({ actor: MERGER, data: { state: "done", cause: "merged_unreviewed", cause_ref: row.id } });
    expect(store.getTask(b)!.state).toBe("in_progress");
    expect(store.getTask(c)!.state).toBe("in_review");
    expect(existsSync(worktrees[0]!)).toBe(false);
  });

  test("by the syncer with a merged head git does not have, the local feature branch stands in, and a pass on its tip covers the tasks it holds", () => {
    const { featureId, a, b, c, commits } = featureWithTasks();
    store.updateFeature(HUMAN, featureId, { state: "pr_open", prUrl: FEATURE_PR, prHeadCommit: "f".repeat(40) });
    store.appendReview(PLANNER, { featureId, commitSha: commits.c!, verdict: "pass" });
    expect(settleFeatureByPullRequest(store, MERGER, featureId, FEATURE_PR, "merged")).toBe(MERGED);
    expect(store.history(a).at(-1)).toMatchObject({ data: { state: "done", cause: "merged" } });
    expect(store.history(c).at(-1)).toMatchObject({ data: { state: "done", cause: "merged" } });
    expect(store.getTask(b)!.state).toBe("in_progress");
  });

  test("a waiver on the commit covers it, and a closed pull request closes no task", () => {
    const { featureId, a, c, commits } = featureWithTasks();
    store.updateFeature(HUMAN, featureId, { state: "pr_open", prUrl: FEATURE_PR, prHeadCommit: commits.c! });
    expect(settleFeatureByPullRequest(store, MERGER, featureId, FEATURE_PR, "closed")).toBe(CLOSED_UNMERGED);
    expect(store.getTask(a)!.state).toBe("in_review");
    store.updateFeature(HUMAN, featureId, { state: "pr_open" });
    store.recordWaiver(HUMAN, { featureId, commitSha: commits.a!, reason: "the Human waived it" });
    expect(settleFeatureByPullRequest(store, MERGER, featureId, FEATURE_PR, "merged")).toBe(MERGED);
    expect(store.history(a).at(-1)).toMatchObject({ data: { state: "done", cause: "merged" } });
    expect(store.history(c).at(-1)).toMatchObject({ data: { state: "done", cause: "merged_unreviewed" } });
  });

  test("with issue sync off: once the fetched base holds the feature's tip, a task whose commit it holds closes and one whose commit it does not stays", () => {
    const origin = mkdtempSync(path.join(tmpdir(), "tmb-pr-origin-"));
    try {
      git(origin, "init", "-q", "--bare", "-b", "main");
      const { featureId, a, b, c, commits } = featureWithTasks();
      git(project, "remote", "add", "origin", origin);
      git(project, "push", "-q", "origin", "main");
      writeSetting(store, HUMAN, "sync", SYNC_OFF);
      store.updateFeature(HUMAN, featureId, { state: "pr_open", prUrl: FEATURE_PR });
      git(project, "push", "-q", "origin", `${commits.c!}:refs/heads/main`);
      refreshPullRequestStates(store, PLANNER, project);
      expect(store.getFeature(featureId)!.state).toBe(MERGED);
      const row = store.mirror.pullRequestAt(FEATURE_PR)!;
      expect(store.history(a).at(-1)).toMatchObject({ actor: PLANNER, data: { state: "done", cause: "merged_unreviewed", cause_ref: row.id } });
      expect(store.getTask(c)!.state).toBe("done");
      expect(store.getTask(b)!.state).toBe("in_progress");
    } finally {
      rmSync(origin, { recursive: true, force: true });
    }
  });
});

describe("a squash merge on origin with issue sync off (trustmybot/tmb#438)", () => {
  let origin: string;

  afterEach(() => {
    rmSync(origin, { recursive: true, force: true });
  });

  test("the fetched base branch holding the squash of a pr_open feature's work moves it to merged", () => {
    origin = mkdtempSync(path.join(tmpdir(), "tmb-pr-squash-"));
    git(origin, "init", "-q", "--bare", "-b", "main");
    const base = gitRepo(project, { ".gitignore": RECORD_IGNORE, "a.txt": "a\n" });
    git(project, "remote", "add", "origin", origin);
    git(project, "push", "-q", "origin", "main");
    git(project, "checkout", "-q", "-b", "feat/squash");
    commitFiles(project, { "b.txt": "b\n" }, "first change");
    const tip = commitFiles(project, { "c.txt": "c\n" }, "second change");
    git(project, "checkout", "-q", "main");
    writeSetting(store, HUMAN, "sync", SYNC_OFF);
    const id = store.createFeature(HUMAN, { name: "feat/squash", baseBranch: "main", baseCommit: base });
    store.updateFeature(HUMAN, id, { state: "pr_open", prUrl: "https://github.com/o/r/pull/9" });

    // The Human squashes the pull request on GitHub: origin's main gets one new commit, not the branch's tip.
    git(project, "merge", "-q", "--squash", "feat/squash");
    git(project, "commit", "-q", "-m", "the squash (#9)");
    const squash = git(project, "rev-parse", "HEAD");
    git(project, "push", "-q", "origin", "main");
    git(project, "reset", "-q", "--hard", base);
    git(project, "update-ref", "refs/remotes/origin/main", base);
    // A squash: one commit on base, so origin's main does not hold the branch's tip as an ancestor.
    expect(git(project, "rev-parse", `${squash}^`)).toBe(base);
    expect(git(project, "merge-base", tip, squash)).toBe(base);

    const moved = refreshPullRequestStates(store, PLANNER, project);
    expect(moved).toHaveLength(1);
    expect(moved[0]).toContain("feat/squash");
    expect(store.getFeature(id)!.state).toBe(MERGED);
  });
});

describe("reviewed work merged without tmb's pull request tools", () => {
  let origin: string;

  afterEach(() => {
    rmSync(origin, { recursive: true, force: true });
  });

  /** A project pushed to a bare origin, and `branch` cut from main with one commit. */
  function pushedBranch(branch: string): { base: string; tip: string } {
    origin = mkdtempSync(path.join(tmpdir(), "tmb-pr-elsewhere-"));
    git(origin, "init", "-q", "--bare", "-b", "main");
    const base = gitRepo(project, { ".gitignore": RECORD_IGNORE, "a.txt": "a\n" });
    git(project, "remote", "add", "origin", origin);
    git(project, "push", "-q", "origin", "main");
    git(project, "checkout", "-q", "-b", branch);
    const tip = commitFiles(project, { "b.txt": "b\n" }, "the change");
    git(project, "checkout", "-q", "main");
    writeSetting(store, HUMAN, "base_branch", "main");
    return { base, tip };
  }

  /** The pull request is merged on the remote: a merge commit or a squash on origin's main, the local main left behind. */
  function mergeElsewhere(branch: string, base: string, how: "merge" | "squash"): void {
    git(project, "merge", "-q", how === "merge" ? "--no-ff" : "--squash", ...(how === "merge" ? ["-m", "merge"] : []), branch);
    if (how === "squash") git(project, "commit", "-q", "-m", "squash (#1)");
    git(project, "push", "-q", "origin", "main");
    git(project, "reset", "-q", "--hard", base);
    git(project, "update-ref", "refs/remotes/origin/main", base);
  }

  /** An open feature branch holding one done task's commit. */
  function openFeature(): { id: string; base: string; tip: string; issueId: string } {
    const { base, tip } = pushedBranch("feat/x");
    const id = store.createFeature(HUMAN, { name: "feat/x", baseBranch: "main", baseCommit: base });
    const issueId = store.createIssue(PLANNER, { title: "agile" });
    store.appendTask(PLANNER, { issueId, title: "t", state: "done", commitSha: tip, baseCommit: base, featureId: id, branch: "tmb/t" });
    return { id, base, tip, issueId };
  }

  for (const sync of ["off", "open"]) {
    for (const how of ["merge", "squash"] as const) {
      test(`an open feature whose reviewed tip is merged by ${how}, issue sync ${sync}, is merged`, () => {
        writeSetting(store, HUMAN, "sync", sync === "off" ? SYNC_OFF : { issues: { state: "open" } });
        const { id, base, tip } = openFeature();
        store.appendReview(PLANNER, { featureId: id, commitSha: tip, verdict: "pass" });
        expect(refreshPullRequestStates(store, PLANNER, project)).toEqual([]);
        mergeElsewhere("feat/x", base, how);
        const moved = refreshPullRequestStates(store, PLANNER, project);
        expect(moved).toHaveLength(1);
        expect(moved[0]).toContain("feat/x");
        expect(store.getFeature(id)!.state).toBe(MERGED);
      });
    }
  }

  test("an unreviewed tip, or a task still open on the branch, leaves the feature open", () => {
    const { id, base, tip, issueId } = openFeature();
    mergeElsewhere("feat/x", base, "merge");
    expect(refreshPullRequestStates(store, PLANNER, project)).toEqual([]);
    store.appendReview(PLANNER, { featureId: id, commitSha: tip, verdict: "pass" });
    store.appendTask(PLANNER, { issueId, title: "next", state: "in_progress", baseCommit: base, featureId: id, branch: "tmb/next" });
    expect(refreshPullRequestStates(store, PLANNER, project)).toEqual([]);
    expect(store.getFeature(id)!.state).toBe("open");
  });

  test("a new round with no task of its own stays open, though an old round's task is done", () => {
    const { id, base, tip } = openFeature();
    mergeElsewhere("feat/x", base, "merge");
    git(project, "fetch", "-q", "origin");
    const newBase = git(project, "rev-parse", "origin/main");
    git(project, "branch", "-f", "feat/x", newBase);
    store.updateFeature(HUMAN, id, { baseCommit: newBase });
    store.appendReview(PLANNER, { featureId: id, commitSha: newBase, verdict: "pass" });
    expect(tip).not.toBe(newBase);
    expect(refreshPullRequestStates(store, PLANNER, project)).toEqual([]);
    expect(store.getFeature(id)!.state).toBe("open");
  });

  /**
   * The same pair of rules on one record: tmb's syncer credits its own pull request only for the right
   * destination, and the read-time move that needs no pull request must not credit what it refused.
   * Origin reads as a GitHub repository, so the destination check applies, while git reaches the bare folder.
   */
  function asGithubOrigin(): void {
    const address = "https://github.com/trustmybot/tmb.git";
    git(project, "config", `url.${origin}.insteadOf`, address);
    git(project, "remote", "set-url", "origin", address);
  }

  /** Merges `branch` into origin's `destination`, leaving the local branches and origin's main as they were. */
  function mergeInto(destination: string, branch: string): void {
    git(project, "checkout", "-q", "-b", destination, "main");
    git(project, "merge", "-q", "--no-ff", "-m", "merge", branch);
    git(project, "push", "-q", "origin", destination);
    git(project, "checkout", "-q", "main");
    git(project, "branch", "-q", "-D", destination);
  }

  const URL = "https://github.com/trustmybot/tmb/pull/1";

  for (const state of ["pr_open", "open"]) {
    test(`a reviewed ${state} feature merged into the wrong destination is not settled by a read of the record`, () => {
      writeSetting(store, PLANNER, "sync", { issues: { state: "open" } });
      const { id, tip } = openFeature();
      asGithubOrigin();
      store.appendReview(PLANNER, { featureId: id, commitSha: tip, verdict: "pass" });
      if (state === "pr_open") store.updateFeature(PLANNER, id, { state, prUrl: URL });
      mergeInto("release", "feat/x");
      expect(refreshPullRequestStates(store, PLANNER, project)).toEqual([]);
      expect(store.getFeature(id)!.state).toBe(state);
    });
  }

  test("a reviewed feature merged into its base without tmb's tools is merged, where the destination check applies", () => {
    writeSetting(store, HUMAN, "sync", { issues: { state: "open" } });
    const { id, base, tip } = openFeature();
    asGithubOrigin();
    store.appendReview(PLANNER, { featureId: id, commitSha: tip, verdict: "pass" });
    mergeElsewhere("feat/x", base, "squash");
    expect(refreshPullRequestStates(store, PLANNER, project)).toHaveLength(1);
    expect(store.getFeature(id)!.state).toBe(MERGED);
  });

  test("a reviewed truest task whose pull request merged into the wrong destination stays in review", () => {
    const { tip, base } = pushedBranch("tmb/t2");
    writeSetting(store, HUMAN, "sync", { issues: { state: "open" } });
    asGithubOrigin();
    const id = truestTask(URL, "in_review", { commitSha: tip, baseCommit: base, branch: "tmb/t2" });
    store.appendReview(PLANNER, { taskId: id, commitSha: tip, verdict: "pass" });
    mergeInto("release", "tmb/t2");
    expect(refreshPullRequestStates(store, PLANNER, project)).toEqual([]);
    expect(store.getTask(id)!.state).toBe("in_review");
  });

  for (const how of ["merge", "squash"] as const) {
    test(`a truest task in review with no pull request is done once its waived commit is merged by ${how}`, () => {
      const { base, tip } = pushedBranch("tmb/t1");
      writeSetting(store, HUMAN, "sync", { issues: { state: "open" } });
      const id = truestTask(null, null, { commitSha: tip, baseCommit: base, branch: "tmb/t1" });
      mergeElsewhere("tmb/t1", base, how);
      expect(refreshPullRequestStates(store, PLANNER, project)).toEqual([]);
      store.recordWaiver(HUMAN, { taskId: id, commitSha: tip, reason: "the Human waived it" });
      expect(refreshPullRequestStates(store, PLANNER, project).join("\n")).toContain(`task ${id}`);
      expect(store.history(id).at(-1)).toMatchObject({ data: { state: "done", cause: "merged" } });
    });
  }

  test("a truest task's issue that stays open after such a merge is in_review, as after tmb's pull request", () => {
    const { base, tip } = pushedBranch("tmb/t1");
    writeSetting(store, HUMAN, "sync", { issues: { state: "open" } });
    const id = truestTask(null, null, { commitSha: tip, baseCommit: base, branch: "tmb/t1" });
    const { issueId } = store.getTask(id)!;
    store.updateIssue(HUMAN, issueId, { body: "## Required outcomes\n- [ ] the export works", status: "in_progress" });
    store.recordWaiver(HUMAN, { taskId: id, commitSha: tip, reason: "the Human waived it" });
    mergeElsewhere("tmb/t1", base, "merge");
    refreshPullRequestStates(store, PLANNER, project);
    expect(store.getTask(id)!.state).toBe("done");
    expect(store.getIssue(issueId)).toMatchObject({ state: "open", status: "in_review" });
  });

  test("a reviewed feature whose base branch is gone does not keep another feature or a task from being settled", () => {
    const { id, base, tip } = openFeature();
    writeSetting(store, HUMAN, "sync", { issues: { state: "open" } });
    const gone = store.createFeature(HUMAN, { name: "feat/gone", baseBranch: "release-1", baseCommit: base });
    git(project, "branch", "feat/gone", tip);
    store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: "gone" }), title: "t", state: "done", commitSha: tip, baseCommit: base, featureId: gone, branch: "tmb/gone" });
    store.appendReview(PLANNER, { featureId: gone, commitSha: tip, verdict: "pass" });
    store.appendReview(PLANNER, { featureId: id, commitSha: tip, verdict: "pass" });
    const task = truestTask(null, null, { commitSha: tip, baseCommit: base, branch: "tmb/t1" });
    store.appendReview(PLANNER, { taskId: task, commitSha: tip, verdict: "pass" });
    // The one that cannot be read comes first.
    expect(store.listFeatures("open").map((each) => each.id).sort()).toEqual([id, gone].sort());
    mergeElsewhere("feat/x", base, "merge");
    expect(refreshPullRequestStates(store, PLANNER, project)).toHaveLength(2);
    expect(store.getFeature(id)!.state).toBe(MERGED);
    expect(store.getTask(task)!.state).toBe("done");
    expect(store.getFeature(gone)!.state).toBe("open");
  });
});

describe("on a fork, only the base branch of the pull request's target delivers work", () => {
  let origin: string;
  let upstream: string;

  beforeEach(() => {
    origin = mkdtempSync(path.join(tmpdir(), "tmb-pr-fork-"));
    upstream = mkdtempSync(path.join(tmpdir(), "tmb-pr-upstream-"));
  });

  afterEach(() => {
    rmSync(origin, { recursive: true, force: true });
    rmSync(upstream, { recursive: true, force: true });
  });

  /** origin is the fork and upstream the target, both read as GitHub repositories while git reaches the bare folders. */
  function fork(): string {
    const base = gitRepo(project, { ".gitignore": RECORD_IGNORE, "a.txt": "a\n" });
    for (const [name, dir, address] of [["origin", origin, "https://github.com/me/shop.git"], ["upstream", upstream, "https://github.com/octo/shop.git"]] as const) {
      git(dir, "init", "-q", "--bare", "-b", "main");
      git(project, "config", `url.${dir}.insteadOf`, address);
      git(project, "remote", "add", name, address);
      git(project, "push", "-q", name, "main");
    }
    writeSetting(store, HUMAN, "base_branch", "main");
    writeSetting(store, HUMAN, "issue_remote", "upstream");
    writeSetting(store, HUMAN, "sync", { issues: { state: "open" } });
    return base;
  }

  function branchWithWork(branch: string, base: string): string {
    git(project, "checkout", "-q", "-b", branch, base);
    const tip = commitFiles(project, { [`${branch.replace("/", "-")}.txt`]: "b\n" }, `work on ${branch}`);
    git(project, "checkout", "-q", "main");
    return tip;
  }

  /** A reviewed open feature branch and a reviewed truest task in review, each with its own commit. */
  function reviewedWork(): { id: string; issueId: string; task: string } {
    const base = fork();
    const tip = branchWithWork("feat/x", base);
    const id = store.createFeature(HUMAN, { name: "feat/x", baseBranch: "main", baseCommit: base });
    const issueId = store.createIssue(PLANNER, { title: "goal" });
    // Closed by an update, as task_close does, so the record holds the tip as one tmb made.
    const folded = store.appendTask(PLANNER, { issueId, title: "t", state: "in_progress", baseCommit: base, featureId: id, branch: "tmb/t" });
    store.updateTask(PLANNER, folded, { state: "done", commitSha: tip, move: { cause: "folded", causeRef: tip } });
    store.appendReview(PLANNER, { featureId: id, commitSha: tip, verdict: "pass" });
    const taskTip = branchWithWork("tmb/t1", base);
    const task = truestTask(null, null, { commitSha: taskTip, baseCommit: base, branch: "tmb/t1" });
    store.appendReview(PLANNER, { taskId: task, commitSha: taskTip, verdict: "pass" });
    return { id, issueId, task };
  }

  function mergeBothInto(remote: string): void {
    git(project, "checkout", "-q", "-b", "merging", "main");
    git(project, "merge", "-q", "--no-ff", "-m", "merge feature", "feat/x");
    git(project, "merge", "-q", "--no-ff", "-m", "merge task", "tmb/t1");
    git(project, "push", "-q", remote, "merging:main");
    git(project, "checkout", "-q", "main");
    git(project, "branch", "-q", "-D", "merging");
  }

  test("work merged only into the fork's own base stays open", async () => {
    const { id, issueId, task } = reviewedWork();
    mergeBothInto("origin");
    expect(refreshPullRequestStates(store, PLANNER, project)).toEqual([]);
    expect(store.getFeature(id)!.state).toBe("open");
    expect(store.getTask(task)!.state).toBe("in_review");
    expect(store.getIssue(issueId)!.state).toBe("open");
    git(project, "push", "-q", "--force", "origin", "feat/x:main");
    expect(refreshPullRequestStates(store, PLANNER, project)).toEqual([]);
  });

  test("work the fetched upstream base holds is merged", () => {
    const { id, task } = reviewedWork();
    mergeBothInto("upstream");
    expect(refreshPullRequestStates(store, PLANNER, project)).toHaveLength(2);
    expect(store.getFeature(id)!.state).toBe(MERGED);
    expect(store.getTask(task)!.state).toBe("done");
  });

  test("an owner/name issue_remote is read through the remote that names that repository", () => {
    const { id } = reviewedWork();
    writeSetting(store, HUMAN, "issue_remote", "octo/shop");
    mergeBothInto("upstream");
    refreshPullRequestStates(store, PLANNER, project);
    expect(store.getFeature(id)!.state).toBe(MERGED);
  });

  test("with no ref of the upstream base in the clone, nothing is settled, though the fork's base holds the work", () => {
    const { id, task } = reviewedWork();
    mergeBothInto("upstream");
    mergeBothInto("origin");
    git(project, "update-ref", "-d", "refs/remotes/upstream/main");
    expect(refreshPullRequestStates(store, PLANNER, project)).toEqual([]);
    expect(store.getFeature(id)!.state).toBe("open");
    expect(store.getTask(task)!.state).toBe("in_review");
  });

  test("with issue sync off, tmb's own pull requests too wait for the upstream base", () => {
    const { id, task } = reviewedWork();
    writeSetting(store, HUMAN, "sync", SYNC_OFF);
    store.updateFeature(PLANNER, id, { state: "pr_open", prUrl: "https://github.com/octo/shop/pull/1" });
    store.updateTask(PLANNER, task, { prUrl: "https://github.com/octo/shop/pull/2" });
    mergeBothInto("origin");
    expect(refreshPullRequestStates(store, PLANNER, project)).toEqual([]);
    expect(store.getFeature(id)!.state).toBe("pr_open");
    expect(store.getTask(task)!.state).toBe("in_review");
    mergeBothInto("upstream");
    expect(refreshPullRequestStates(store, PLANNER, project)).toHaveLength(2);
    expect(store.getFeature(id)!.state).toBe(MERGED);
    expect(store.getTask(task)!.state).toBe("done");
  });
});

test("in a workspace, a merge is read from git only in a repo whose pull requests are not synced (trustmybot/tmb#1048)", () => {
  const origins: string[] = [];
  const features = ["web", "api"].map((repo) => {
    const dir = path.join(project, repo);
    const origin = mkdtempSync(path.join(tmpdir(), "tmb-pr-origin-"));
    origins.push(origin);
    git(origin, "init", "-q", "--bare", "-b", "main");
    mkdirSync(dir);
    const base = gitRepo(dir, { "a.txt": "a\n" });
    git(dir, "remote", "add", "origin", origin);
    git(dir, "checkout", "-q", "-b", `feat/${repo}`);
    const tip = commitFiles(dir, { "b.txt": "b\n" }, "the feature's change");
    git(dir, "checkout", "-q", "main");
    git(dir, "push", "-q", "origin", `${tip}:refs/heads/main`);
    const id = store.createFeature(HUMAN, { name: `feat/${repo}`, baseBranch: "main", baseCommit: base, repo });
    store.updateFeature(HUMAN, id, { state: "pr_open", prUrl: `https://github.com/o/${repo}/pull/5` });
    return id;
  });
  try {
    writeSetting(store, HUMAN, "repos", { web: { base_branch: "main", sync: { pull_requests: { enabled: false } } }, api: { base_branch: "main" } });
    expect(refreshPullRequestStates(store, PLANNER, project)).toHaveLength(1);
    expect(features.map((id) => store.getFeature(id)!.state)).toEqual([MERGED, "pr_open"]);
    // On one remote, api comes first by path, so with its pull requests off nothing reads web's either.
    store.updateFeature(HUMAN, features[0]!, { state: "pr_open" });
    writeSetting(store, HUMAN, "issue_remote", "shared");
    for (const repo of ["web", "api"]) git(path.join(project, repo), "remote", "add", "shared", "https://github.com/o/shared.git");
    const off = { base_branch: "main", sync: { pull_requests: { enabled: false } } };
    writeSetting(store, HUMAN, "repos", { web: off, api: { base_branch: "main" } });
    expect(refreshPullRequestStates(store, PLANNER, project)).toEqual([]);
    writeSetting(store, HUMAN, "repos", { web: { base_branch: "main" }, api: off });
    for (const repo of ["web", "api"]) git(path.join(project, repo), "update-ref", "refs/remotes/shared/main", `feat/${repo}`);
    expect(refreshPullRequestStates(store, PLANNER, project)).toHaveLength(2);
  } finally {
    for (const origin of origins) rmSync(origin, { recursive: true, force: true });
  }
});

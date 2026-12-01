// A feature branch after its pull request (trustmybot/tmb#131): merged or closed when GitHub says so,
// left in pr_open when GitHub cannot be read, and read only when the caller says to.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { featureList } from "../../../../../src/engine/tools/handlers/index.ts";
import { handleEvent, openProjectStore, PULL_REQUESTS_ENDED_HEADING } from "../../../../../src/engine/index.ts";
import { CLOSED_UNMERGED, MERGED, type PullRequestReader, readPullRequestState, refreshLocalMerges, refreshPullRequestStates } from "../../../../../src/engine/tools/handlers/pull-request-state.ts";
import { featureStateAfterPullRequest, settleFeatureByPullRequest, settleTaskByPullRequest } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { writeSetting } from "../../../../../src/engine/workspace/index.ts";
import { git } from "../../../../lib/git.ts";
import { commitFiles, gitRepo, RECORD_IGNORE } from "../../../../lib/project.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-pr-state-"));
  const opened = openProjectStore(project, { create: true });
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

const answers: Record<string, ReturnType<PullRequestReader>> = {
  "https://github.com/o/r/pull/1": "MERGED",
  "https://github.com/o/r/pull/2": "CLOSED",
  "https://github.com/o/r/pull/3": "OPEN",
  "https://github.com/o/r/pull/4": null,
};

describe("the rule a pull request's end applies to its feature branch", () => {
  test("a merge moves an open, pr_open, ready or in_review feature to merged; a close moves it to closed", () => {
    for (const state of ["open", "pr_open", "ready", "in_review"]) {
      expect(featureStateAfterPullRequest(state, "merged")).toBe(MERGED);
      expect(featureStateAfterPullRequest(state, "closed")).toBe(CLOSED_UNMERGED);
      expect(featureStateAfterPullRequest(state, "open")).toBeNull();
    }
  });

  test("a merged, dropped or closed feature never moves", () => {
    for (const state of ["merged", "dropped", "closed"]) {
      expect(featureStateAfterPullRequest(state, "merged")).toBeNull();
      expect(featureStateAfterPullRequest(state, "closed")).toBeNull();
    }
  });

  test("settling writes one updated event as the actor, and nothing when the feature stays", () => {
    const id = feature("feat/settle", "ready", "https://github.com/o/r/pull/1");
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
    const none = feature("feat/no-pr", "ready", null);
    expect(settleFeatureByPullRequest(store, PLANNER, none, "https://github.com/o/r/pull/3", "merged")).toBeNull();
    expect(store.getFeature(none)!.state).toBe("ready");
  });
});

describe("refreshPullRequestStates", () => {
  test("moves pr_open features whose pull request merged or closed, and keeps the rest", () => {
    const merged = feature("feat/merged", "pr_open", "https://github.com/o/r/pull/1");
    const closed = feature("feat/closed", "pr_open", "https://github.com/o/r/pull/2");
    const open = feature("feat/open", "pr_open", "https://github.com/o/r/pull/3");
    const unread = feature("feat/unread", "pr_open", "https://github.com/o/r/pull/4");
    const read: string[] = [];
    const moved = refreshPullRequestStates(store, PLANNER, project, {
      read: (_dir, url) => {
        read.push(url);
        return answers[url] ?? null;
      },
    });
    expect(moved).toHaveLength(2);
    expect(moved[0]).toContain("feat/merged");
    expect(store.getFeature(merged)).toMatchObject({ state: MERGED, prUrl: "https://github.com/o/r/pull/1" });
    expect(store.getFeature(closed)!.state).toBe(CLOSED_UNMERGED);
    expect(store.getFeature(open)!.state).toBe("pr_open");
    expect(store.getFeature(unread)!.state).toBe("pr_open");
    expect(read).toHaveLength(4);
    expect(store.history(merged).at(-1)).toMatchObject({ actor: PLANNER, data: { state: MERGED } });
  });

  test("reads only pr_open features with a pull request, and only those the caller picks", () => {
    feature("feat/working", "open", null);
    feature("feat/done", "merged", "https://github.com/o/r/pull/1");
    const picked = feature("feat/picked", "pr_open", "https://github.com/o/r/pull/1");
    feature("feat/skipped", "pr_open", "https://github.com/o/r/pull/2");
    const read: string[] = [];
    refreshPullRequestStates(store, HUMAN, project, {
      shouldRead: (f) => f.id === picked,
      read: (_dir, url) => {
        read.push(url);
        return answers[url] ?? null;
      },
    });
    expect(read).toEqual(["https://github.com/o/r/pull/1"]);
    expect(store.findFeature("feat/skipped")!.state).toBe("pr_open");
  });

  test("never throws: a reader that fails leaves every feature as it was", () => {
    const id = feature("feat/x", "pr_open", "https://github.com/o/r/pull/1");
    const moved = refreshPullRequestStates(store, HUMAN, project, {
      read: () => {
        throw new Error("no network");
      },
    });
    expect(moved).toEqual([]);
    expect(store.getFeature(id)!.state).toBe("pr_open");
  });
});

describe("through the Human's gh", () => {
  let savedPath: string | undefined;

  /** A gh on PATH that answers `gh pr view <url> --json state --jq .state` from `states`, and fails for any other url. */
  function fakeGh(states: Record<string, string>): void {
    const bin = path.join(project, "bin");
    mkdirSync(bin);
    const cases = Object.entries(states)
      .map(([url, state]) => `  ${JSON.stringify(url)}) echo ${state} ;;`)
      .join("\n");
    writeFileSync(path.join(bin, "gh"), `#!/bin/sh\n[ "$1 $2" = "pr view" ] || exit 1\ncase "$3" in\n${cases}\n  *) echo "not found" >&2; exit 1 ;;\nesac\n`);
    chmodSync(path.join(bin, "gh"), 0o755);
    savedPath = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
  }

  afterEach(() => {
    if (savedPath !== undefined) process.env.PATH = savedPath;
    savedPath = undefined;
  });

  test("reads a pull request's state, and gives null when gh fails", () => {
    fakeGh({ "https://github.com/o/r/pull/1": "MERGED" });
    expect(readPullRequestState(project, "https://github.com/o/r/pull/1")).toBe("MERGED");
    expect(readPullRequestState(project, "https://github.com/o/r/pull/9")).toBeNull();
  });

  test("feature_list moves a merged feature before it answers", () => {
    fakeGh({ "https://github.com/o/r/pull/1": "MERGED" });
    feature("feat/a", "pr_open", "https://github.com/o/r/pull/1");
    const listed = featureList(store, HUMAN, {}, { projectDir: project });
    expect(listed.find((f) => f.name === "feat/a")!.state).toBe(MERGED);
  });

  test("the planner's session start names the pull requests that ended", () => {
    fakeGh({ "https://github.com/o/r/pull/2": "CLOSED" });
    const id = feature("feat/b", "pr_open", "https://github.com/o/r/pull/2");
    const context = handleEvent({ type: "session-start", projectDir: project, unattended: false, host: "host-a" }).context;
    expect(context).toContain(PULL_REQUESTS_ENDED_HEADING);
    expect(context).toContain("feat/b");
    // A closed pull request says what the planner can do next (trustmybot/tmb#152).
    expect(context).toContain("Start a task on it to rework it, or open a new pull request with feature_pr");
    expect(store.getFeature(id)!.state).toBe(CLOSED_UNMERGED);
    expect(store.history(id).at(-1)!.actor).toEqual(PLANNER);
    const again = handleEvent({ type: "session-start", projectDir: project, unattended: false, host: "host-a" }).context;
    expect(again).not.toContain(PULL_REQUESTS_ENDED_HEADING);
  });
});

const TASK_PR = "https://github.com/o/r/pull/7";
const MERGER: Actor = { kind: "tmb", source: "syncer", remote: "the-merger" };

/** A truest task in review whose pull request is `prUrl`, with the worktree given. */
function truestTask(prUrl: string | null, worktree: string | null = null, fields: { commitSha?: string; baseCommit?: string; branch?: string } = {}): string {
  const issueId = store.createIssue(PLANNER, { title: "truest" });
  const id = store.appendTask(PLANNER, { issueId, title: "own pull request", state: "in_review", worktree, ...fields });
  store.updateTask(PLANNER, id, { reviewMode: "truest" });
  if (prUrl !== null) store.updateTask(PLANNER, id, { prUrl });
  return id;
}

describe("the rule a pull request's end applies to its truest task (trustmybot/tmb#458)", () => {
  test("a merge makes the task in review done, with cause merged resting on the pull request's row, as the actor", () => {
    const id = truestTask(TASK_PR);
    expect(settleTaskByPullRequest(store, MERGER, id, TASK_PR, "merged")).toBe(true);
    expect(store.getTask(id)!.state).toBe("closed");
    expect(store.history(id).at(-1)).toMatchObject({ actor: MERGER, data: { state: "closed", cause: "merged", cause_ref: store.mirror.pullRequestAt(TASK_PR)!.id } });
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
    store.updateTask(PLANNER, open, { state: "open", move: { cause: "reopened", causeRef: null, note: "a comment asks for a fix" } });
    expect(settleTaskByPullRequest(store, MERGER, open, TASK_PR, "merged")).toBe(false);
    expect(store.getTask(open)!.state).toBe("open");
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

  test("a worktree that cannot be removed is kept as a note on the task's issue, and the task is still done", () => {
    gitRepo(project, { ".gitignore": RECORD_IGNORE, "a.txt": "a\n" });
    const worktree = path.join(project, "..", `${path.basename(project)}-wt`);
    git(project, "worktree", "add", "-q", "-b", "tmb/t1", worktree);
    writeFileSync(path.join(worktree, "a.txt"), "not committed\n");
    try {
      const id = truestTask(TASK_PR, worktree);
      expect(settleTaskByPullRequest(store, MERGER, id, TASK_PR, "merged")).toBe(true);
      expect(store.getTask(id)!.state).toBe("closed");
      expect(existsSync(worktree)).toBe(true);
      const notes = store.listDiscussions(store.getTask(id)!.issueId).filter((each) => each.kind === "note");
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
    writeSetting(store, HUMAN, "issue_sync", "off");
    expect(refreshLocalMerges(store, HUMAN, project)).toEqual([]);
    expect(store.getTask(id)!.state).toBe("in_review");
    // The Human merges the pull request on GitHub; the local main is not pulled.
    git(project, "push", "-q", "origin", `${commit}:refs/heads/main`);
    const moved = refreshLocalMerges(store, HUMAN, project);
    expect(moved.join("\n")).toContain(`task ${id}`);
    expect(store.getTask(id)!.state).toBe("closed");
    expect(store.history(id).at(-1)).toMatchObject({ actor: HUMAN, data: { state: "closed", cause: "merged", cause_ref: commit } });
    expect(existsSync(worktree)).toBe(false);
  });

  test("with issue sync on, the syncer settles the task, so the local check leaves it in review", () => {
    const { id, commit } = taskWithPullRequest();
    git(project, "push", "-q", "origin", `${commit}:refs/heads/main`);
    refreshLocalMerges(store, HUMAN, project);
    expect(store.getTask(id)!.state).toBe("in_review");
  });
});

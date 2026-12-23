// trustmybot/tmb#69: what changed under each unfinished task since its newest run, as the session
// start and tmb doctor tell the planner. The check reads only.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeSetting } from "../../../../src/engine/index.ts";
import { version } from "../../../../src/engine/platform/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { TASK_DRIFT_HEADING, TASK_DRIFT_MAX, taskDrift, taskDriftLines, taskDriftSection } from "../../../../src/engine/session/index.ts";
import { git } from "../../../lib/git.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const FEATURE = "feat/drift";

let project: string;
let store: Store;
let issue: string;
let feature: string;

function commit(message: string): string {
  git(project, "commit", "--allow-empty", "-q", "-m", message);
  return git(project, "rev-parse", "HEAD");
}

/** An agile task on the feature branch, cut at its tip, with a live worktree and branch and one run under this tmb. */
function agileTask(state = "in_progress", name = "t1"): string {
  const branch = `tmb/${name}`;
  const worktree = path.join(project, ".wt", name);
  const tip = git(project, "rev-parse", FEATURE);
  git(project, "worktree", "add", "-q", "-b", branch, worktree, FEATURE);
  const id = store.appendTask(HUMAN, { issueId: issue, title: `Task ${name}`, state, branch, worktree, baseCommit: tip, featureId: feature });
  store.updateTask(HUMAN, id, { reviewMode: "agile" });
  store.appendRun(HUMAN, { taskId: id, role: "worker" });
  return id;
}

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-task-drift-")));
  git(project, "init", "-q", "-b", "main");
  commit("first");
  git(project, "branch", FEATURE);
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
  writeSetting(store, HUMAN, "branching_strategy", "feature-branch");
  issue = store.createIssue(HUMAN, { title: "Drift" });
  feature = store.createFeature(HUMAN, { name: FEATURE, baseBranch: "main", baseCommit: git(project, "rev-parse", "main") });
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

describe("each change under a task (trustmybot/tmb#69)", () => {
  test("an unchanged task gives no finding", () => {
    agileTask();
    expect(taskDrift(store, project)).toEqual([]);
    expect(taskDriftSection(store, project)).toBe("");
  });

  test("a changed tmb version is information", () => {
    const id = agileTask();
    const [found, ...rest] = taskDrift(store, project, "99.0.0");
    expect(rest).toEqual([]);
    expect(found!.task.id).toBe(id);
    expect(found!.line).toContain(`tmb's version is 99.0.0, ${version} at its newest run (information only)`);
    expect(found!.changes.every((change) => !change.act)).toBe(true);
  });

  test("with no run, the version is the one of the session that started the task", () => {
    const session = store.openSession({ host: "claude-code", hostSessionId: "s-1", role: "planner" });
    store.appendTask({ kind: "agent", role: "planner", host: "claude-code", session }, { issueId: issue, title: "No run", state: "in_progress" });
    const [found] = taskDrift(store, project, "99.0.0");
    expect(found!.line).toContain(`${version} at its start`);
  });

  test("a changed review mode is information, as a task keeps its mode", () => {
    agileTask();
    writeSetting(store, HUMAN, "branching_strategy", "github-flow");
    const [found] = taskDrift(store, project);
    expect(found!.line).toContain("the review mode is truest now; the task keeps agile (information only)");
  });

  test("an agile task's feature branch that moved gives: the close rebases it", () => {
    agileTask();
    git(project, "checkout", "-q", FEATURE);
    const moved = commit("another task folded");
    const [found] = taskDrift(store, project);
    expect(found!.line).toContain(`the base moved: the feature branch ${FEATURE} is at ${moved.slice(0, 12)}`);
    expect(found!.line).toContain("(the close rebases it)");
  });

  test("a truest task's base branch that moved gives: the close rebases it", () => {
    writeSetting(store, HUMAN, "branching_strategy", "github-flow");
    const base = git(project, "rev-parse", "main");
    const id = store.appendTask(HUMAN, { issueId: issue, title: "Truest", state: "in_review", baseCommit: base });
    store.updateTask(HUMAN, id, { reviewMode: "truest" });
    expect(taskDrift(store, project)).toEqual([]);
    commit("main moved");
    const [found] = taskDrift(store, project);
    expect(found!.line).toContain("the base moved: the base branch main is at");
    expect(found!.line).toContain(`the task was cut from ${base.slice(0, 12)} (the close rebases it)`);
  });

  test("a truest task in review whose pull request is open: a moved base is information only, with no close to rebase it", () => {
    writeSetting(store, HUMAN, "branching_strategy", "github-flow");
    const base = git(project, "rev-parse", "main");
    const id = store.appendTask(HUMAN, { issueId: issue, title: "Truest with a pull request", state: "in_review", baseCommit: base });
    store.updateTask(HUMAN, id, { reviewMode: "truest" });
    store.updateTask(HUMAN, id, { prUrl: "https://github.com/o/r/pull/7" });
    commit("main moved");
    const [found] = taskDrift(store, project);
    expect(found!.line).toContain(`the base moved: the base branch main is at`);
    expect(found!.line).toContain(`the task was cut from ${base.slice(0, 12)} (information only: the task's pull request is open, so no close follows)`);
    expect(found!.line).not.toContain("the close rebases it");
    expect(found!.changes.every((change) => !change.act)).toBe(true);
  });

  test("a missing worktree or branch gives: reopen it or abandon it with task_abandon", () => {
    agileTask("in_progress", "a");
    agileTask("in_progress", "b");
    git(project, "worktree", "remove", "--force", path.join(project, ".wt", "a"));
    rmSync(path.join(project, ".wt", "b"), { recursive: true, force: true });
    git(project, "worktree", "prune");
    git(project, "branch", "-D", "tmb/b");
    const [a, b] = taskDrift(store, project);
    expect(a!.line).toContain(`its worktree ${path.join(project, ".wt", "a")} is gone (reopen it (task_start reopen re-adds the worktree) or abandon it with task_abandon)`);
    expect(a!.line).not.toContain("its branch");
    expect(b!.line).toContain("its branch tmb/b is gone (reopen it");
  });

  test("a ready truest task whose worktree was removed gives no finding; an open or in-review task's still does", () => {
    writeSetting(store, HUMAN, "branching_strategy", "github-flow");
    const base = git(project, "rev-parse", "main");
    const ids: Record<string, string> = {};
    for (const state of ["approved", "in_progress", "in_review"]) {
      const branch = `tmb/${state}`;
      const worktree = path.join(project, ".wt", state);
      git(project, "worktree", "add", "-q", "-b", branch, worktree, "main");
      const id = store.appendTask(HUMAN, { issueId: issue, title: `Truest ${state}`, state, branch, worktree, baseCommit: base });
      store.updateTask(HUMAN, id, { reviewMode: "truest" });
      store.appendRun(HUMAN, { taskId: id, role: "worker" });
      git(project, "worktree", "remove", "--force", worktree);
      ids[state] = id;
    }
    const found = taskDrift(store, project);
    expect(found.map((each) => each.task.id)).not.toContain(ids.ready);
    for (const state of ["in_progress", "in_review"]) {
      const drift = found.find((each) => each.task.id === ids[state]);
      expect(drift!.line).toContain(`its worktree ${path.join(project, ".wt", state)} is gone (reopen it`);
    }
  });

  test("a ready task still reports its other changes: the base moved, its branch gone", () => {
    writeSetting(store, HUMAN, "branching_strategy", "github-flow");
    const base = git(project, "rev-parse", "main");
    const worktree = path.join(project, ".wt", "r");
    git(project, "worktree", "add", "-q", "-b", "tmb/r", worktree, "main");
    const id = store.appendTask(HUMAN, { issueId: issue, title: "Ready", state: "approved", branch: "tmb/r", worktree, baseCommit: base });
    store.updateTask(HUMAN, id, { reviewMode: "truest" });
    store.appendRun(HUMAN, { taskId: id, role: "worker" });
    git(project, "worktree", "remove", "--force", worktree);
    git(project, "branch", "-D", "tmb/r");
    commit("main moved");
    const [found, ...rest] = taskDrift(store, project);
    expect(rest).toEqual([]);
    expect(found!.task.id).toBe(id);
    expect(found!.line).toContain("the base moved: the base branch main is at");
    expect(found!.line).toContain("its branch tmb/r is gone");
    expect(found!.line).not.toContain("its worktree");
  });

  test("tasks open, in review, ready or failed are checked; closed and dropped are not", () => {
    for (const state of ["in_progress", "in_review", "approved", "failed", "done", "abandoned"]) agileTask(state, state);
    const states = taskDrift(store, project, "99.0.0").map((found) => found.task.state);
    expect(states).toEqual(["in_progress", "in_review", "approved", "failed"]);
  });

  test("a base that cannot be read is a finding naming why, never an error", () => {
    agileTask();
    git(project, "branch", "-D", FEATURE);
    const [found] = taskDrift(store, project);
    expect(found!.line).toContain(`its base cannot be read: git in ${project} has no feature branch ${FEATURE}`);
    const notGit = store.appendTask(HUMAN, { issueId: issue, title: "In a folder that is no repo", state: "in_progress", repo: "gone", baseCommit: "0".repeat(40) });
    store.updateTask(HUMAN, notGit, { reviewMode: "truest" });
    expect(() => taskDrift(store, project)).not.toThrow();
    expect(taskDrift(store, project).map((each) => each.task.id)).toContain(notGit);
  });

  test("the check writes no event", () => {
    agileTask();
    git(project, "checkout", "-q", FEATURE);
    commit("moved");
    const before = store.newestEventId();
    expect(taskDriftSection(store, project)).toContain(TASK_DRIFT_HEADING);
    expect(store.newestEventId()).toBe(before);
  });
});

describe("the lines a session start gives", () => {
  test(`at most ${TASK_DRIFT_MAX} lines, then one counting the rest for tmb doctor`, () => {
    for (let index = 0; index < TASK_DRIFT_MAX + 2; index++) agileTask("in_progress", `n${index}`);
    const found = taskDrift(store, project, "99.0.0");
    const lines = taskDriftLines(found);
    expect(lines).toHaveLength(TASK_DRIFT_MAX + 1);
    expect(lines.at(-1)).toBe("- and 2 more: tmb doctor");
    expect(taskDriftLines(found, found.length)).toHaveLength(found.length);
  });

  test("one line per finding under its heading, oldest task first", () => {
    const first = agileTask("in_progress", "x");
    const second = agileTask("failed", "y");
    expect(taskDriftSection(store, project)).toBe("");
    git(project, "checkout", "-q", FEATURE);
    commit("moved");
    const lines = taskDriftSection(store, project).split("\n").slice(2);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toStartWith(`- task ${first} "Task x" (in_progress): the base moved`);
    expect(lines[1]).toStartWith(`- task ${second} "Task y" (failed): the base moved`);
  });
});

// task_brief's commits since the base: the commits earlier runs left, so a worker builds on them. Runs against a real git repository.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { taskBrief, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { MAX_BRIEF_COMMITS } from "../../../../../src/engine/tools/handlers/task-brief.ts";
import { git } from "../../../../lib/git.ts";
import { PLANNER, WORKER, store, useTaskProject, context, spec, commitWork } from "./tasks-fixtures.ts";

setDefaultTimeout(30_000);

useTaskProject();

function commitMany(worktree: string, count: number): string[] {
  const subjects: string[] = [];
  for (let n = 1; n <= count; n++) {
    const subject = `step ${n}`;
    git(worktree, "commit", "-q", "--allow-empty", "-m", subject);
    subjects.push(`${git(worktree, "rev-parse", "--short", "HEAD")} ${subject}`);
  }
  return subjects;
}

describe("task_brief lists the commits since the base", () => {
  test("a task with no commit past its base has an unchanged brief, with no list", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    const brief = taskBrief(store, WORKER, { id: started.id }, context());
    expect(brief).toEqual(started.brief);
    expect(brief.commitsSinceBase).toBeUndefined();
  });

  test("commits past the base are listed oldest first, as short sha and subject, with a resume line", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    commitWork(started.worktree);
    const first = `${git(started.worktree, "rev-parse", "--short", "HEAD")} work`;
    const rest = commitMany(started.worktree, 2);
    const brief = taskBrief(store, WORKER, { id: started.id }, context());
    expect(brief.commitsSinceBase?.commits).toEqual([first, ...rest]);
    expect(brief.commitsSinceBase?.resume).toBe("Earlier runs on this task left these commits: read them and build on them, without redoing their work.");
    expect(brief.commitsSinceBase?.resume).not.toContain("cut short");
  });

  test("exactly the cap lists every commit with no more line", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    const lines = commitMany(started.worktree, MAX_BRIEF_COMMITS);
    expect(taskBrief(store, WORKER, { id: started.id }, context()).commitsSinceBase?.commits).toEqual(lines);
  });

  test("past the cap the list holds the oldest 20 and a closing more line", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    const lines = commitMany(started.worktree, MAX_BRIEF_COMMITS + 3);
    expect(taskBrief(store, WORKER, { id: started.id }, context()).commitsSinceBase?.commits).toEqual([...lines.slice(0, MAX_BRIEF_COMMITS), "…and 3 more"]);
  });

  test("a task whose worktree is gone still answers, without the list", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    commitWork(started.worktree);
    rmSync(started.worktree, { recursive: true, force: true });
    const brief = taskBrief(store, WORKER, { id: started.id }, context());
    expect(brief.id).toBe(started.id);
    expect(brief.commitsSinceBase).toBeUndefined();
  });

  test("a git error leaves the list out and never fails the brief", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    commitWork(started.worktree);
    // The worktree's link to its repo now points nowhere, so every git call in it fails.
    writeFileSync(`${started.worktree}/.git`, "gitdir: /nonexistent/tmb-worktree\n");
    const brief = taskBrief(store, WORKER, { id: started.id }, context());
    expect(brief.id).toBe(started.id);
    expect(brief.commitsSinceBase).toBeUndefined();
  });
});

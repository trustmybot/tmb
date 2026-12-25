// A task's close folds the task into its feature branch, rebasing it onto the tip first when it moved.
// This file is long because folding is one subject: the fast-forward, the rebase, its conflicts and failed checks,
// and the cleanup of the task's branch and worktree after it. Runs against real git repositories in a temporary folder.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { featureStart, taskClose } from "../../../../../src/engine/tools/handlers/index.ts";
import { adoptWorktree } from "../../../../../src/engine/tools/handlers/adopt.ts";
import { moveFeature } from "../../../../../src/engine/tools/handlers/fold.ts";
import { removeTaskCheckout, retryKeptCheckouts } from "../../../../../src/engine/tools/handlers/fold-checkout-cleanup.ts";
import { sessionStartContext } from "../../../../../src/engine/hooks/session-start.ts";
import { writeSetting } from "../../../../../src/engine/index.ts";
import { git } from "../../../../lib/git.ts";
import {
  HUMAN,
  PLANNER,
  WORKER,
  FEATURE,
  scratch,
  project,
  store,
  issueId,
  useFeatureProject,
  context,
  refusal,
  asyncRefusal,
  branches,
  startTask,
  commitFile,
  tip,
} from "./feature-branch-fixtures.ts";
import { allDone } from "../../../../lib/checklist.ts";

setDefaultTimeout(30_000);

useFeatureProject();

describe("folding a closed task into its feature branch", () => {
  beforeEach(() => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
  });

  test("with the feature unmoved, fast-forwards it to the task's commit and removes the task's branch and worktree", async () => {
    const before = tip();
    const started = startTask(["src/a"]);
    const head = commitFile(started.worktree, "src/a/one.ts");

    const closed = await taskClose(store, WORKER, allDone(store, started.id), context());
    expect(tip()).toBe(head);
    expect(closed.fold).toEqual({ feature: FEATURE, from: before, to: head, rebased: false });
    expect(closed.cleanupProblems).toEqual([]);
    expect(branches()).toEqual([FEATURE, "main"]);
    expect(existsSync(started.worktree)).toBe(false);
    expect(git(project, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
    expect(store.getTask(started.id)).toMatchObject({ state: "done", commitSha: head, kind: "code", reviewMode: null });
    expect(closed.brief).toMatchObject({ state: "done", commitSha: head, feature: FEATURE, kind: "code" });
    expect(store.listCheckRuns(started.id).map((run) => [run.commitSha, run.result])).toEqual([[head, "passed"]]);
  });

  test("when the feature moved, rebases the task onto it, checks only the rebased commit and folds it", async () => {
    const first = startTask(["src/a"]);
    const second = startTask(["src/b"]);
    const firstHead = commitFile(first.worktree, "src/a/one.ts");
    const secondHead = commitFile(second.worktree, "src/b/two.ts");
    await taskClose(store, WORKER, allDone(store, first.id), context());

    const closed = await taskClose(store, WORKER, allDone(store, second.id), context());
    const folded = tip();
    expect(folded).not.toBe(secondHead);
    expect(git(project, "rev-parse", `${folded}^`)).toBe(firstHead);
    expect(git(project, "show", "-s", "--format=%s", folded)).toBe("write src/b/two.ts");
    expect(closed.fold).toEqual({ feature: FEATURE, from: firstHead, to: folded, rebased: true });
    expect(store.getTask(second.id)).toMatchObject({ state: "done", commitSha: folded });
    const runs = store.listCheckRuns(second.id);
    expect(runs.map((run) => [run.commitSha, run.result])).toEqual([[folded, "passed"]]);
    expect(closed.checkRunIds).toEqual([runs[0]!.id]);
    expect(closed.checkRunId).toBe(runs[0]!.id);
    expect(existsSync(second.worktree)).toBe(false);
    expect(branches()).toEqual([FEATURE, "main"]);
  });

  test("a check that fails on the rebased commit leaves the task open, the feature unmoved and the worktree as it was", async () => {
    const first = startTask(["src/a"]);
    const second = startTask(["src/b"], { checks: ["test ! -f src/a/one.ts"] });
    const firstHead = commitFile(first.worktree, "src/a/one.ts");
    const secondHead = commitFile(second.worktree, "src/b/two.ts");
    await taskClose(store, WORKER, allDone(store, first.id), context());

    const error = await asyncRefusal(() => taskClose(store, WORKER, allDone(store, second.id), context()));
    expect(error.message).toContain("`test ! -f src/a/one.ts` exited 1 on the task rebased onto the feature branch");
    expect(error.message).toContain(`The worktree is back at ${secondHead}, as it was.`);
    expect(tip()).toBe(firstHead);
    expect(store.getTask(second.id)).toMatchObject({ state: "in_progress", commitSha: null, reviewMode: null });
    expect(git(second.worktree, "rev-parse", "HEAD")).toBe(secondHead);
    expect(git(second.worktree, "rev-parse", "--abbrev-ref", "HEAD")).toBe(second.branch);
    expect(git(second.worktree, "status", "--porcelain")).toBe("");
    expect(store.listCheckRuns(second.id).map((run) => [run.commitSha === secondHead, run.result])).toEqual([[false, "failed"]]);
  });

  test("a task cut before a fix landed on the feature branch, whose check needs that fix, closes with no hand rebase", async () => {
    const fix = startTask(["src/a"]);
    // The check fails on the task's own commit, which lacks the fix, and passes once the fix is under it.
    const task = startTask(["src/b"], { checks: ["test -f src/a/fix.ts"] });
    const fixHead = commitFile(fix.worktree, "src/a/fix.ts");
    const taskHead = commitFile(task.worktree, "src/b/two.ts");
    await taskClose(store, WORKER, allDone(store, fix.id), context());

    const closed = await taskClose(store, WORKER, allDone(store, task.id), context());
    const folded = tip();
    expect(git(project, "rev-parse", `${folded}^`)).toBe(fixHead);
    expect(closed.fold).toEqual({ feature: FEATURE, from: fixHead, to: folded, rebased: true });
    expect(store.getTask(task.id)).toMatchObject({ state: "done", commitSha: folded });
    expect(store.listCheckRuns(task.id).map((run) => [run.commitSha, run.result])).toEqual([[folded, "passed"]]);
    expect(folded).not.toBe(taskHead);
  });

  // The second task holds the first's change again: as a commit of its own, which the rebase drops, or as the first's very commit.
  for (const rebased of [true, false]) {
    const how = rebased ? "the rebase drops its only commit" : "its HEAD is the feature's tip";
    test(`a task whose work is already on the feature branch is refused when ${how}, leaving it open, the feature unmoved and the worktree as it was`, async () => {
      const first = startTask(["src/a"]);
      const second = startTask(["src/b"]);
      const firstHead = commitFile(first.worktree, "src/a/one.ts", "same\n");
      await taskClose(store, WORKER, allDone(store, first.id), context());
      if (rebased) {
        // Another message keeps the commit distinct from the first's even when both land in the same second.
        mkdirSync(path.join(second.worktree, "src/a"), { recursive: true });
        writeFileSync(path.join(second.worktree, "src/a/one.ts"), "same\n");
        git(second.worktree, "add", ".");
        git(second.worktree, "commit", "-q", "-m", "the first's change again");
      } else {
        git(second.worktree, "merge", "-q", "--ff-only", firstHead);
      }
      const secondHead = git(second.worktree, "rev-parse", "HEAD");
      expect(secondHead === firstHead).toBe(!rebased);

      const error = await asyncRefusal(() => taskClose(store, WORKER, allDone(store, second.id), context()));
      expect(error.code).toBe("refused");
      expect(error.message).toContain(`the task's work is already on the feature branch ${FEATURE} at ${firstHead}`);
      expect(error.message).toContain(`task ${second.id} stays in progress`);
      if (rebased) expect(error.message).toContain(`The worktree is back at ${secondHead}, as it was.`);
      expect(tip()).toBe(firstHead);
      expect(store.getTask(second.id)).toMatchObject({ state: "in_progress", commitSha: null, reviewMode: null });
      expect(store.getTask(first.id)).toMatchObject({ state: "done", commitSha: firstHead });
      expect(git(second.worktree, "rev-parse", "HEAD")).toBe(secondHead);
      expect(git(second.worktree, "rev-parse", "--abbrev-ref", "HEAD")).toBe(second.branch);
      expect(git(second.worktree, "status", "--porcelain")).toBe("");
      // The rebase leaves nothing of the task's own before any check runs; an unmoved tip checks the task's commit first.
      expect(store.listCheckRuns(second.id).map((run) => run.commitSha)).toEqual(rebased ? [] : [secondHead]);
    });
  }

  test("a task whose earlier close moved the feature branch and stopped before recording it closes, finishing the fold", async () => {
    const task = startTask(["src/a"]);
    const head = commitFile(task.worktree, "src/a/one.ts");
    // What the earlier close left: the feature branch moved to the task's commit, the task still open.
    const from = tip();
    moveFeature(project, FEATURE, from, head, "a fold that stopped before it recorded the close");
    expect(store.getTask(task.id)).toMatchObject({ state: "in_progress", commitSha: null });

    const result = await taskClose(store, WORKER, allDone(store, task.id), context());
    expect(result.fold).toEqual({ feature: FEATURE, from: head, to: head, rebased: false });
    expect(result.cleanupProblems).toEqual([]);
    expect(tip()).toBe(head);
    expect(store.getTask(task.id)).toMatchObject({ state: "done", commitSha: head, reviewMode: null, pushResult: "skipped" });
    expect(existsSync(task.worktree)).toBe(false);
    expect(branches()).not.toContain(task.branch);
  });

  test("a rebase conflict is aborted and refused naming the paths, leaving the task open, the feature unmoved and the worktree as it was", async () => {
    const first = startTask(["src/a"]);
    const second = startTask(["src/b"]);
    const firstHead = commitFile(first.worktree, "README.md", "first's words\n");
    const secondHead = commitFile(second.worktree, "README.md", "second's words\n");
    await taskClose(store, WORKER, allDone(store, first.id), context());

    const error = await asyncRefusal(() => taskClose(store, WORKER, allDone(store, second.id), context()));
    expect(error.message).toContain(`rebasing the task onto the feature branch ${FEATURE} at ${firstHead} conflicts in:\nREADME.md`);
    expect(error.message).toContain("The rebase was undone");
    expect(tip()).toBe(firstHead);
    expect(store.getTask(second.id)!.state).toBe("in_progress");
    expect(git(second.worktree, "rev-parse", "HEAD")).toBe(secondHead);
    expect(git(second.worktree, "rev-parse", "--abbrev-ref", "HEAD")).toBe(second.branch);
    expect(git(second.worktree, "status", "--porcelain")).toBe("");
    expect(existsSync(git(second.worktree, "rev-parse", "--path-format=absolute", "--git-path", "rebase-merge"))).toBe(false);
    // The rebase comes before the checks, so a conflict refuses with no check run.
    expect(store.listCheckRuns(second.id)).toEqual([]);
  });

  test("a feature branch checked out in a clean worktree is fast-forwarded there; a dirty one refuses the close", async () => {
    const checkout = path.join(scratch, "try-feature");
    git(project, "worktree", "add", "-q", checkout, FEATURE);

    const first = startTask(["src/a"]);
    const firstHead = commitFile(first.worktree, "src/a/one.ts");
    await taskClose(store, WORKER, allDone(store, first.id), context());
    expect(git(checkout, "rev-parse", "HEAD")).toBe(firstHead);
    expect(existsSync(path.join(checkout, "src/a/one.ts"))).toBe(true);
    expect(git(checkout, "status", "--porcelain")).toBe("");

    const second = startTask(["src/b"]);
    const secondHead = commitFile(second.worktree, "src/b/two.ts");
    writeFileSync(path.join(checkout, "README.md"), "edited by hand\n");
    const error = await asyncRefusal(() => taskClose(store, WORKER, allDone(store, second.id), context()));
    expect(error.message).toContain(`the feature branch ${FEATURE} is checked out at ${checkout} with changes that are not committed`);
    expect(tip()).toBe(firstHead);
    expect(store.getTask(second.id)!.state).toBe("in_progress");
    expect(git(second.worktree, "rev-parse", "HEAD")).toBe(secondHead);
  });

  test("the feature branch moves only from the tip the close read, so a concurrent fold is not lost", () => {
    const before = tip();
    const elsewhere = git(project, "commit-tree", "-p", before, "-m", "a concurrent fold", `${before}^{tree}`);
    git(project, "update-ref", `refs/heads/${FEATURE}`, elsewhere);
    const mine = git(project, "commit-tree", "-p", before, "-m", "this close", `${before}^{tree}`);
    const error = refusal(() => moveFeature(project, FEATURE, before, mine, "test"));
    expect(error.message).toContain(`the feature branch ${FEATURE} moved from ${before}`);
    expect(tip()).toBe(elsewhere);
  });

  test("a cleanup that fails after the close is reported and the task stays closed", async () => {
    const started = startTask(["src/a"]);
    const head = commitFile(started.worktree, "src/a/one.ts");
    git(project, "worktree", "lock", started.worktree);

    const closed = await taskClose(store, WORKER, allDone(store, started.id), context());
    expect(store.getTask(started.id)).toMatchObject({ state: "done", commitSha: head });
    expect(tip()).toBe(head);
    expect(closed.cleanupProblems).toEqual([
      `the worktree ${started.worktree} and the branch ${started.branch} were kept: the host locked the worktree, so it may still be in use; tmb tries again at a session start with no task open`,
    ]);
    expect(branches()).toContain(started.branch);
  });

  test("files git ignores, left by the checks, go with the worktree, and the close names them (#132)", async () => {
    writeSetting(store, HUMAN, "checks", ["mkdir -p dist && echo built > dist/app.js"]);
    const started = startTask(["src/a"]);
    writeFileSync(path.join(started.worktree, ".gitignore"), ".tmb/\ndist/\n");
    commitFile(started.worktree, "src/a/one.ts");

    const closed = await taskClose(store, WORKER, allDone(store, started.id), context());
    expect(closed.cleanupProblems).toEqual([]);
    expect(closed.cleanedUp).toEqual([`Removed the worktree ${started.worktree} with the files git ignores in it: dist/`]);
    expect(existsSync(started.worktree)).toBe(false);
    expect(branches()).toEqual([FEATURE, "main"]);
  });

  test("files git does not ignore keep the worktree and the branch, naming the files and the command (#132)", async () => {
    writeSetting(store, HUMAN, "checks", ["echo built > app.tsbuildinfo"]);
    const started = startTask(["src/a"]);
    commitFile(started.worktree, "src/a/one.ts");

    const closed = await taskClose(store, WORKER, allDone(store, started.id), context());
    expect(store.getTask(started.id)).toMatchObject({ state: "done" });
    expect(closed.cleanupProblems).toHaveLength(1);
    expect(closed.cleanupProblems[0]).toContain(`the worktree ${started.worktree} and the branch ${started.branch} were kept: it holds files git does not ignore`);
    expect(closed.cleanupProblems[0]).toContain("app.tsbuildinfo");
    expect(closed.cleanupProblems[0]).toContain(`deletes those files for good, with: git -C ${project} worktree remove --force ${started.worktree} && git -C ${project} branch -D ${started.branch}`);
    expect(closed.cleanedUp).toEqual([]);
    expect(existsSync(path.join(started.worktree, "app.tsbuildinfo"))).toBe(true);
    expect(branches()).toContain(started.branch);

    // Once the project ignores the file, the next session start with no task open removes both.
    writeFileSync(path.join(git(project, "rev-parse", "--path-format=absolute", "--git-common-dir"), "info", "exclude"), "*.tsbuildinfo\n");
    expect(retryKeptCheckouts(store, project, store.listTasks("done"))).toEqual([`task ${started.id}: ${started.worktree} and ${started.branch}`]);
    expect(existsSync(started.worktree)).toBe(false);
    expect(branches()).toEqual([FEATURE, "main"]);
  });

  test("a close that keeps files a check left says a commit made in the worktree is not folded", async () => {
    writeSetting(store, HUMAN, "checks", ["echo built > app.tsbuildinfo"]);
    const started = startTask(["src/a"]);
    commitFile(started.worktree, "src/a/one.ts");

    const closed = await taskClose(store, WORKER, allDone(store, started.id), context());
    expect(closed.cleanupProblems[0]).not.toContain("Commit or ignore them");
    expect(closed.cleanupProblems[0]).toContain("Ignore them or remove them");
    expect(closed.cleanupProblems[0]).toContain(`A commit made in that worktree stays on the branch ${started.branch} and is not merged into the feature branch`);
  });

  test("a commit made in a done task's kept worktree keeps its branch and worktree at a session start with no task open", async () => {
    writeSetting(store, HUMAN, "checks", ["echo built > app.tsbuildinfo"]);
    const started = startTask(["src/a"]);
    const folded = commitFile(started.worktree, "src/a/one.ts");
    await taskClose(store, WORKER, allDone(store, started.id), context());
    const followUp = commitFile(started.worktree, "app.tsbuildinfo", "built\n");

    sessionStartContext(project, false);
    expect(existsSync(started.worktree)).toBe(true);
    expect(git(project, "branch", "--contains", followUp, "--format=%(refname:short)")).toBe(started.branch);

    const task = store.getTask(started.id)!;
    const cleanup = removeTaskCheckout(store, task, project, started.worktree, started.branch);
    expect(cleanup.problems).toEqual([
      `the worktree ${started.worktree} and the branch ${started.branch} were kept: the branch holds 1 commit past the task's commit ${folded}, not merged into the feature branch. ` +
        `Carry them into a task, or delete them for good, with any uncommitted changes and files in the worktree: git -C ${project} worktree remove --force ${started.worktree} && git -C ${project} branch -D ${started.branch}`,
    ]);
    expect(retryKeptCheckouts(store, project, store.listTasks("done"))).toEqual([]);
    expect(branches()).toContain(started.branch);
  });

  test("a done task whose branch holds nothing past its commit is still removed at the next session start", async () => {
    writeSetting(store, HUMAN, "checks", ["echo built > app.tsbuildinfo"]);
    const started = startTask(["src/a"]);
    commitFile(started.worktree, "src/a/one.ts");
    await taskClose(store, WORKER, allDone(store, started.id), context());
    rmSync(path.join(started.worktree, "app.tsbuildinfo"));

    sessionStartContext(project, false);
    expect(existsSync(started.worktree)).toBe(false);
    expect(branches()).toEqual([FEATURE, "main"]);
  });

  test("changes to tracked files keep the worktree and the branch, naming the files (#132)", async () => {
    writeSetting(store, HUMAN, "checks", ["echo changed >> README.md"]);
    const started = startTask(["src/a"]);
    commitFile(started.worktree, "src/a/one.ts");

    const closed = await taskClose(store, WORKER, allDone(store, started.id), context());
    expect(closed.cleanupProblems).toEqual([`the worktree ${started.worktree} and the branch ${started.branch} were kept: it has changes that are not committed: README.md`]);
    expect(existsSync(started.worktree)).toBe(true);
    // Retrying changes nothing while the change is there.
    expect(retryKeptCheckouts(store, project, store.listTasks("done"))).toEqual([]);
    expect(existsSync(started.worktree)).toBe(true);
  });

  test("an adopted host worktree goes with its branch, and a locked one goes at the next session start once unlocked (#132)", async () => {
    const started = startTask(["src/a"]);
    const host = path.join(project, ".claude", "worktrees", "agent-1");
    git(project, "worktree", "add", "-q", "-b", "worktree-agent-1", host, tip());
    expect(adoptWorktree(store, WORKER, project, started.id, host).adopted).toBe(true);
    commitFile(host, "src/a/one.ts");
    git(project, "worktree", "lock", host);

    const closed = await taskClose(store, WORKER, allDone(store, started.id), context());
    expect(closed.cleanupProblems[0]).toContain(`the worktree ${host} and the branch ${started.branch} were kept: the host locked the worktree`);
    expect(retryKeptCheckouts(store, project, store.listTasks("done"))).toEqual([]);

    git(project, "worktree", "unlock", host);
    expect(retryKeptCheckouts(store, project, store.listTasks("done"))).toEqual([`task ${started.id}: ${host} and ${started.branch}`]);
    expect(existsSync(host)).toBe(false);
    expect(branches()).toEqual([FEATURE, "main"]);
    expect(git(project, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
  });

  test("a session start with no task open retries the cleanup; with a task open it waits (#132)", async () => {
    const started = startTask(["src/a"]);
    commitFile(started.worktree, "src/a/one.ts");
    git(project, "worktree", "lock", started.worktree);
    await taskClose(store, WORKER, allDone(store, started.id), context());
    git(project, "worktree", "unlock", started.worktree);

    const other = startTask(["src/b"]);
    sessionStartContext(project, false);
    expect(existsSync(started.worktree)).toBe(true);

    const otherHead = git(other.worktree, "rev-parse", "HEAD");
    git(project, "worktree", "remove", other.worktree);
    // A done task records the commit it folded; a branch past it, or one with none recorded, is kept.
    store.updateTask(HUMAN, other.id, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: otherHead });
    sessionStartContext(project, false);
    expect(existsSync(started.worktree)).toBe(false);
    expect(branches()).toEqual([FEATURE, "main"]);
  });

  test("a docs task takes the same checks and fold, committed by the planner", async () => {
    const started = startTask(["docs"], { kind: "docs", checks: ["test -f docs/guide.md"] });
    const head = commitFile(started.worktree, "docs/guide.md");
    const closed = await taskClose(store, PLANNER, allDone(store, started.id), context());
    expect(tip()).toBe(head);
    expect(closed.checks.map((check) => check.command)).toEqual(["true", "test -f docs/guide.md"]);
    expect(store.getTask(started.id)).toMatchObject({ state: "done", kind: "docs", reviewMode: null, commitSha: head });
  });

  test("a task started before feature branches closes where it is, folding nothing", async () => {
    const worktree = path.join(scratch, "legacy");
    git(project, "worktree", "add", "-q", "-b", "tmb/legacy", worktree, "main");
    const base = git(worktree, "rev-parse", "HEAD");
    const id = store.appendTask(PLANNER, { issueId, title: "old", spec: "old", state: "in_progress", branch: "tmb/legacy", worktree, baseCommit: base });
    const head = commitFile(worktree, "old.txt");
    const before = tip();

    const closed = await taskClose(store, WORKER, allDone(store, id), context());
    expect(closed).toMatchObject({ fold: null, push: null, cleanupProblems: [] });
    expect(store.getTask(id)).toMatchObject({ state: "done", commitSha: head, reviewMode: null });
    expect(tip()).toBe(before);
    expect(existsSync(worktree)).toBe(true);
  });
});

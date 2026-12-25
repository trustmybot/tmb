// tmb never removes a branch or worktree it did not make, and runs no git in a repo it does no work in
// (trustmybot/tmb#551): every removal of a task's checkout goes through removeTaskCheckout, which
// leaves a migrated task's, or one in an exempt repo, as it is. Then the session start's sweep of
// folders under .tmb/worktrees that hold only the host's write marker (trustmybot/tmb#575).
// Runs against real git repositories in a temporary folder.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { featureStart, taskClose } from "../../../../../src/engine/tools/handlers/index.ts";
import { adoptWorktree } from "../../../../../src/engine/tools/handlers/adopt.ts";
import { moveFeature } from "../../../../../src/engine/tools/handlers/fold.ts";
import { removeTaskCheckout, sweepMarkerOnlyFolders, taskCheckoutBlocker } from "../../../../../src/engine/tools/handlers/fold-checkout-cleanup.ts";
import { sessionStartContext } from "../../../../../src/engine/hooks/session-start.ts";
import { PLUGIN_IMPORT, writeSetting } from "../../../../../src/engine/index.ts";
import { git } from "../../../../lib/git.ts";
import { gitRepo, OWN_IDENTITY } from "../../../../lib/project.ts";
import { HUMAN, PLANNER, WORKER, FEATURE, scratch, project, store, issueId, useFeatureProject, context, branches, startTask, commitFile, tip } from "./feature-branch-fixtures.ts";
import { allDone } from "../../../../lib/checklist.ts";
import { writeImport } from "../../../../lib/record-rows.ts";

setDefaultTimeout(30_000);

/** The folders a host writes into a worktree of its own accord, as an adapter lists them. */
const WRITE_MARKERS = [".claude/.cc-writes"];

useFeatureProject();

/** Records task `id` as migrated from the plugin, as a migration's imports row does. */
function markMigrated(id: string): void {
  writeImport(store, HUMAN, { source: PLUGIN_IMPORT, detail: { ids: { tasks: { "7": id } } } });
}

describe("closing a task whose checkout tmb leaves alone keeps its branch and worktree (trustmybot/tmb#551)", () => {
  beforeEach(() => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
  });

  test("task_close's fold of a migrated task folds it and keeps its branch and worktree", async () => {
    const started = startTask(["src/a"]);
    const head = commitFile(started.worktree, "src/a/one.ts");
    markMigrated(started.id);

    const closed = await taskClose(store, WORKER, allDone(store, started.id), context());
    expect(tip()).toBe(head);
    expect(store.getTask(started.id)).toMatchObject({ state: "done", commitSha: head });
    expect(closed.cleanupProblems).toEqual([]);
    expect(existsSync(started.worktree)).toBe(true);
    expect(branches()).toContain(started.branch);
  });

  test("finishing an earlier fold of a migrated task keeps its branch and worktree", async () => {
    const started = startTask(["src/a"]);
    const head = commitFile(started.worktree, "src/a/one.ts");
    moveFeature(project, FEATURE, tip(), head, "a fold that stopped before it recorded the close");
    markMigrated(started.id);

    const closed = await taskClose(store, WORKER, allDone(store, started.id), context());
    expect(closed.fold).toEqual({ feature: FEATURE, from: head, to: head, rebased: false });
    expect(store.getTask(started.id)).toMatchObject({ state: "done", commitSha: head });
    expect(existsSync(started.worktree)).toBe(true);
    expect(branches()).toContain(started.branch);
  });

  test("adoption leaves a migrated task's worktree and the host's as they are", () => {
    const started = startTask(["src/a"]);
    const host = path.join(project, ".claude", "worktrees", "agent-1");
    git(project, "worktree", "add", "-q", "-b", "worktree-agent-1", host, tip());
    markMigrated(started.id);

    const adoption = adoptWorktree(store, WORKER, project, started.id, host);
    expect(adoption).toEqual({ adopted: false, reason: expect.stringContaining(`task ${started.id} was migrated from the plugin`) });
    expect(adoption.reason).toContain("so no worktree was adopted");
    expect(store.getTask(started.id)!.worktree).toBe(started.worktree);
    expect(existsSync(started.worktree)).toBe(true);
    expect(git(host, "rev-parse", "--abbrev-ref", "HEAD")).toBe("worktree-agent-1");
    expect(branches()).toContain(started.branch);
  });
});

describe("removeTaskCheckout, the one way tmb removes a task's checkout", () => {
  /** A done task in the repo `repo` with a worktree and branch cut by hand. */
  function doneTask(repo: string | null) {
    const worktree = path.join(project, ".tmb", "worktrees", "by-hand");
    git(project, "worktree", "add", "-q", "-b", "tmb/by-hand", worktree);
    const id = store.appendTask(PLANNER, { issueId, title: "Done", repo, branch: "tmb/by-hand", worktree, state: "done" });
    return { task: store.getTask(id)!, worktree };
  }

  test("a task in an exempt repo keeps its branch and worktree, and the cleanup says why", () => {
    writeSetting(store, HUMAN, "repos", { api: { base_branch: "main", exempt: true } });
    const { task, worktree } = doneTask("api");
    const cleanup = removeTaskCheckout(store, task, project, worktree, task.branch);
    expect(cleanup).toEqual({ problems: [], dropped: [], leftAlone: "the repo api is exempt, so tmb does no work in it" });
    expect(existsSync(worktree)).toBe(true);
    expect(branches()).toContain("tmb/by-hand");
  });

  test("a migrated task keeps its branch and worktree; a task tmb made loses both", () => {
    const { task, worktree } = doneTask(null);
    markMigrated(task.id);
    expect(removeTaskCheckout(store, task, project, worktree, task.branch).leftAlone).toContain("was migrated from the plugin");
    expect(existsSync(worktree)).toBe(true);

    const other = store.getTask(store.appendTask(PLANNER, { issueId, title: "Made by tmb", branch: "tmb/by-hand", worktree, state: "done", commitSha: git(worktree, "rev-parse", "HEAD") }))!;
    expect(removeTaskCheckout(store, other, project, worktree, other.branch)).toEqual({ problems: [], dropped: [] });
    expect(existsSync(worktree)).toBe(false);
    expect(branches()).not.toContain("tmb/by-hand");
  });
});

describe("the forced removal tmb offers for a checkout it keeps", () => {
  /** A done task in a repo of a workspace folder that is no git repo, both paths with characters a shell reads. */
  function keptTask() {
    const repo = path.join(scratch, "it's a repo");
    gitRepo(repo, { "README.md": "hello\n" }, "main", OWN_IDENTITY);
    const worktree = path.join(scratch, "a worktree");
    git(repo, "worktree", "add", "-q", "-b", "tmb/kept", worktree);
    const id = store.appendTask(PLANNER, { issueId, title: "Done", branch: "tmb/kept", worktree, state: "done", commitSha: git(worktree, "rev-parse", "HEAD") });
    return { repo, worktree, task: store.getTask(id)! };
  }

  const cases: [string, (worktree: string) => void][] = [
    ["uncommitted changes", (worktree) => writeFileSync(path.join(worktree, "README.md"), "changed\n")],
    ["untracked files", (worktree) => writeFileSync(path.join(worktree, "notes.txt"), "wip\n")],
    ["commits past the fold", (worktree) => void commitFile(worktree, "late.txt")],
  ];
  for (const [what, leave] of cases) {
    test(`with ${what}, says the work is deleted for good, and its command removes both from a folder that is no git repo`, () => {
      const { repo, worktree, task } = keptTask();
      leave(worktree);
      const { settle } = taskCheckoutBlocker(store, task, repo, worktree, task.branch)!;
      expect(settle).toContain("for good");
      expect(removeTaskCheckout(store, task, repo, worktree, task.branch).problems[0]).toContain("were kept");

      const command = /git -C .* branch -D tmb\/kept/.exec(settle)![0];
      const ran = Bun.spawnSync(["sh", "-c", command], { cwd: scratch });
      expect(ran.stderr.toString()).not.toContain("fatal");
      expect(ran.exitCode).toBe(0);
      expect(existsSync(worktree)).toBe(false);
      expect(git(repo, "branch", "--list", "tmb/kept")).toBe("");
    });
  }

  /** Runs a printed command in the workspace folder, which is no git repo, and expects it to succeed. */
  function runPrinted(command: string): void {
    const ran = Bun.spawnSync(["sh", "-c", command], { cwd: scratch });
    expect(ran.stderr.toString()).not.toContain("fatal");
    expect(ran.exitCode).toBe(0);
  }

  test("with commits past the fold in a locked worktree, names the unlock first, and the commands in order remove both", () => {
    const { repo, worktree, task } = keptTask();
    commitFile(worktree, "late.txt");
    git(repo, "worktree", "lock", worktree);
    const { settle } = taskCheckoutBlocker(store, task, repo, worktree, task.branch)!;
    expect(removeTaskCheckout(store, task, repo, worktree, task.branch).problems[0]).toContain("worktree unlock");

    const [, unlock, remove] = /`(git -C .* worktree unlock .*)`, then .*?: (git -C .* branch -D tmb\/kept)$/.exec(settle)!;
    runPrinted(unlock!);
    runPrinted(remove!);
    expect(existsSync(worktree)).toBe(false);
    expect(git(repo, "branch", "--list", "tmb/kept")).toBe("");
  });

  for (const [what, late] of [["commits past the fold", true], ["no commit past the fold", false]] as const) {
    test(`with ${what} and the main folder as the worktree, says to switch branch first, and only the branch goes`, () => {
      const { repo, worktree, task: made } = keptTask();
      git(repo, "worktree", "remove", worktree);
      git(repo, "switch", "-q", "tmb/kept");
      if (late) commitFile(repo, "late.txt");
      const task = store.getTask(store.appendTask(PLANNER, { issueId, title: "In the main folder", branch: "tmb/kept", worktree: repo, state: "done", commitSha: made.commitSha }))!;
      const { settle } = taskCheckoutBlocker(store, task, repo, repo, task.branch)!;
      expect(settle).toContain(`switch the folder ${realpathSync(repo)} to another branch first, then delete`);
      expect(settle).not.toContain("worktree remove");

      git(repo, "switch", "-q", "main");
      runPrinted(/git -C .* branch -D tmb\/kept$/.exec(settle)![0]);
      expect(existsSync(repo)).toBe(true);
      expect(git(repo, "branch", "--list", "tmb/kept")).toBe("");
      expect(taskCheckoutBlocker(store, task, repo, repo, null)!.settle).not.toContain("switch the folder");
    });
  }

  test("with the task's worktree gone and its branch checked out in the main folder, says to switch branch first", () => {
    const { repo, worktree, task } = keptTask();
    git(repo, "worktree", "remove", worktree);
    git(repo, "switch", "-q", "tmb/kept");
    commitFile(repo, "late.txt");
    const { settle } = taskCheckoutBlocker(store, task, repo, worktree, task.branch)!;
    expect(settle).toContain(`switch the folder ${realpathSync(repo)} to another branch first, then delete`);
    git(repo, "switch", "-q", "main");
    runPrinted(/git -C .* branch -D tmb\/kept$/.exec(settle)![0]);
    expect(git(repo, "branch", "--list", "tmb/kept")).toBe("");
  });
});

describe("the sweep of folders that hold only the host's write marker (trustmybot/tmb#575)", () => {
  const HOST_WRITE_MARKER = WRITE_MARKERS[0]!;
  const worktrees = () => path.join(project, ".tmb", "worktrees");

  /** A folder under .tmb/worktrees with the host's marker, and the other files given. */
  function leftFolder(name: string, files: string[] = []): string {
    const folder = path.join(worktrees(), name);
    mkdirSync(path.join(folder, HOST_WRITE_MARKER, "nested"), { recursive: true });
    writeFileSync(path.join(folder, HOST_WRITE_MARKER, "nested", "w1"), "");
    mkdirSync(path.join(folder, "src", "empty"), { recursive: true });
    for (const file of files) {
      mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
      writeFileSync(path.join(folder, file), "work\n");
    }
    return folder;
  }

  test("a folder git does not list, of no open task, holding only the marker goes at a session start; one with any other file stays", () => {
    const markerOnly = leftFolder("gone1");
    const withFile = leftFolder("gone2", ["notes.txt"]);
    const withHostFile = leftFolder("gone3", [".claude/settings.json"]);
    sessionStartContext(project, false, undefined, undefined, null, undefined, { withRole: true, writeMarkers: WRITE_MARKERS });
    expect(existsSync(markerOnly)).toBe(false);
    expect(existsSync(withFile)).toBe(true);
    expect(existsSync(withHostFile)).toBe(true);
  });

  test("a folder with a link in it stays, and so does a worktree git lists or an open task's", () => {
    const linked = leftFolder("linked");
    symlinkSync(project, path.join(linked, "node_modules"));
    const listed = path.join(worktrees(), "listed");
    git(project, "worktree", "add", "-q", "-b", "tmb/listed", listed);
    const open = leftFolder("open");
    store.appendTask(PLANNER, { issueId, title: "Open", branch: "tmb/open", worktree: open });

    expect(sweepMarkerOnlyFolders(store, project, [project], WRITE_MARKERS)).toEqual([]);
    expect(existsSync(linked)).toBe(true);
    expect(existsSync(listed)).toBe(true);
    expect(existsSync(open)).toBe(true);
  });

  test("an empty folder, with no marker, is not swept; a marker-only folder is, and the sweep names it", () => {
    const empty = path.join(worktrees(), "empty");
    mkdirSync(empty, { recursive: true });
    const markerOnly = leftFolder("gone");
    expect(sweepMarkerOnlyFolders(store, project, [project], WRITE_MARKERS)).toEqual([markerOnly]);
    expect(existsSync(empty)).toBe(true);
  });

  test("with no host markers nothing is swept", () => {
    const markerOnly = leftFolder("gone");
    expect(sweepMarkerOnlyFolders(store, project, [project], [])).toEqual([]);
    expect(existsSync(markerOnly)).toBe(true);
  });

  test("with no worktrees folder the sweep does nothing", () => {
    expect(sweepMarkerOnlyFolders(store, project, [project], WRITE_MARKERS)).toEqual([]);
  });
});

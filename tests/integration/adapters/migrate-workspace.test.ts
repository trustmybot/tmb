// A multi-repo plugin project goes into one workspace record (trustmybot/tmb#193): `tmb migrate`
// run in a workspace copies each plugin repo into the workspace repo of its name or the one
// --into names, and leaves a migrated task's branch and worktree to the Human.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { workspaceRepos } from "../../../src/engine/workspace/repos.ts";
import { sessionStartContext } from "../../../src/engine/hooks/session-start.ts";
import { readProjectSettings } from "../../../src/engine/workspace/config-file.ts";
import { writeSettings } from "../../lib/config.ts";
import { tmbProcesses } from "../../lib/tmb-processes.ts";
import { pluginFixtures } from "./migrate-plugin.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const t = tmbProcesses("tmb-migrate-workspace-");
const { pluginWorkspace, openRecord } = pluginFixtures(t);

afterAll(() => t.cleanup());

// trustmybot/tmb#193: a multi-repo plugin project goes into one workspace record.
describe("a multi-repo plugin project into a workspace", () => {
  /** A workspace (not a git work tree) holding a git repo per name, set up by tmb init, over the plugin database. */
  function workspaceOver(repoNames: string[], options: { repoless?: boolean } = {}): { workspace: string } {
    const plugin = pluginWorkspace();
    if (options.repoless) {
      const db = new Database(plugin.dbPath);
      db.exec(`INSERT INTO issues (id, objective, description, status, created_at, updated_at, repo) VALUES
        (4, 'Shared docs', 'For every repo.', 'open', '2026-01-05T10:00:00.000Z', '2026-01-05T10:00:00.000Z', NULL)`);
      db.close();
    }
    for (const name of repoNames) {
      const repo = path.join(plugin.workspace, name);
      mkdirSync(repo);
      t.git(repo, "init", "-q", "-b", "main");
      writeFileSync(path.join(repo, "README.md"), name);
      t.git(repo, "add", ".");
      t.git(repo, "commit", "-q", "-m", "first");
    }
    t.tmb(["init"], plugin.workspace);
    return { workspace: plugin.workspace };
  }

  function tasksByRepo(workspace: string): Record<string, string[]> {
    const store = openRecord(workspace);
    try {
      const byRepo: Record<string, string[]> = {};
      for (const task of store.listTasks()) (byRepo[task.repo ?? "."] ??= []).push(task.branch ?? "");
      for (const branches of Object.values(byRepo)) branches.sort();
      return byRepo;
    } finally {
      store.close();
    }
  }

  test("with no --repo, every plugin repo of the same name is copied in one run, each task naming its repo", () => {
    const { workspace } = workspaceOver(["app", "other"], { repoless: true });
    const output = t.tmb(["migrate"], workspace);
    expect(output).toContain("(repo app)");
    expect(output).toContain("(repo other)");
    expect(tasksByRepo(workspace)).toEqual({ app: ["docs/dark-mode", "feat/dark-mode", "perf/search"], other: ["other/x"] });
    // The plugin's issue of no repo is copied once.
    const titles = t.tmbJson<{ issues: { title: string }[] }>(["issue", "list", "--state", "all"], workspace).issues.map((issue) => issue.title);
    expect(titles.filter((title) => title === "Shared docs")).toHaveLength(1);
    expect(titles).toHaveLength(4);

    // A re-run copies nothing twice.
    const again = t.run(["migrate"], workspace);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("app: already migrated into this record");
    const named = t.run(["migrate", "--repo", "app"], workspace);
    expect(named.status).toBe(1);
    expect(named.stderr).toContain("the plugin's repo app is already migrated into this record");
  });

  test("one repo at a time: a second repo is no longer refused, and shared issues come only with the first", () => {
    const { workspace } = workspaceOver(["app", "other"], { repoless: true });
    expect(t.tmb(["migrate", "--repo", "app"], workspace)).toContain("3 issues");
    const second = t.tmb(["migrate"], workspace);
    expect(second).toContain("(repo other)");
    expect(second).toContain("1 issues, 1 notes and decisions, 1 tasks");
    expect(second).toContain("Not copied: the plugin's repo app: already migrated into this record.");
    expect(t.tmbJson<{ issues: unknown[] }>(["issue", "list", "--state", "all"], workspace).issues).toHaveLength(4);
  });

  test("a plugin repo with no workspace repo of its name is named with the flag that maps it, and --into maps it", () => {
    const { workspace } = workspaceOver(["web", "other"]);
    mkdirSync(path.join(workspace, "notes"));
    t.tmb(["init"], workspace);
    const first = t.tmb(["migrate"], workspace);
    expect(first).toContain("(repo other)");
    expect(first).toContain("Not copied: the plugin's repo app: the workspace has no repo of that name; map it with --repo app --into <workspace repo>.");

    // No fallback: --repo alone does not guess.
    const unmapped = t.run(["migrate", "--repo", "app"], workspace);
    expect(unmapped.status).toBe(1);
    expect(unmapped.stderr).toContain("name where its rows go with --repo app --into <workspace repo>");
    expect(unmapped.stderr).toContain("the plugin's repos are app, other; the workspace's are notes, other, web");

    const folder = t.run(["migrate", "--repo", "app", "--into", "notes"], workspace);
    expect(folder.status).toBe(1);
    expect(folder.stderr).toContain("notes is a folder that is not a repo");

    expect(t.tmb(["migrate", "--repo", "app", "--into", "web"], workspace)).toContain("(repo app, into web)");
    expect(tasksByRepo(workspace)).toEqual({ web: ["docs/dark-mode", "feat/dark-mode", "perf/search"], other: ["other/x"] });
  });

  /** Marks the repo exempt in the workspace's config file, as the Human would, keeping its other settings. */
  function makeExempt(workspace: string, name: string): void {
    const repos = readProjectSettings(workspace).repos ?? {};
    writeSettings(workspace, { repos: { ...repos, [name]: { ...repos[name], exempt: true } } });
  }

  /** Whether the workspace's settings still hold the repo as exempt. */
  function isExempt(workspace: string, name: string): boolean {
    const store = openRecord(workspace);
    try {
      return workspaceRepos(store)?.[name]?.exempt === true;
    } finally {
      store.close();
    }
  }

  test("an exempt repo named with --repo takes its plugin repo's history and stays exempt", () => {
    const { workspace } = workspaceOver(["app", "other"]);
    makeExempt(workspace, "app");
    const before = t.run(["doctor"], workspace).stdout;
    expect(before).toContain("migrate --repo app");

    const migrated = t.run(["migrate", "--repo", "app"], workspace);
    expect(migrated.status).toBe(0);
    expect(migrated.stdout).toContain("(repo app)");
    expect(migrated.stdout).toContain("2 issues, 2 notes and decisions, 3 tasks, 2 reviews, 1 check runs, 2 agent runs");
    expect(tasksByRepo(workspace)).toEqual({ app: ["docs/dark-mode", "feat/dark-mode", "perf/search"] });
    expect(isExempt(workspace, "app")).toBe(true);

    // doctor no longer offers the migrate that is done.
    expect(t.run(["doctor"], workspace).stdout).not.toContain("migrate --repo app");

    const again = t.run(["migrate", "--repo", "app"], workspace);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("the plugin's repo app is already migrated into this record");
  });

  test("with no --repo, an exempt repo of the same name is copied and not listed as left out", () => {
    const { workspace } = workspaceOver(["app", "other"]);
    makeExempt(workspace, "app");
    const output = t.tmb(["migrate"], workspace);
    expect(output).toContain("(repo app)");
    expect(output).toContain("(repo other)");
    expect(output).not.toContain("Not copied");
    expect(tasksByRepo(workspace)).toEqual({ app: ["docs/dark-mode", "feat/dark-mode", "perf/search"], other: ["other/x"] });
    expect(isExempt(workspace, "app")).toBe(true);
  });

  test("an exempt repo takes another plugin repo's history with --into", () => {
    const { workspace } = workspaceOver(["web", "other"]);
    makeExempt(workspace, "web");
    expect(t.tmb(["migrate", "--repo", "app", "--into", "web"], workspace)).toContain("(repo app, into web)");
    expect(tasksByRepo(workspace)).toEqual({ web: ["docs/dark-mode", "feat/dark-mode", "perf/search"] });
    expect(isExempt(workspace, "web")).toBe(true);
  });

  /**
   * A linked worktree of `repo` on a new branch that holds one commit the base branch does not, and
   * the plugin task of that branch given the worktree and `status`, as the plugin left a task's work.
   */
  function pluginCheckout(workspace: string, repo: string, pluginTask: number, branch: string, status: string): { worktree: string; commit: string } {
    const repoDir = path.join(workspace, repo);
    const worktree = path.join(workspace, ".claude", "worktrees", branch.replace("/", "-"));
    t.git(repoDir, "worktree", "add", "-q", "-b", branch, worktree, "main");
    writeFileSync(path.join(worktree, "work.md"), `the work of ${branch}`);
    t.git(worktree, "add", ".");
    t.git(worktree, "commit", "-q", "-m", `work on ${branch}`);
    const db = new Database(path.join(workspace, ".claude", "tmb", "trajectory.db"));
    db.query("UPDATE tasks SET worktree_path = ?, status = ? WHERE id = ?").run(worktree, status, pluginTask);
    db.close();
    return { worktree, commit: t.git(worktree, "rev-parse", "HEAD") };
  }

  /** Whether the branch still holds the commit, unmerged, and git still lists its worktree with the work in it. */
  function checkoutIntact(repoDir: string, branch: string, checkout: { worktree: string; commit: string }): boolean {
    const branchAt = t.git(repoDir, "for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`);
    const listed = t.git(repoDir, "worktree", "list", "--porcelain").split("\n").includes(`worktree ${checkout.worktree}`);
    return branchAt === checkout.commit && listed && existsSync(path.join(checkout.worktree, "work.md"));
  }

  function taskOfBranch(workspace: string, branch: string) {
    const store = openRecord(workspace);
    try {
      return store.listTasks().find((task) => task.branch === branch)!;
    } finally {
      store.close();
    }
  }

  // A migrated task is history: tmb did not make its branch or its worktree, so it never removes them.
  for (const exempt of [true, false]) {
    test(`a session start with no task open leaves a migrated closed task's unmerged branch and worktree in ${exempt ? "an exempt" : "a managed"} repo`, () => {
      const { workspace } = workspaceOver(["app", "other"]);
      const repoDir = path.join(workspace, "app");
      // The plugin's escalated and failed tasks are closed in the record, so no task is open after the migration.
      const escalated = pluginCheckout(workspace, "app", 11, "docs/dark-mode", "escalated");
      const failed = pluginCheckout(workspace, "app", 12, "perf/search", "failed");
      if (exempt) makeExempt(workspace, "app");
      t.tmb(["migrate", "--repo", "app"], workspace);
      expect(isExempt(workspace, "app")).toBe(exempt);

      // The copied task still shows its branch and its worktree, as history.
      const task = taskOfBranch(workspace, "docs/dark-mode");
      expect(task).toMatchObject({ state: "done", repo: "app", branch: "docs/dark-mode", worktree: escalated.worktree });
      const store = openRecord(workspace);
      try {
        expect(store.listTasks("in_progress")).toEqual([]);
      } finally {
        store.close();
      }

      sessionStartContext(workspace, false);

      expect(checkoutIntact(repoDir, "docs/dark-mode", escalated)).toBe(true);
      expect(checkoutIntact(repoDir, "perf/search", failed)).toBe(true);
      expect(t.git(repoDir, "status", "--porcelain")).toBe("");
      // doctor does not offer to remove them either.
      const doctor = t.run(["doctor"], workspace).stdout;
      expect(doctor).not.toContain(escalated.worktree);
      expect(doctor).not.toContain("the branch docs/dark-mode");
      expect(taskOfBranch(workspace, "docs/dark-mode")).toMatchObject({ branch: "docs/dark-mode", worktree: escalated.worktree });
    });
  }

  for (const exempt of [true, false]) {
    test(`task_abandon on a migrated open task in ${exempt ? "an exempt" : "a managed"} repo ends it in the record and leaves its worktree and branch`, () => {
      const { workspace } = workspaceOver(["app", "other"]);
      const repoDir = path.join(workspace, "app");
      const running = pluginCheckout(workspace, "app", 12, "perf/search", "running");
      if (exempt) makeExempt(workspace, "app");
      t.tmb(["migrate", "--repo", "app"], workspace);
      const task = taskOfBranch(workspace, "perf/search");
      expect(task).toMatchObject({ state: "in_progress", worktree: running.worktree });

      const dropped = t.tool(workspace, "task_abandon", { id: task.id, reason: "nobody will finish it" });
      expect(dropped.leftAlone).toBe(`task ${task.id} was migrated from the plugin, so tmb did not make its branch or its worktree and leaves them as they are`);
      expect(dropped).toMatchObject({ cleanupProblems: [], cleanedUp: [], keptBranch: null });
      expect(dropped.brief).toMatchObject({ state: "abandoned", abandonReason: "nobody will finish it", branch: "perf/search", worktree: running.worktree });
      expect(checkoutIntact(repoDir, "perf/search", running)).toBe(true);

      // With no task open now, a session start leaves the dropped task's checkout too.
      sessionStartContext(workspace, false);
      expect(checkoutIntact(repoDir, "perf/search", running)).toBe(true);
    });
  }

  test("a folder that is not a repo is refused as a target, and left out with no --repo", () => {
    const { workspace } = workspaceOver(["other"]);
    mkdirSync(path.join(workspace, "app"));
    t.tmb(["init"], workspace);
    const named = t.run(["migrate", "--repo", "app"], workspace);
    expect(named.status).toBe(1);
    expect(named.stderr).toContain("the plugin's repo app cannot go to app: app is a folder that is not a repo, so tmb does no work in it");
    const output = t.tmb(["migrate"], workspace);
    expect(output).toContain("Not copied: the plugin's repo app: app is a folder that is not a repo, so tmb does no work in it; map it with --repo app --into <workspace repo>.");
    expect(tasksByRepo(workspace)).toEqual({ other: ["other/x"] });
  });

  test("--into is refused in a single-repo project", () => {
    const plugin = pluginWorkspace();
    const project = path.join(plugin.workspace, "app");
    mkdirSync(project);
    t.git(project, "init", "-q", "-b", "main");
    t.tmb(["init"], project);
    const refused = t.run(["migrate", "--repo", "app", "--into", "web"], project);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("--into names a workspace repo, and this project is a single repo");
  });
});

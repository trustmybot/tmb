// A workspace (trustmybot/tmb#163): a folder that is not a git work tree, holding two repos that
// share one record. init registers both, gates both and indexes both; settings, a project folder
// with no repo yet, and the one rule for where the record is.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { graphDbPath } from "../../../../src/engine/graph/database/db.ts";
import { settingsSet } from "../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore, readSettings, removePushGates } from "../../../../src/engine/index.ts";
import { resolveRepo, scanWorkspace } from "../../../../src/engine/workspace/repos.ts";
import { runInit, runOnboard } from "../../../../src/cli/commands/setup.ts";
import { SRC } from "../../../lib/paths.ts";
import { git } from "../../../lib/git.ts";
import { a, b, hookOf, makeRepo, PLANNER, refusal, scratch, setUpEachTest, setupOptions, withStore, workspace } from "./workspace-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
let output: string[];
setUpEachTest({
  get output() {
    return output;
  },
  set output(value) {
    output = value;
  },
});

describe("init in a workspace", () => {
  test("finds both repos with their own base branches, gates and indexes each, and skips a linked worktree", () => {
    expect(scanWorkspace(workspace)).toEqual({ repos: ["a", "b"], folders: ["notes"] });
    expect(output).toContain("  Recorded folder notes: it is not a repo, so tmb does no work in it.");
    expect(existsSync(path.join(workspace, ".git"))).toBe(false);
    expect(existsSync(path.join(workspace, "notes", ".git"))).toBe(false);
    expect(existsSync(graphDbPath(workspace, "notes"))).toBe(false);
    expect(output).toContain("  Added repo a: base branch dev, from origin's default branch.");
    expect(output).toContain("  Added repo b: base branch main, from origin's default branch.");
    for (const repo of ["a", "b"]) {
      expect(readFileSync(hookOf(repo), "utf8")).toContain("# tmb: the push gate.");
      expect(statSync(hookOf(repo)).mode & 0o111).not.toBe(0);
      expect(existsSync(graphDbPath(workspace, repo))).toBe(true);
    }
    expect(output.some((line) => line.startsWith("Indexed the code graph of a from dev"))).toBe(true);
    expect(output.some((line) => line.startsWith("Indexed the code graph of b from main"))).toBe(true);
    expect(existsSync(graphDbPath(workspace))).toBe(false);
  });

  test("init again keeps each repo's policy, adds a new repo and drops a gone one", async () => {
    makeRepo("tools/c", "trunk");
    rmSync(b, { recursive: true, force: true });
    output = [];
    await runInit(setupOptions());
    const repos = withStore((store) => readSettings(store).repos);
    expect(repos).toEqual({ a: { base_branch: "dev", checks: ["touch checked-in-a"] }, notes: { git: false }, "tools/c": { base_branch: "trunk", checks: [] } });
    expect(output).toContain("  notes (not a repo)");
    expect(output).toContain("  Added repo tools/c: base branch trunk, from origin's default branch.");
    expect(output).toContain("  Dropped repo b: it is no longer a repo in this folder.");
    expect(existsSync(path.join(workspace, "tools", "c", ".git", "hooks", "pre-push"))).toBe(true);
  });

  test("tmb remove deletes the hook from every registered repo", () => {
    removePushGates(workspace);
    expect(existsSync(hookOf("a"))).toBe(false);
    expect(existsSync(hookOf("b"))).toBe(false);
  });

  test("onboard sets one repo by --repo, and refuses --base without one", async () => {
    await expect(runOnboard(setupOptions({ base: "release" }))).rejects.toThrow("name the one --base, --check, --shared-folder or --exempt sets with --repo");
    await runOnboard(setupOptions({ repo: "b", base: "release", checks: ["true"] }));
    expect(withStore((store) => readSettings(store).repos)).toEqual({
      a: { base_branch: "dev", checks: ["touch checked-in-a"] },
      b: { base_branch: "release", checks: ["true"] },
      notes: { git: false },
    });
    await expect(runOnboard(setupOptions({ repo: "notes", base: "main" }))).rejects.toThrow("the folder notes is not a repo");
    await runOnboard(setupOptions({ repo: "b", exempt: true }));
    expect(withStore((store) => readSettings(store).repos?.b?.exempt)).toBe(true);
  });
});

describe("settings in a workspace", () => {
  test("settings_set takes repos for a registered repo, and refuses base_branch and checks", () => {
    withStore((store) => {
      const context = { projectDir: workspace };
      expect(refusal(() => settingsSet(store, PLANNER, { base_branch: "dev" }, context)).message).toContain("set base_branch for a repo through repos");
      expect(refusal(() => settingsSet(store, PLANNER, { repos: { zz: { base_branch: "x" } } }, context)).code).toBe("not_found");
      const set = settingsSet(store, PLANNER, { repos: { b: { base_branch: "main", checks: ["true"] } } }, context);
      expect(set.changed).toEqual(["repos"]);
      expect(set.settings.repos).toEqual({ a: { base_branch: "dev", checks: ["touch checked-in-a"] }, b: { base_branch: "main", checks: ["true"] }, notes: { git: false } });
      expect(refusal(() => settingsSet(store, PLANNER, { repos: { notes: { base_branch: "main" } } }, context)).message).toContain("the folder notes is not a repo");
      expect(set.empty).toEqual(["review_mode"]);
    });
  });
});

describe("a project folder with no repo yet", () => {
  test("init runs git init in a folder that holds no repo, and the project is one repo, named .", async () => {
    const empty = path.join(scratch, "empty");
    mkdirSync(path.join(empty, "material"), { recursive: true });
    output = [];
    await runInit({ ...setupOptions(), projectDir: empty });
    expect(output).toContain("This folder held no git repo, so tmb ran git init in it: it is a project of one repo.");
    expect(statSync(path.join(empty, ".git")).isDirectory()).toBe(true);
    expect(existsSync(path.join(empty, ".git", "hooks", "pre-push"))).toBe(true);
    const opened = openProjectStore(empty, { create: false });
    if (!opened.ok) throw opened.error;
    try {
      expect(readSettings(opened.store).repos).toBeNull();
      expect(resolveRepo(opened.store, empty, undefined)).toMatchObject({ name: null, dir: empty });
      expect(resolveRepo(opened.store, empty, ".")).toMatchObject({ name: null, dir: empty });
      expect(refusal(() => resolveRepo(opened.store, empty, "zz")).message).toContain("its one repo is ., the project folder");
    } finally {
      opened.store.close();
    }
  });

  test("init goes on without git when git init cannot run", async () => {
    const empty = path.join(scratch, "no-git");
    mkdirSync(empty);
    output = [];
    const pathBefore = process.env.PATH;
    process.env.PATH = path.join(scratch, "nowhere");
    try {
      await runInit({ ...setupOptions(), projectDir: empty });
    } finally {
      process.env.PATH = pathBefore;
    }
    expect(output.some((line) => line.startsWith("This folder holds no git repo, and git init could not run in it"))).toBe(true);
    expect(existsSync(path.join(empty, ".git"))).toBe(false);
  });

  test("init never runs git init in a folder that holds a repo", () => {
    // The workspace's init above found repos a and b, so it wired them and left the folder as it was.
    expect(existsSync(path.join(workspace, ".git"))).toBe(false);
    expect(output.some((line) => line.includes("ran git init"))).toBe(false);
  });
});

describe("one rule for where the record is", () => {
  test("no module but project.ts names the record's file", () => {
    const src = SRC;
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(file);
        else if (/\.tsx?$/.test(entry.name) && readFileSync(file, "utf8").includes("trajectory.db")) offenders.push(path.relative(src, file).split(path.sep).join("/"));
      }
    };
    walk(src);
    // migrate-plugin/plugin-db.ts names the plugin's own database, which is not tmb's record; the dashboard's help
    // copy names the file to the Human and opens nothing.
    expect(offenders.sort()).toEqual(["adapters/claude-code/migrate-plugin/plugin-db.ts", "dashboard/web/shared/help-copy.ts", "engine/workspace/project.ts"]);
  });
});

// tmb init run again in a workspace knows a renamed or moved repo folder by its root commit: the repo keeps its
// `repos` row, and so every record that names it by id, the row's path follows the new name and its stored
// policy moves with it. Each repo row takes its folder's root commit once the folder has one.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { graphDbPath } from "../../../src/engine/graph/index.ts";
import { openProjectStore, projectDbPath, readSettings, removePushGates, rootCommit, type Store, writeSetting } from "../../../src/engine/index.ts";
import { runInit, type SetupFlags } from "../../../src/cli/commands/setup.ts";
import { resolveRepo, scanWorkspace } from "../../../src/engine/workspace/repos.ts";
import { HUMAN } from "../../../src/cli/program/index.ts";
import { writeSettings } from "../../lib/config.ts";
import { git } from "../../lib/git.ts";
import { TMB_COMMAND } from "../../lib/paths.ts";
import { HOST, makeWorkspaceRepo } from "../../lib/workspace.ts";
import { init, output, project, settings, setUpEachTest } from "./setup-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

/** Makes a repo with one empty commit in the workspace folder `name`, and returns its root commit. */
function makeRepo(name: string, message = `first commit of ${name}`): string {
  const dir = path.join(project, name);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "--quiet", "--initial-branch=main");
  git(dir, "commit", "--quiet", "--allow-empty", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

/** Clones the workspace repo `from` into `to`: a second clone, with the same root commit. */
function cloneRepo(from: string, to: string): void {
  git(project, "clone", "--quiet", path.join(project, from), path.join(project, to));
}

function withStore<T>(read: (store: Store) => T): T {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return read(opened.store);
  } finally {
    opened.store.close();
  }
}

/** Runs init again and returns only the lines that run printed. */
async function initAgain(): Promise<string[]> {
  output.length = 0;
  await init();
  return output;
}

describe("rootCommit", () => {
  test("names the one root commit, null with no commit, and the smallest sha of several roots", () => {
    const root = makeRepo("one");
    expect(rootCommit(path.join(project, "one"))).toBe(root);

    const empty = path.join(project, "empty");
    mkdirSync(empty);
    git(empty, "init", "--quiet", "--initial-branch=main");
    expect(rootCommit(empty)).toBeNull();
    expect(rootCommit(project)).toBeNull();

    const dir = path.join(project, "one");
    git(dir, "checkout", "--quiet", "--orphan", "other");
    git(dir, "commit", "--quiet", "--allow-empty", "-m", "a second root");
    const second = git(dir, "rev-parse", "HEAD");
    git(dir, "merge", "--quiet", "--allow-unrelated-histories", "-m", "join", "main");
    expect(rootCommit(dir)).toBe([root, second].sort()[0]!);
  });
});

describe("tmb init run again in a workspace with a renamed repo folder", () => {
  test("keeps the repo's row and its records, moves the path and the stored policy to the new name, and says so", async () => {
    const root = makeRepo("app");
    makeRepo("lib");
    await init();
    writeSettings(project, { repos: { ...settings().repos!, app: { base_branch: "main", checks: ["make check"], branching_strategy: "github-flow" } } });
    const { appId, issue } = withStore((store) => {
      const appId = store.findRepo("app")!;
      return { appId, issue: store.createIssue(HUMAN, { title: "an issue of app", repoId: appId }) };
    });
    expect(withStore((store) => store.repoRootCommit("app"))).toBe(root);

    renameSync(path.join(project, "app"), path.join(project, "web"));
    const said = await initAgain();

    expect(said).toContain(`  Renamed repo app to web: the same first commit ${root.slice(0, 7)}.`);
    expect(said.join("\n")).not.toContain("Dropped repo app");
    expect(said.join("\n")).not.toContain("Added repo web");
    const repos = settings().repos!;
    expect(repos.web).toEqual({ base_branch: "main", checks: ["make check"], branching_strategy: "github-flow" });
    expect(repos.app).toBeUndefined();
    withStore((store) => {
      expect(store.findRepo("web")).toBe(appId);
      expect(store.findRepo("app")).toBeNull();
      expect(store.getIssue(issue)!.repoId).toBe(appId);
      expect(store.repoRootCommit("web")).toBe(root);
    });
  });

  test("a folder moved one level down is the same repo too", async () => {
    const root = makeRepo("app");
    await init();
    const appId = withStore((store) => store.findRepo("app"));
    mkdirSync(path.join(project, "services"));
    renameSync(path.join(project, "app"), path.join(project, "services", "app"));
    const said = await initAgain();
    expect(said).toContain(`  Renamed repo app to services/app: the same first commit ${root.slice(0, 7)}.`);
    expect(withStore((store) => store.findRepo("services/app"))).toBe(appId);
  });
});

describe("tmb init run again in a workspace adds a new folder as a new repo, as before", () => {
  test("when it is a second clone of a repo still there under its own name", async () => {
    makeRepo("app");
    await init();
    const appId = withStore((store) => store.findRepo("app"));
    cloneRepo("app", "app-copy");
    const said = await initAgain();
    expect(said.some((line) => line.startsWith("  Added repo app-copy:"))).toBe(true);
    expect(said.join("\n")).not.toContain("Renamed repo");
    withStore((store) => {
      expect(store.findRepo("app")).toBe(appId);
      expect(store.findRepo("app-copy")).not.toBe(appId);
      expect(store.findRepo("app-copy")).not.toBeNull();
    });
    expect(Object.keys(settings().repos!).sort()).toEqual(["app", "app-copy"]);
  });

  test("when its root commit matches no gone repo", async () => {
    makeRepo("app");
    makeRepo("lib");
    await init();
    const libId = withStore((store) => store.findRepo("lib"));
    rmSync(path.join(project, "lib"), { recursive: true, force: true });
    makeRepo("other", "another project");
    const said = await initAgain();
    expect(said).toContain("  Dropped repo lib: it is no longer a repo in this folder.");
    expect(said.some((line) => line.startsWith("  Added repo other:"))).toBe(true);
    expect(said.join("\n")).not.toContain("Renamed repo");
    withStore((store) => {
      expect(store.findRepo("lib")).toBe(libId);
      expect(store.findRepo("other")).not.toBe(libId);
    });
  });

  test("when it matches several gone repos: says which matched and picks none", async () => {
    const root = makeRepo("app");
    cloneRepo("app", "app2");
    await init();
    const ids = withStore((store) => [store.findRepo("app"), store.findRepo("app2")]);
    renameSync(path.join(project, "app"), path.join(project, "app3"));
    rmSync(path.join(project, "app2"), { recursive: true, force: true });
    const said = await initAgain();
    expect(said).toContain(`  Did not rename a repo to app3: the gone repos app and app2 all have its first commit ${root.slice(0, 7)}, so tmb picked none.`);
    expect(said.some((line) => line.startsWith("  Added repo app3:"))).toBe(true);
    expect(said).toContain("  Dropped repo app: it is no longer a repo in this folder.");
    expect(said).toContain("  Dropped repo app2: it is no longer a repo in this folder.");
    withStore((store) => {
      expect([store.findRepo("app"), store.findRepo("app2")]).toEqual(ids);
      expect(ids).not.toContain(store.findRepo("app3"));
    });
  });
});

describe("a repo row with no root commit takes it once its folder has a commit", () => {
  test("a workspace repo made with no commit", async () => {
    const dir = path.join(project, "fresh");
    mkdirSync(dir);
    git(dir, "init", "--quiet", "--initial-branch=main");
    await init();
    expect(withStore((store) => store.repoRootCommit("fresh"))).toBeNull();
    git(dir, "commit", "--quiet", "--allow-empty", "-m", "first");
    await initAgain();
    expect(withStore((store) => store.repoRootCommit("fresh"))).toBe(git(dir, "rev-parse", "HEAD"));
  });

  test("the project folder's `.` row in a single-repo project", async () => {
    git(project, "init", "--quiet", "--initial-branch=main");
    await init();
    const folderId = withStore((store) => store.findRepo(null));
    expect(withStore((store) => store.repoRootCommit(null))).toBeNull();
    git(project, "commit", "--quiet", "--allow-empty", "-m", "first");
    await initAgain();
    withStore((store) => {
      expect(store.findRepo(null)).toBe(folderId);
      expect(store.repoRootCommit(null)).toBe(git(project, "rev-parse", "HEAD"));
    });
  });
});

// Init in a workspace of two repos with origins, and in a folder with no repo yet (trustmybot/tmb#163).
describe("init, on the disk", () => {
  let scratch: string;
  let workspace: string;
  let output: string[];

  /** The hooks init writes run this checkout's tmb, so a push in a test goes through the real gate. */
  const workspaceOptions = (flags: SetupFlags = {}) => ({ projectDir: workspace, tmbCommand: TMB_COMMAND, adapters: [HOST], supportedHostIds: ["a"], flags, out: (line: string) => output.push(line) });
  const hookOf = (repo: string) => path.join(workspace, repo, ".git", "hooks", "pre-push");

  function withWorkspaceStore<T>(use: (store: Store) => T): T {
    const opened = openProjectStore(workspace, { create: false });
    if (!opened.ok) throw opened.error;
    try {
      return use(opened.store);
    } finally {
      opened.store.close();
    }
  }

  function refusal(call: () => unknown): Error {
    try {
      call();
    } catch (error) {
      return error as Error;
    }
    throw new Error("expected a refusal, but the call succeeded");
  }

  beforeEach(async () => {
    scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-workspace-")));
    workspace = path.join(scratch, "workspace");
    mkdirSync(workspace);
    output = [];
    const a = makeWorkspaceRepo(scratch, workspace, "a", "dev");
    makeWorkspaceRepo(scratch, workspace, "b", "main");
    // A linked worktree in the workspace has a .git file, never a repo of its own.
    git(a, "worktree", "add", "-q", "-b", "side", path.join(workspace, "a-side"));
    // A folder that is no repo, such as test material, is recorded and left alone.
    mkdirSync(path.join(workspace, "notes", "deep"), { recursive: true });
    writeFileSync(path.join(workspace, "notes", "deep", "data.txt"), "data\n");
    await runInit(workspaceOptions());
    // Each repo's own checks, so init run again has a policy of each to keep.
    withWorkspaceStore((store) => writeSetting(store, HUMAN, "repos", { a: { base_branch: "dev", checks: ["touch checked-in-a"] }, b: { base_branch: "main", checks: ["false"] }, notes: { git: false } }));
  });

  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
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
      makeWorkspaceRepo(scratch, workspace, "tools/c", "trunk");
      rmSync(path.join(workspace, "b"), { recursive: true, force: true });
      output = [];
      await runInit(workspaceOptions());
      const repos = withWorkspaceStore((store) => readSettings(store).repos);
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
  });

  describe("a project folder with no repo yet", () => {
    test("init runs git init in a folder that holds no repo, and the project is one repo, named .", async () => {
      const empty = path.join(scratch, "empty");
      mkdirSync(path.join(empty, "material"), { recursive: true });
      output = [];
      await runInit({ ...workspaceOptions(), projectDir: empty });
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
        await runInit({ ...workspaceOptions(), projectDir: empty });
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
});

describe("tmb init makes a repos row for every repo (trustmybot/tmb#466)", () => {
  function repoPaths(): string[] {
    const db = new Database(projectDbPath(project), { readonly: true });
    try {
      return (db.query("SELECT path FROM repos ORDER BY path").all() as { path: string }[]).map((row) => row.path);
    } finally {
      db.close();
    }
  }

  test("a workspace gets one row per repo and the project folder's, a folder that is no repo none, and a second init adds none", async () => {
    makeRepo("api");
    makeRepo("web");
    mkdirSync(path.join(project, "notes"));
    writeFileSync(path.join(project, "notes", "todo.md"), "x\n");
    await init();
    expect(repoPaths()).toEqual([".", "api", "web"]);
    await init();
    expect(repoPaths()).toEqual([".", "api", "web"]);
  });

  test("a project of one repo gets the project folder's row", async () => {
    await init();
    expect(repoPaths()).toEqual(["."]);
    await init();
    expect(repoPaths()).toEqual(["."]);
  });
});

// tmb init run again in a workspace knows a renamed or moved repo folder by its root commit: the repo keeps its
// `repos` row, and so every record that names it by id, the row's path follows the new name and its stored
// policy moves with it. Each repo row takes its folder's root commit once the folder has one.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Store } from "../../../src/engine/record/index.ts";
import { RemoveCommand } from "../../../src/cli/commands/index.ts";
import { runInit, type SetupFlags } from "../../../src/cli/commands/setup.ts";
import { HUMAN } from "../../../src/cli/program/index.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { initLogLines } from "../../lib/init-log.ts";
import { isolateCodexHome } from "../../lib/codex-home.ts";
import { writeSettings } from "../../lib/config.ts";
import { git } from "../../lib/git.ts";
import { TMB_COMMAND } from "../../lib/paths.ts";
import { existingRecord, type TestRecord } from "../../lib/record.ts";
import { HOST, makeWorkspaceRepo } from "../../lib/workspace.ts";
import { init, output, project, settings, setUpEachTest } from "./setup-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();
// `tmb remove` asks every host, and Codex keeps its entry in the user's folder.
isolateCodexHome();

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

function withRecordOf<T>(dir: string, read: (record: TestRecord) => T): T {
  const opened = existingRecord(dir);
  try {
    return read(opened);
  } finally {
    opened.close();
  }
}

const withStore = <T>(read: (store: Store) => T): T => withRecordOf(project, ({ store }) => read(store));

/** Runs init again and returns only the lines that run printed. */
async function initAgain(): Promise<string[]> {
  output.length = 0;
  await init();
  return output;
}

describe("tmb init run again in a workspace with a renamed repo folder", () => {
  test("keeps the repo's row and its records, moves the path and the stored policy to the new name, and says so", async () => {
    const root = makeRepo("app");
    makeRepo("lib");
    await init();
    writeSettings(project, { repos: { ...settings().repos!, app: { base_branch: "main", checks: ["make check"] } } });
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
    expect(repos.web).toEqual({ base_branch: "main", checks: ["make check"] });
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
  const workspaceOptions = (flags: SetupFlags = {}) => ({ projectDir: workspace, tmbCommand: TMB_COMMAND, adapters: [HOST], supportedHostIds: ["a"], flags, out: () => {} });
  const hookOf = (repo: string) => path.join(workspace, repo, ".git", "hooks", "pre-push");

  const graphOf = (repo?: string) => withRecordOf(workspace, (record) => record.graphFile(repo));

  beforeEach(async () => {
    scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-workspace-")));
    workspace = path.join(scratch, "workspace");
    mkdirSync(workspace);
    const a = makeWorkspaceRepo(scratch, workspace, "a", "dev");
    makeWorkspaceRepo(scratch, workspace, "b", "main");
    // A linked worktree in the workspace has a .git file, never a repo of its own.
    git(a, "worktree", "add", "-q", "-b", "side", path.join(workspace, "a-side"));
    // A folder that is no repo, such as test material, is recorded and left alone.
    mkdirSync(path.join(workspace, "notes", "deep"), { recursive: true });
    writeFileSync(path.join(workspace, "notes", "deep", "data.txt"), "data\n");
    await runInit(workspaceOptions());
    output = initLogLines(workspace);
    // Each repo's own checks, so init run again has a policy of each to keep.
    withRecordOf(workspace, (record) => record.set("repos", { a: { base_branch: "dev", checks: ["touch checked-in-a"] }, b: { base_branch: "main", checks: ["false"] }, notes: { git: false } }));
  });

  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  describe("init in a workspace", () => {
    test("finds both repos with their own base branches, gates and indexes each, and skips a linked worktree", () => {
      expect(Object.keys(withRecordOf(workspace, (record) => record.settings().repos!)).sort()).toEqual(["a", "b", "notes"]);
      expect(output).toContain("  Recorded folder notes: it is not a repo, so tmb does no work in it.");
      expect(existsSync(path.join(workspace, ".git"))).toBe(false);
      expect(existsSync(path.join(workspace, "notes", ".git"))).toBe(false);
      expect(existsSync(graphOf("notes"))).toBe(false);
      expect(output).toContain("  Added repo a: base branch dev, from origin's default branch.");
      expect(output).toContain("  Added repo b: base branch main, from origin's default branch.");
      for (const repo of ["a", "b"]) {
        expect(readFileSync(hookOf(repo), "utf8")).toContain("# tmb: the push gate.");
        expect(statSync(hookOf(repo)).mode & 0o111).not.toBe(0);
        expect(existsSync(graphOf(repo))).toBe(true);
      }
      expect(output.some((line) => line.startsWith("Indexed the code graph of a from dev"))).toBe(true);
      expect(output.some((line) => line.startsWith("Indexed the code graph of b from main"))).toBe(true);
      expect(existsSync(graphOf())).toBe(false);
    });

    test("init again keeps each repo's policy, adds a new repo and drops a gone one", async () => {
      makeWorkspaceRepo(scratch, workspace, "tools/c", "trunk");
      rmSync(path.join(workspace, "b"), { recursive: true, force: true });
      await runInit(workspaceOptions());
      output = initLogLines(workspace);
      const repos = withRecordOf(workspace, (record) => record.settings().repos);
      expect(repos).toEqual({ a: { base_branch: "dev", checks: ["touch checked-in-a"] }, notes: { git: false }, "tools/c": { base_branch: "trunk", checks: [] } });
      expect(output).toContain("  notes (not a repo)");
      expect(output).toContain("  Added repo tools/c: base branch trunk, from origin's default branch.");
      expect(output).toContain("  Dropped repo b: it is no longer a repo in this folder.");
      expect(existsSync(path.join(workspace, "tools", "c", ".git", "hooks", "pre-push"))).toBe(true);
    });

    test("registers only root defaults and reports additional checks without running them", async () => {
      const repo = makeWorkspaceRepo(scratch, workspace, "candidate", "trunk");
      writeFileSync(path.join(repo, "bun.lock"), "");
      mkdirSync(path.join(repo, "app"), { recursive: true });
      writeFileSync(path.join(repo, "package.json"), JSON.stringify({
        scripts: { test: "touch executed", lint: "touch executed", "test:prompts": "touch executed", "test:agent": "touch executed", "test:container": "touch executed" },
      }));
      writeFileSync(path.join(repo, "app", "package.json"), JSON.stringify({ scripts: { test: "touch executed" } }));
      await runInit(workspaceOptions());
      const repos = withRecordOf(workspace, (record) => record.settings().repos!);
      expect(repos.candidate?.checks).toEqual(["bun run test"]);
      expect(repos.a?.checks).toEqual(["touch checked-in-a"]);
      expect(initLogLines(workspace).join("\n")).toContain("5 additional check candidates for candidate");
      expect(existsSync(path.join(repo, "executed"))).toBe(false);
      expect(existsSync(path.join(repo, "app", "executed"))).toBe(false);
    });

    test("tmb remove deletes the hook from every registered repo", async () => {
      const sink = { isTTY: false, write: () => true };
      const ports = { env: {}, stdin: { isTTY: false }, stdout: sink, stderr: sink, cwd: () => workspace, main: "/src/main.ts", execPath: process.execPath, pid: 1, ppid: 1, platform: process.platform } as unknown as ProcessPorts;
      expect(await new RemoveCommand(new Runtime(ports)).run(["workspace"])).toBe(0);
      expect(existsSync(hookOf("a"))).toBe(false);
      expect(existsSync(hookOf("b"))).toBe(false);
    });
  });

  describe("a project folder with no repo yet", () => {
    test("init runs git init in a folder that holds no repo, and the project is one repo, named .", async () => {
      const empty = path.join(scratch, "empty");
      mkdirSync(path.join(empty, "material"), { recursive: true });
      await runInit({ ...workspaceOptions(), projectDir: empty });
      output = initLogLines(empty);
      expect(output).toContain("This folder held no git repo, so tmb ran git init in it: it is a project of one repo.");
      expect(statSync(path.join(empty, ".git")).isDirectory()).toBe(true);
      expect(existsSync(path.join(empty, ".git", "hooks", "pre-push"))).toBe(true);
      withRecordOf(empty, (record) => expect(record.settings().repos).toBeNull());
    });

    test("init goes on without git when git init cannot run", async () => {
      const empty = path.join(scratch, "no-git");
      mkdirSync(empty);
      const pathBefore = process.env.PATH;
      process.env.PATH = path.join(scratch, "nowhere");
      try {
        await runInit({ ...workspaceOptions(), projectDir: empty });
      } finally {
        process.env.PATH = pathBefore;
      }
      output = initLogLines(empty);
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
    const db = new Database(withRecordOf(project, (record) => record.path), { readonly: true });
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

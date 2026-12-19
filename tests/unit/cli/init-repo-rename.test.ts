// tmb init run again in a workspace knows a renamed or moved repo folder by its root commit: the repo keeps its
// `repos` row, and so every record that names it by id, the row's path follows the new name and its stored
// policy moves with it. Each repo row takes its folder's root commit once the folder has one.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { openProjectStore, rootCommit, type Store } from "../../../src/engine/index.ts";
import { HUMAN } from "../../../src/cli/program/index.ts";
import { writeSettings } from "../../lib/config.ts";
import { git } from "../../lib/git.ts";
import { init, output, project, settings, setUpEachTest } from "./setup-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(60_000);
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

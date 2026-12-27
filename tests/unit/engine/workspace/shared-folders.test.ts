// Unit: a task worktree's shared folders are links into the main folder, except that a node_modules
// is a real folder whose workspace packages point into the worktree (trustmybot/tmb#548).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SharedFolders, staleFoldersLine } from "../../../../src/engine/workspace/shared-folders.ts";
import type { Git } from "../../../../src/engine/platform/index.ts";
import { excludeLines, git, statusLines } from "../../../lib/git.ts";

setDefaultTimeout(30_000);

const noGit: Git = { run: () => ({ ok: false, stdout: "", stderr: "", code: 1 }) } as unknown as Git;

function fixture(): { main: string; wt: string; done: () => void } {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "shared-folders-")));
  const main = path.join(root, "main");
  const wt = path.join(root, "wt");
  for (const dir of [main, wt]) {
    mkdirSync(path.join(dir, "packages/lib"), { recursive: true });
    mkdirSync(path.join(dir, "packages/ui"), { recursive: true });
    writeFileSync(path.join(dir, "packages/lib/index.ts"), `// ${path.basename(dir)}\n`);
    writeFileSync(path.join(dir, "packages/ui/index.ts"), `// ${path.basename(dir)}\n`);
  }
  const nm = path.join(main, "node_modules");
  mkdirSync(path.join(nm, "left-pad"), { recursive: true });
  mkdirSync(path.join(nm, "@types/node"), { recursive: true });
  mkdirSync(path.join(nm, "@scope"), { recursive: true });
  mkdirSync(path.join(nm, ".bin"), { recursive: true });
  symlinkSync(path.join(main, "packages/lib"), path.join(nm, "lib"), "dir");
  symlinkSync(path.join(main, "packages/ui"), path.join(nm, "@scope/ui"), "dir");
  mkdirSync(path.join(main, "cache"));
  return { main, wt, done: () => rmSync(root, { recursive: true, force: true }) };
}

describe("linking shared folders into a worktree", () => {
  test("a workspace package in node_modules resolves to the worktree's copy, scoped ones too", () => {
    const { main, wt, done } = fixture();
    try {
      new SharedFolders(noGit).link(main, wt, ["node_modules"]);
      expect(lstatSync(path.join(wt, "node_modules")).isSymbolicLink()).toBe(false);
      expect(readFileSync(path.join(wt, "node_modules/lib/index.ts"), "utf8")).toBe("// wt\n");
      expect(readFileSync(path.join(wt, "node_modules/@scope/ui/index.ts"), "utf8")).toBe("// wt\n");
    } finally {
      done();
    }
  });

  test("every other node_modules entry resolves to the main folder's entry", () => {
    const { main, wt, done } = fixture();
    try {
      new SharedFolders(noGit).link(main, wt, ["node_modules"]);
      for (const entry of ["left-pad", "@types/node", ".bin"]) {
        expect(realpathSync(path.join(wt, "node_modules", entry))).toBe(realpathSync(path.join(main, "node_modules", entry)));
      }
      expect(realpathSync(path.join(wt, "node_modules/@types/node"))).toBe(path.join(main, "node_modules/@types/node"));
    } finally {
      done();
    }
  });

  test("a folder other than node_modules is linked whole, and a missing one is reported", () => {
    const { main, wt, done } = fixture();
    try {
      const { missing, stale } = new SharedFolders(noGit).link(main, wt, ["cache", "nope"]);
      expect(lstatSync(path.join(wt, "cache")).isSymbolicLink()).toBe(true);
      expect(realpathSync(path.join(wt, "cache"))).toBe(path.join(main, "cache"));
      expect(missing).toEqual(["nope"]);
      expect(stale).toBeNull();
    } finally {
      done();
    }
  });

  test("a node_modules the worktree already has is left alone", () => {
    const { main, wt, done } = fixture();
    try {
      mkdirSync(path.join(wt, "node_modules"));
      new SharedFolders(noGit).link(main, wt, ["node_modules"]);
      expect(lstatSync(path.join(wt, "node_modules/lib"), { throwIfNoEntry: false })).toBeUndefined();
    } finally {
      done();
    }
  });

  test("hide still writes an exclude line for each shared folder", () => {
    const { main, done } = fixture();
    try {
      mkdirSync(path.join(main, "git/info"), { recursive: true });
      const git = { run: (_dir: string, args: string[]) => ({ ok: true, stdout: args.includes("--show-prefix") ? "" : path.join(main, "git"), stderr: "", code: 0 }) } as unknown as Git;
      expect(new SharedFolders(git).hide(main, ["node_modules"])).toBe(true);
      expect(readFileSync(path.join(main, "git/info/exclude"), "utf8")).toBe("/node_modules\n");
    } finally {
      done();
    }
  });
});

describe("linking shared folders when a lockfile differs", () => {
  test("an old main folder with a newer base: a differing lockfile links nothing and names the folders and the lockfile", () => {
    const { main, wt, done } = fixture();
    try {
      writeFileSync(path.join(main, "bun.lock"), "old\n");
      writeFileSync(path.join(wt, "bun.lock"), "new\n");
      const { missing, stale } = new SharedFolders(noGit).link(main, wt, ["node_modules", "cache", "nope"]);
      expect(missing).toEqual(["nope"]);
      expect(stale).toEqual({ folders: ["node_modules", "cache"], lockfiles: ["bun.lock"] });
      expect(lstatSync(path.join(wt, "node_modules"), { throwIfNoEntry: false })).toBeUndefined();
      expect(lstatSync(path.join(wt, "cache"), { throwIfNoEntry: false })).toBeUndefined();
      expect(readFileSync(path.join(main, "bun.lock"), "utf8")).toBe("old\n");
      expect(staleFoldersLine(stale!)).toContain("node_modules, cache");
      expect(staleFoldersLine(stale!)).toContain("bun.lock");
      expect(staleFoldersLine(stale!)).toContain("install command");
    } finally {
      done();
    }
  });

  test("a lockfile on one side only differs", () => {
    const { main, wt, done } = fixture();
    try {
      writeFileSync(path.join(wt, "uv.lock"), "x\n");
      expect(new SharedFolders(noGit).link(main, wt, ["cache"]).stale).toEqual({ folders: ["cache"], lockfiles: ["uv.lock"] });
      writeFileSync(path.join(main, "go.sum"), "y\n");
      expect(new SharedFolders(noGit).link(main, wt, ["cache"]).stale?.lockfiles).toEqual(["uv.lock", "go.sum"]);
    } finally {
      done();
    }
  });

  test("lockfiles with the same content link as before, and so do folders with no lockfile on either side", () => {
    const { main, wt, done } = fixture();
    try {
      expect(new SharedFolders(noGit).link(main, wt, ["cache"]).stale).toBeNull();
      expect(lstatSync(path.join(wt, "cache")).isSymbolicLink()).toBe(true);
      rmSync(path.join(wt, "cache"));
      for (const dir of [main, wt]) writeFileSync(path.join(dir, "bun.lock"), "same\n");
      const outcome = new SharedFolders(noGit).link(main, wt, ["cache", "node_modules"]);
      expect(outcome.stale).toBeNull();
      expect(lstatSync(path.join(wt, "cache")).isSymbolicLink()).toBe(true);
      expect(readFileSync(path.join(wt, "node_modules/lib/index.ts"), "utf8")).toBe("// wt\n");
    } finally {
      done();
    }
  });

  test("two parallel worktrees: the one with the main folder's lockfile is linked, the other is not, and the main folder is untouched", () => {
    const { main, wt, done } = fixture();
    const other = path.join(path.dirname(wt), "wt2");
    try {
      mkdirSync(other);
      writeFileSync(path.join(main, "bun.lock"), "one\n");
      writeFileSync(path.join(wt, "bun.lock"), "one\n");
      writeFileSync(path.join(other, "bun.lock"), "two\n");
      const linked = new SharedFolders(noGit).link(main, wt, ["cache"]);
      const withheld = new SharedFolders(noGit).link(main, other, ["cache"]);
      expect(linked.stale).toBeNull();
      expect(lstatSync(path.join(wt, "cache")).isSymbolicLink()).toBe(true);
      expect(withheld.stale).toEqual({ folders: ["cache"], lockfiles: ["bun.lock"] });
      expect(lstatSync(path.join(other, "cache"), { throwIfNoEntry: false })).toBeUndefined();
      expect(readFileSync(path.join(main, "bun.lock"), "utf8")).toBe("one\n");
      expect(realpathSync(path.join(wt, "cache"))).toBe(path.join(main, "cache"));
    } finally {
      done();
    }
  });
});

describe("linking shared folders for a project in a subfolder of its repo", () => {
  /** A real repo whose project is at `folder`, with a workspace package beside it, and a worktree of its commit. */
  function subfolderFixture(folder: string, lockfile: string | null = "same\n"): { app: string; wt: string; wtApp: string; done: () => void } {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "shared-subfolder-")));
    const repo = path.join(root, "repo");
    const app = path.join(repo, folder);
    const wt = path.join(root, "wt");
    mkdirSync(path.join(app, "src"), { recursive: true });
    mkdirSync(path.join(repo, "packages/lib"), { recursive: true });
    writeFileSync(path.join(app, "src/index.ts"), "// committed\n");
    writeFileSync(path.join(repo, "packages/lib/index.ts"), "// committed\n");
    if (lockfile !== null) writeFileSync(path.join(app, "bun.lock"), lockfile);
    git(root, "init", "-q", "-b", "main", repo);
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "first");
    git(repo, "worktree", "add", "-q", "--detach", wt);
    mkdirSync(path.join(app, "node_modules/left-pad"), { recursive: true });
    symlinkSync(path.join(repo, "packages/lib"), path.join(app, "node_modules/lib"), "dir");
    symlinkSync(path.join(app, "src"), path.join(app, "node_modules/self"), "dir");
    mkdirSync(path.join(app, "cache"));
    writeFileSync(path.join(app, "cache/kept.txt"), "kept\n");
    return { app, wt, wtApp: path.join(wt, folder), done: () => rmSync(root, { recursive: true, force: true }) };
  }

  for (const [title, folder, lockfile] of [
    ["equal lockfiles", "app", "same\n"],
    ["no lockfile", "app", null],
    ["a nested folder with gitignore's special characters", "apps/pk[g]", "same\n"],
  ] as const) {
    test(`${title}: the folders are linked in the worktree's project folder, none at its top, and git status stays clean`, () => {
      const { app, wt, wtApp, done } = subfolderFixture(folder, lockfile);
      try {
        expect(new SharedFolders().link(app, wt, ["node_modules", "cache"])).toEqual({ missing: [], stale: null });
        expect(realpathSync(path.join(wtApp, "cache"))).toBe(path.join(app, "cache"));
        expect(realpathSync(path.join(wtApp, "node_modules/left-pad"))).toBe(path.join(app, "node_modules/left-pad"));
        expect([existsSync(path.join(wt, "node_modules")), existsSync(path.join(wt, "cache"))]).toEqual([false, false]);
        expect(statusLines(wt)).toEqual([]);
      } finally {
        done();
      }
    });
  }

  test("a workspace package inside the repo resolves to the worktree's copy, in the project's folder or outside it", () => {
    const { app, wt, wtApp, done } = subfolderFixture("app");
    try {
      new SharedFolders().link(app, wt, ["node_modules"]);
      expect(realpathSync(path.join(wtApp, "node_modules/lib"))).toBe(path.join(wt, "packages/lib"));
      expect(realpathSync(path.join(wtApp, "node_modules/self"))).toBe(path.join(wtApp, "src"));
    } finally {
      done();
    }
  });

  test("a lockfile that differs in the project's folder withholds the links and is named, by link and by staleLine", () => {
    const { app, wt, wtApp, done } = subfolderFixture("app");
    try {
      expect(new SharedFolders().staleLine(app, wt, ["cache"])).toBeNull();
      writeFileSync(path.join(app, "bun.lock"), "other\n");
      const stale = { folders: ["node_modules", "cache"], lockfiles: ["bun.lock"] };
      expect(new SharedFolders().link(app, wt, ["node_modules", "cache"])).toEqual({ missing: [], stale });
      expect(new SharedFolders().staleLine(app, wt, ["node_modules", "cache"])).toBe(staleFoldersLine(stale));
      for (const dir of [wt, wtApp]) expect([existsSync(path.join(dir, "node_modules")), existsSync(path.join(dir, "cache"))]).toEqual([false, false]);
    } finally {
      done();
    }
  });

  test("the exclude line names the project's folder, and is written once", () => {
    const { app, done } = subfolderFixture("app");
    try {
      expect(new SharedFolders().hide(app, ["node_modules"])).toBe(true);
      expect(new SharedFolders().hide(app, ["node_modules"])).toBe(false);
      expect(excludeLines(app)).toEqual(["/app/node_modules"]);
    } finally {
      done();
    }
  });
});

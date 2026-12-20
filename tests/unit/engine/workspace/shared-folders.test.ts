// Unit: a task worktree's shared folders are links into the main folder, except that a node_modules
// is a real folder whose workspace packages point into the worktree (trustmybot/tmb#548).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SharedFolders } from "../../../../src/engine/workspace/shared-folders.ts";
import type { Git } from "../../../../src/engine/platform/index.ts";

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
      const missing = new SharedFolders(noGit).link(main, wt, ["cache", "nope"]);
      expect(lstatSync(path.join(wt, "cache")).isSymbolicLink()).toBe(true);
      expect(realpathSync(path.join(wt, "cache"))).toBe(path.join(main, "cache"));
      expect(missing).toEqual(["nope"]);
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
      const git = { run: () => ({ ok: true, stdout: path.join(main, "git"), stderr: "", code: 0 }) } as unknown as Git;
      expect(new SharedFolders(git).hide(main, ["node_modules"])).toBe(true);
      expect(readFileSync(path.join(main, "git/info/exclude"), "utf8")).toContain("/node_modules");
    } finally {
      done();
    }
  });
});

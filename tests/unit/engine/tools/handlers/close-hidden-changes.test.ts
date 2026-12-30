// A close reads the whole change of a task, whatever git's settings hide: a docs task may change
// ordinary files alone, never a symlink or a submodule, and the close's lists name a hidden submodule.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { taskClose, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { asyncRefusal, FEATURE, PLANNER, WORKER, context, project, spec, store, useTaskProject } from "../../../../lib/tasks-fixtures.ts";
import { git } from "../../../../lib/git.ts";
import { allDone } from "../../../../lib/checklist.ts";

setDefaultTimeout(30_000);

useTaskProject();

const [SUBMODULE, SYMLINK] = ["160000", "120000"];
const ENTRIES = [["symlink", SYMLINK], ["submodule", SUBMODULE]] as const;
const REASON = "(a symlink or a submodule, which no docs task may change)";

/** Commits the files in `dir`; its new head. */
function commitFiles(dir: string, files: Record<string, string>): string {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
    git(dir, "add", file);
  }
  git(dir, "commit", "-q", "-m", "write files");
  return git(dir, "rev-parse", "HEAD");
}

/** Commits an entry of `mode` at `file` in `dir`, a submodule or a symlink, beside a doc that holds `text`. */
function commitEntry(dir: string, mode: string, file: string, text: string): void {
  writeFileSync(path.join(dir, "beside.md"), text);
  git(dir, "add", "beside.md");
  const object = mode === SUBMODULE ? git(dir, "rev-parse", "HEAD") : git(dir, "hash-object", "-w", "beside.md");
  git(dir, "update-index", "--add", "--cacheinfo", `${mode},${object},${file}`);
  git(dir, "commit", "-q", "-m", `write ${file}`);
  git(dir, "checkout", "-q", "--", file);
}

/** Commits the removal of the entry at `file` in `dir`, beside a change of a doc. */
function removeEntry(dir: string, file: string): void {
  git(dir, "update-index", "--force-remove", file);
  rmSync(path.join(dir, file), { recursive: true, force: true });
  commitFiles(dir, { "beside.md": "removed\n" });
}

/** Starts a task of `kind` from a feature branch moved to main's tip. */
function startTask(kind: string, files: string[]) {
  git(project, "branch", "-f", FEATURE, "main");
  return taskStart(store, PLANNER, spec({ kind, files }), context());
}

const close = (id: string) => taskClose(store, WORKER, allDone(store, id), context());

const HIDES = [
  ["ignore = all in .gitmodules", () => commitFiles(project, { ".gitmodules": '[submodule "dep"]\n\tpath = lib/dep\n\turl = ./dep\n\tignore = all\n' })],
  ["diff.ignoreSubmodules=all in the git config", () => git(project, "config", "diff.ignoreSubmodules", "all")],
] as const;

describe("a docs task changes ordinary files alone", () => {
  for (const [setting, hide] of HIDES) {
    test(`a moved submodule is refused and named with ${setting}`, async () => {
      commitEntry(project, SUBMODULE, "lib/dep", "before\n");
      hide();
      const task = startTask("docs", ["."]);
      commitEntry(task.worktree, SUBMODULE, "lib/dep", "after\n");
      const refused = await asyncRefusal(() => close(task.id));
      expect(refused.message).toContain(`lib/dep ${REASON}`);
      expect(refused.message).not.toContain("beside.md");
      expect(store.getTask(task.id)!.state).toBe("in_progress");
    });
  }

  for (const [what, mode] of ENTRIES) {
    test(`a ${what} at a doc's path is refused, with why`, async () => {
      const task = startTask("docs", ["."]);
      commitEntry(task.worktree, mode, "docs/link.md", "after\n");
      expect((await asyncRefusal(() => close(task.id))).message).toContain(`docs/link.md ${REASON}`);
    });

    test(`the removal of a ${what} at a doc's path is refused, and so is an ordinary doc in its place`, async () => {
      commitEntry(project, mode, "docs/link.md", "before\n");
      const task = startTask("docs", ["."]);
      removeEntry(task.worktree, "docs/link.md");
      expect((await asyncRefusal(() => close(task.id))).message).toContain(`docs/link.md ${REASON}`);
      commitFiles(task.worktree, { "docs/link.md": "a page\n" });
      expect((await asyncRefusal(() => close(task.id))).message).toContain(`docs/link.md ${REASON}`);
    });
  }

  test("ordinary docs close, one renamed and one removed", async () => {
    commitFiles(project, { "docs/old.md": "a page long enough to be a rename\n", "docs/gone.md": "gone\n" });
    const task = startTask("docs", ["."]);
    git(task.worktree, "mv", "docs/old.md", "docs/new.md");
    git(task.worktree, "rm", "-q", "docs/gone.md");
    const head = commitFiles(task.worktree, { "docs/more.md": "more\n" });
    expect((await close(task.id)).brief).toMatchObject({ state: "done", commitSha: head });
  });

  test("a change git cannot list is refused with git's error, never read as no change", async () => {
    const task = startTask("docs", ["."]);
    const tree = git(project, "rev-parse", `${FEATURE}^{tree}`);
    commitFiles(task.worktree, { "docs/page.md": "a page\n" });
    rmSync(path.join(project, ".git", "objects", tree.slice(0, 2), tree.slice(2)));
    const refused = await asyncRefusal(() => close(task.id));
    expect(refused.message).toContain(`git could not read the worktree ${task.worktree}: `);
    expect(refused.message).toContain(tree);
    expect(store.getTask(task.id)!.state).toBe("in_progress");
  });
});

describe("the close's lists name a submodule git's settings hide", () => {
  for (const [setting, hide] of HIDES) {
    test(`a moved one is outside the spec and a change the changelog misses, with ${setting}`, async () => {
      commitFiles(project, { "CHANGELOG.md": "# Changelog\n" });
      commitEntry(project, SUBMODULE, "lib/dep", "before\n");
      hide();
      const task = startTask("code", ["beside.md"]);
      commitEntry(task.worktree, SUBMODULE, "lib/dep", "after\n");
      const closed = await close(task.id);
      expect(closed.outsideSpec).toEqual(["lib/dep"]);
      expect(closed.changelogUntouched).toBe(true);
    });

    test(`a removed one that a doc still names is in the stale docs, with ${setting}`, async () => {
      commitFiles(project, { "guide.md": "The parser is in lib/dep.\n" });
      commitEntry(project, SUBMODULE, "lib/dep", "before\n");
      hide();
      const task = startTask("code", ["beside.md"]);
      removeEntry(task.worktree, "lib/dep");
      expect((await close(task.id)).staleDocs).toEqual([{ doc: "guide.md", path: "lib/dep" }]);
    });
  }
});

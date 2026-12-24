// hasProject: whether a folder has a tmb project, told from the files alone.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { hasProject, installPushGate, projectDbPath, projectElsewhereLine } from "../../../../src/engine/index.ts";
import { useParentClimb } from "../../../lib/test-flag.ts";
import { writeText } from "../../../lib/project.ts";
import { git } from "../../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
useParentClimb();

let scratch: string;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-has-project-")));
});

afterEach(() => rmSync(scratch, { recursive: true, force: true }));

function put(file: string, text = ""): void {
  writeText(file, text);
}

test("an empty folder, a stray .tmb folder and a file named .tmb are no project", () => {
  expect(hasProject(scratch)).toBe(false);
  mkdirSync(path.join(scratch, "stray", ".tmb"), { recursive: true });
  expect(hasProject(path.join(scratch, "stray"))).toBe(false);
  put(path.join(scratch, "file", ".tmb"));
  expect(hasProject(path.join(scratch, "file"))).toBe(false);
});

test("a record file counts whatever it holds, from a subfolder too", () => {
  put(projectDbPath(scratch), "not a database");
  mkdirSync(path.join(scratch, "src"));
  expect(hasProject(scratch)).toBe(true);
  expect(hasProject(path.join(scratch, "src"))).toBe(true);
});

test("a config file without its database counts", () => {
  put(path.join(scratch, ".tmb", "config.toml"));
  expect(hasProject(scratch)).toBe(true);
});

test("a linked worktree whose repo keeps its project in another folder counts; one of a repo with none does not", () => {
  const repo = path.join(scratch, "repo");
  const app = path.join(repo, "app");
  mkdirSync(app, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  const worktree = path.join(scratch, "worktree");
  git(repo, "worktree", "add", "-q", worktree, "-b", "side");
  expect(hasProject(worktree)).toBe(false);
  put(projectDbPath(app));
  installPushGate(app, ["/bin/tmb"]);
  expect(projectElsewhereLine(worktree)).toContain(app);
  expect(hasProject(worktree)).toBe(true);
});

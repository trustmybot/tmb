// When a shared Codex hook stays silent: a hooks file Codex reads for the session's folder still wires
// tmb hooks of the project's own.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter } from "../../../../src/adapters/codex/index.ts";
import { HooksJson } from "../../../../src/adapters/codex/hooks-json.ts";
import { isolateCodexHome } from "../../../lib/codex-home.ts";
import { git } from "../../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
isolateCodexHome();

const COMMAND = ["/opt/tmb/bin/tmb"];

let root: string;
let project: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-codex-silent-")));
  project = newRepo("app");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function newRepo(...name: string[]): string {
  const dir = path.join(root, ...name);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  git(dir, "commit", "-q", "--allow-empty", "-m", "first");
  return dir;
}

function wireOwnHooks(dir: string): void {
  mkdirSync(path.join(dir, ".tmb"), { recursive: true });
  adapter.parts.hooksFile.install(dir, COMMAND);
}

const silentIn = (cwd: string) => adapter.sharedHookStaysSilent(JSON.stringify({ cwd }));

test("in a project with its own tmb hooks, from its folder and from a subfolder, until init moves them", () => {
  const subfolder = path.join(project, "src", "deep");
  mkdirSync(subfolder, { recursive: true });
  expect([silentIn(project), silentIn(subfolder)]).toEqual([false, false]);
  wireOwnHooks(project);
  expect([silentIn(project), silentIn(subfolder)]).toEqual([true, true]);
  adapter.setup(project, COMMAND);
  expect([silentIn(project), silentIn(subfolder)]).toEqual([false, false]);
});

test("one own tmb hook is enough; the Human's hooks and a file that is no JSON are not", () => {
  const file = path.join(project, ".codex", "hooks.json");
  mkdirSync(path.dirname(file));
  const wire = (command: string) => writeFileSync(file, JSON.stringify({ hooks: { SessionEnd: [{ hooks: [{ type: "command", command }] }] } }));
  wire(`"${COMMAND[0]}" hook --host codex session-end`);
  expect(silentIn(project)).toBe(true);
  wire("echo mine");
  expect(silentIn(project)).toBe(false);
  writeFileSync(file, "{ not json");
  expect(silentIn(project)).toBe(false);
});

describe("in a linked worktree", () => {
  let worktree: string;

  beforeEach(() => {
    worktree = path.join(root, "worktree");
    git(project, "worktree", "add", "-q", worktree, "-b", "side");
  });

  test("the main checkout's own hooks count only at a level where the worktree has a .codex folder, even an empty one", () => {
    const pkg = path.join(worktree, "pkg");
    mkdirSync(pkg);
    wireOwnHooks(project);
    expect([silentIn(worktree), silentIn(pkg)]).toEqual([false, false]);
    mkdirSync(path.join(pkg, ".codex"));
    expect([silentIn(worktree), silentIn(pkg)]).toEqual([false, false]);
    mkdirSync(path.join(worktree, ".codex"));
    expect([silentIn(worktree), silentIn(pkg)]).toEqual([true, true]);

    adapter.parts.hooksFile.remove(project);
    wireOwnHooks(path.join(project, "pkg"));
    expect([silentIn(worktree), silentIn(pkg)]).toEqual([false, true]);
  });

  test("its own hooks never count, so the shared ones act and doctor names no hook run twice", () => {
    wireOwnHooks(worktree);
    expect([silentIn(worktree), silentIn(project)]).toEqual([false, false]);
    new HooksJson(path.join(process.env.CODEX_HOME!, "hooks.json")).put(COMMAND);
    expect(adapter.wiringGaps(worktree).filter((gap) => gap.includes("twice"))).toEqual([]);
    wireOwnHooks(project);
    expect(adapter.wiringGaps(project).filter((gap) => gap.includes("twice"))).toHaveLength(1);
  });
});

test("a hooks file above the session's repo, or above a folder in no repo, does not count: Codex does not read it", () => {
  const workspace = path.join(root, "workspace");
  const inner = newRepo("workspace", "inner");
  const plain = path.join(workspace, "plain");
  mkdirSync(plain);
  wireOwnHooks(workspace);
  expect([silentIn(workspace), silentIn(inner), silentIn(plain)]).toEqual([true, false, false]);
});

test("never where the project's .codex is the user's Codex folder, whose hooks are the shared ones", () => {
  process.env.CODEX_HOME = path.join(project, ".codex");
  adapter.setup(project, COMMAND);
  expect(silentIn(project)).toBe(false);
});

test("an input that is no JSON does not throw", () => {
  expect(adapter.sharedHookStaysSilent("{ not json")).toBe(false);
});

// A role tmb starts on Codex in a worktree under the project folder: its command makes Codex load the project
// folder's own config and hooks, and a shared hook of that session then leaves the event to them.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter } from "../../../../src/adapters/codex/index.ts";
import { isolateCodexHome } from "../../../lib/codex-home.ts";
import { git } from "../../../lib/git.ts";
import { roleStartEnvironment } from "../../../lib/record.ts";

setDefaultTimeout(30_000);
isolateCodexHome();

const LINE = "task_id=01MAB0000000000000000000AB";
const REVIEW = "feature=feat/goal";
const ASKS_NOTHING = ["-c", 'approval_policy="never"'];
const PROJECT_ROOT = ["-c", 'project_root_markers=[".tmb"]'];

let root: string;
let project: string;
let worktree: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-codex-root-")));
  project = path.join(root, "app");
  worktree = path.join(project, ".tmb", "worktrees", "a");
  mkdirSync(path.dirname(worktree), { recursive: true });
  git(project, "init", "-q");
  git(project, "commit", "-q", "--allow-empty", "-m", "first");
  git(project, "worktree", "add", "-q", "--detach", worktree);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const argv = (name: string, line: string, folder: string) => adapter.roleCommand({ name }, line, folder).argv;
const rootsOf = (folder: string) => ["-c", `sandbox_workspace_write.writable_roots=${JSON.stringify([git(folder, "rev-parse", "--absolute-git-dir"), ...["objects", "refs", "logs"].map((name) => path.join(project, ".git", name))])}`];

describe("the command of a role on Codex", () => {
  test("in a worktree under the project folder names tmb's folder as the mark of Codex's project root", () => {
    expect(argv("reviewer", REVIEW, worktree)).toEqual(["codex", "exec", "--json", ...ASKS_NOTHING, "-s", "read-only", ...PROJECT_ROOT, "-"]);
    expect(argv("worker", LINE, worktree)).toEqual(["codex", "exec", "--json", ...ASKS_NOTHING, "-s", "workspace-write", ...rootsOf(worktree), ...PROJECT_ROOT, "-"]);
  });

  test("in a subfolder of such a worktree, and in a worktree of a repo below a workspace's project folder, names it too", () => {
    const deep = path.join(worktree, "src", "deep");
    mkdirSync(deep, { recursive: true });
    expect(argv("reviewer", REVIEW, deep)).toEqual(["codex", "exec", "--json", ...ASKS_NOTHING, "-s", "read-only", ...PROJECT_ROOT, "-"]);

    const workspace = path.join(root, "workspace");
    const repo = path.join(workspace, "repo");
    const ofRepo = path.join(workspace, ".tmb", "worktrees", "b");
    for (const folder of [repo, path.dirname(ofRepo)]) mkdirSync(folder, { recursive: true });
    git(repo, "init", "-q");
    git(repo, "commit", "-q", "--allow-empty", "-m", "first");
    git(repo, "worktree", "add", "-q", "--detach", ofRepo);
    expect(argv("reviewer", REVIEW, ofRepo)).toEqual(["codex", "exec", "--json", ...ASKS_NOTHING, "-s", "read-only", ...PROJECT_ROOT, "-"]);
  });

  test("in the project folder itself is the one it was: Codex finds that folder's files by itself", () => {
    expect(argv("reviewer", REVIEW, project)).toEqual(["codex", "exec", "--json", ...ASKS_NOTHING, "-s", "read-only", "-"]);
    expect(argv("designer", "agent=designer", project)).toEqual(["codex", "exec", "--json", ...ASKS_NOTHING, "-s", "workspace-write", ...rootsOf(project), "-"]);
  });

  test("in a folder with no project above it is the one it was", () => {
    const outside = path.join(root, "outside");
    mkdirSync(outside);
    expect(argv("reviewer", REVIEW, outside)).toEqual(["codex", "exec", "--json", ...ASKS_NOTHING, "-s", "read-only", "-"]);
    expect(argv("worker", LINE, outside)).toEqual(["codex", "exec", "--json", ...ASKS_NOTHING, "-s", "workspace-write", "-"]);
  });
});

describe("a shared hook in a worktree under a project that still wires its own tmb hooks", () => {
  const START = roleStartEnvironment({ line: LINE, id: "start-1" });
  const saved = Object.fromEntries(Object.keys(START).map((name) => [name, process.env[name]]));
  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const silentIn = (cwd: string) => adapter.sharedHookStaysSilent(JSON.stringify({ cwd }));

  test("stays silent in a session tmb started, which reads the project's own, and acts in any other, which does not", () => {
    adapter.parts.hooksFile.install(project, ["/opt/tmb/bin/tmb"]);
    for (const name of Object.keys(START)) delete process.env[name];
    expect(silentIn(worktree)).toBe(false);
    Object.assign(process.env, START);
    expect(silentIn(worktree)).toBe(true);
  });

  test("acts in a session tmb started when the project wires none of its own", () => {
    Object.assign(process.env, START);
    expect(silentIn(worktree)).toBe(false);
  });
});

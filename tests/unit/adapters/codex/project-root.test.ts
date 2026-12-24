// A role tmb starts on Codex in a worktree under the project folder it resolved: its command makes Codex load
// that folder's own config and hooks, and a shared hook of that session then leaves the event to them. In any
// other folder the command names no mark of Codex's project root, which would lead Codex to another folder.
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

const command = (name: string, line: string, folder: string, projectDir: string | undefined = project) => adapter.roleCommand({ name }, line, folder, projectDir);
const argv = (...args: Parameters<typeof command>) => command(...args).argv;
const READS = ["codex", "exec", "--json", ...ASKS_NOTHING, "-s", "read-only", "-"];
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
    expect(argv("reviewer", REVIEW, ofRepo, workspace)).toEqual(["codex", "exec", "--json", ...ASKS_NOTHING, "-s", "read-only", ...PROJECT_ROOT, "-"]);
  });

  test("in a worktree under the project folder carries no warning", () => {
    expect(command("reviewer", REVIEW, worktree)).toEqual({ argv: expect.any(Array), stdin: REVIEW });
    expect(command("reviewer", REVIEW, project)).toEqual({ argv: READS, stdin: REVIEW });
  });

  test("in a folder under another folder that holds tmb's folder, as the home folder may, names no mark: Codex would take that folder as its root", () => {
    const home = path.join(root, "home");
    const adopted = path.join(home, ".codex", "worktrees", "a");
    for (const folder of [path.join(home, ".tmb"), path.dirname(adopted)]) mkdirSync(folder, { recursive: true });
    git(project, "worktree", "add", "-q", "--detach", adopted);
    const { argv: reads, warning } = command("reviewer", REVIEW, adopted);
    expect(reads).toEqual(READS);
    expect(warning).toContain(`is outside the project folder ${project}`);
    expect(argv("worker", LINE, adopted)).not.toContain(PROJECT_ROOT[1]);
  });

  test("in a folder outside the project folder names no mark, and warns that Codex loads none of the project's config and hooks there, and why", () => {
    const outside = path.join(root, "elsewhere", "a");
    mkdirSync(path.dirname(outside), { recursive: true });
    git(project, "worktree", "add", "-q", "--detach", outside);
    const { argv: reads, warning } = command("reviewer", REVIEW, outside);
    expect(reads).toEqual(READS);
    expect(warning).toBe(
      `Codex will not load the project's own .codex config and hooks in ${outside}: that folder is outside the project folder ${project}, and Codex loads them only from its project root down to the folder it runs in, so tmb's tool server and hooks reach this run only when the user's own Codex folder wires them`,
    );
  });

  test("below a folder that holds tmb's folder between it and the project folder names no mark: Codex stops at the nearest one", () => {
    const nested = path.join(project, "nested");
    const below = path.join(nested, "work");
    for (const folder of [path.join(nested, ".tmb"), below]) mkdirSync(folder, { recursive: true });
    expect(command("reviewer", REVIEW, below)).toEqual({ argv: READS, stdin: REVIEW });
    expect(command("reviewer", REVIEW, nested)).toEqual({ argv: READS, stdin: REVIEW });
  });

  test("with no project folder resolved names no mark and carries no warning", () => {
    expect(adapter.roleCommand({ name: "reviewer" }, REVIEW, worktree)).toEqual({ argv: READS, stdin: REVIEW });
  });

  test("in the project folder itself is the one it was: Codex finds that folder's files by itself", () => {
    expect(argv("reviewer", REVIEW, project)).toEqual(["codex", "exec", "--json", ...ASKS_NOTHING, "-s", "read-only", "-"]);
    expect(argv("designer", "agent=designer", project)).toEqual(["codex", "exec", "--json", ...ASKS_NOTHING, "-s", "workspace-write", ...rootsOf(project), "-"]);
  });

  test("in a folder that is no project, resolved as its own, is the one it was", () => {
    const outside = path.join(root, "outside");
    mkdirSync(outside);
    expect(command("reviewer", REVIEW, outside, outside)).toEqual({ argv: READS, stdin: REVIEW });
    expect(argv("worker", LINE, outside, outside)).toEqual(["codex", "exec", "--json", ...ASKS_NOTHING, "-s", "workspace-write", "-"]);
  });
});

describe("a shared hook in a worktree under a project that still wires its own tmb hooks", () => {
  const ALL = roleStartEnvironment({ line: LINE, id: "start-1" }, "/none");
  const startIn = (projectDir?: string) => {
    for (const name of Object.keys(ALL)) delete process.env[name];
    Object.assign(process.env, roleStartEnvironment({ line: LINE, id: "start-1" }, projectDir));
  };
  const saved = Object.fromEntries(Object.keys(ALL).map((name) => [name, process.env[name]]));
  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const silentIn = (cwd: string) => adapter.sharedHookStaysSilent(JSON.stringify({ cwd }));

  test("stays silent in a session tmb started, which reads the project's own, and acts in any other, which does not", () => {
    adapter.parts.hooksFile.install(project, ["/opt/tmb/bin/tmb"]);
    for (const name of Object.keys(ALL)) delete process.env[name];
    expect(silentIn(worktree)).toBe(false);
    startIn(project);
    expect(silentIn(worktree)).toBe(true);
    expect(silentIn(path.join(worktree, "src"))).toBe(true);
  });

  test("acts in a session tmb started when the project wires none of its own", () => {
    startIn(project);
    expect(silentIn(worktree)).toBe(false);
  });

  test("acts in a session tmb started where Codex does not read the project's own: outside the project folder, below a nearer tmb folder, or with no project folder named", () => {
    adapter.parts.hooksFile.install(project, ["/opt/tmb/bin/tmb"]);
    const outside = path.join(root, "elsewhere");
    const below = path.join(worktree, "nested", "work");
    for (const folder of [outside, path.join(worktree, "nested", ".tmb"), below]) mkdirSync(folder, { recursive: true });
    startIn(project);
    expect(silentIn(outside)).toBe(false);
    expect(silentIn(below)).toBe(false);
    startIn(path.join(root, "other-project"));
    expect(silentIn(worktree)).toBe(false);
    startIn();
    expect(silentIn(worktree)).toBe(false);
  });
});

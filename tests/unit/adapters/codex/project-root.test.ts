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
import { roleStartEnvironment, withRecordAt } from "../../../lib/record.ts";
import { useParentClimb } from "../../../lib/test-flag.ts";

setDefaultTimeout(30_000);
isolateCodexHome();
useParentClimb();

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
  const PLANNER = { kind: "agent", role: "planner", host: "test" } as const;
  const [OWNER, OTHER] = ["07f3ccfe-cc3b-4716-9723-a1f35232b80e", "03a43331-c922-4d29-a1fb-68fbcec0c83b"];
  const ALL = roleStartEnvironment({ line: LINE, id: "start-1" }, "/none");
  const saved = Object.fromEntries(Object.keys(ALL).map((name) => [name, process.env[name]]));
  let start: { line: string; id: string };

  const noStart = () => {
    for (const name of Object.keys(ALL)) delete process.env[name];
  };
  /** Sets the variables of the start of the task in `worktree`, as a Codex that tmb started, and any process below it, holds them. */
  const startIn = (projectDir?: string) => {
    noStart();
    Object.assign(process.env, roleStartEnvironment(start, projectDir));
  };
  beforeEach(() => {
    const task = withRecordAt(project, (store) => store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: "goal" }), title: "task", spec: "{}", state: "in_progress", worktree }));
    start = { line: `task_id=${task}`, id: "start-1" };
  });
  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const wireProject = () => adapter.parts.hooksFile.install(project, ["/opt/tmb/bin/tmb"]);
  const silentIn = (cwd: string, session: string | null = OWNER) => adapter.sharedHookStaysSilent(JSON.stringify({ cwd, ...(session === null ? {} : { session_id: session }) }));
  /** The project's own session start hook of the session tmb started, which claims the run of the start. */
  const claimAs = (session: string) => adapter.answerHook("session-start", JSON.stringify({ session_id: session, transcript_path: null, cwd: worktree, hook_event_name: "SessionStart", model: "gpt-6-luna", permission_mode: "default", source: "startup" }), { unattended: false, start });
  const claimedBy = () => withRecordAt(project, (store) => store.runOfStart(start.id)?.sessionId ?? null);

  test("stays silent at the first session start of a start no session claimed yet, and acts with no start variables", () => {
    wireProject();
    noStart();
    expect(silentIn(worktree)).toBe(false);
    startIn(project);
    expect(claimedBy()).toBeNull();
    expect(silentIn(worktree)).toBe(true);
    expect(silentIn(path.join(worktree, "src"))).toBe(true);
  });

  test("stays silent in the session that claimed the started run", () => {
    wireProject();
    startIn(project);
    claimAs(OWNER);
    expect(claimedBy()).toBe(withRecordAt(project, (store) => store.sessionOf("codex", OWNER)!.id));
    expect(silentIn(worktree)).toBe(true);
    expect(silentIn(path.join(worktree, "src"))).toBe(true);
  });

  test("acts in another Codex session that inherited the start variables of a claimed run and reads no project hooks", () => {
    wireProject();
    startIn(project);
    claimAs(OWNER);
    expect(silentIn(worktree, OTHER)).toBe(false);
    expect(silentIn(path.join(worktree, "src"), OTHER)).toBe(false);
  });

  test("acts for an input that names no session, claimed or not", () => {
    wireProject();
    startIn(project);
    expect(silentIn(worktree, null)).toBe(false);
    claimAs(OWNER);
    expect(silentIn(worktree, null)).toBe(false);
  });

  test("acts for a start whose work the project's record does not hold, and where the project has no record", () => {
    wireProject();
    noStart();
    Object.assign(process.env, roleStartEnvironment({ line: LINE, id: "start-2" }, project));
    expect(silentIn(worktree)).toBe(false);
    startIn(project);
    rmSync(path.join(project, ".tmb", "trajectory.db"));
    expect(silentIn(worktree)).toBe(false);
  });

  test("with no start variables, stays silent for own hooks Codex reads by itself whatever the session, and acts where it reads none", () => {
    noStart();
    expect([silentIn(project), silentIn(project, OTHER), silentIn(project, null)]).toEqual([false, false, false]);
    wireProject();
    expect([silentIn(project), silentIn(project, OTHER), silentIn(project, null)]).toEqual([true, true, true]);
    expect([silentIn(worktree), silentIn(worktree, OTHER), silentIn(worktree, null)]).toEqual([false, false, false]);
  });

  test("acts in a session tmb started when the project wires none of its own", () => {
    startIn(project);
    expect(silentIn(worktree)).toBe(false);
  });

  test("acts in a session tmb started where Codex does not read the project's own: outside the project folder, below a nearer tmb folder, or with no project folder named", () => {
    wireProject();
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

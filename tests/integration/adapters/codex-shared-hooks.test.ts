// Codex runs tmb's hook lines from the user's hooks file and from a project's own, at the same time. Here
// both files' lines run as Codex runs them, each a process of its own: one answer and one run per event,
// from the project's own line until tmb init moves it and from the shared line after.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter } from "../../../src/adapters/codex/index.ts";
import { OPEN_WORK_HEADING, openProjectStore, type Store } from "../../../src/engine/index.ts";
import { buildFirstGraph } from "../../lib/first-graph.ts";
import { isolateCodexHome } from "../../lib/codex-home.ts";
import { git } from "../../lib/git.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { usingStore } from "../../lib/record.ts";
import { allowedGateCallsOf, gateDecisionsOf } from "../../lib/record-rows.ts";

setDefaultTimeout(30_000);
isolateCodexHome();

const COMMAND = [process.execPath, path.join(REPO_ROOT, "src", "cli", "index.ts")];
const PLANNER = { kind: "agent", role: "planner", host: "codex" } as const;

type HooksFile = { hooks: Record<string, { hooks: { command: string }[] }[]> };
type Ran = { line: string; status: number; stdout: string; stderr: string };

let root: string;
let project: string;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-codex-shared-")));
  mkdirSync(path.join(root, "state"));
  writeFileSync(path.join(root, "state", "tools.json"), JSON.stringify({ install: false }));
  project = await newProject("not-moved");
  adapter.parts.toolServer.register(project, COMMAND);
  adapter.parts.hooksFile.install(project, COMMAND);
  adapter.setup(await newProject("moved"), COMMAND);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

async function newProject(name: string): Promise<string> {
  const dir = path.join(root, name);
  mkdirSync(dir);
  git(dir, "init", "-q");
  git(dir, "commit", "-q", "--allow-empty", "-m", "first");
  const opened = openProjectStore(dir, { create: true });
  if (!opened.ok) throw opened.error;
  // With its graph there, the session start asks nothing of it.
  await buildFirstGraph(dir, opened.store);
  opened.store.close();
  return dir;
}

function withStore<T>(use: (store: Store) => T): T {
  return usingStore(openProjectStore(project, { create: false }), use);
}

/** Runs every line both files hold for the event, together, as Codex does. */
async function deliver(event: string, fields: object): Promise<Ran[]> {
  const files = [path.join(process.env.CODEX_HOME!, "hooks.json"), path.join(project, ".codex", "hooks.json")].filter(existsSync);
  const lines = files.flatMap((file) => ((JSON.parse(readFileSync(file, "utf8")) as HooksFile).hooks[event] ?? []).flatMap((group) => group.hooks.map((hook) => hook.command)));
  const input = JSON.stringify({ session_id: "s1", transcript_path: "/none/rollout.jsonl", cwd: project, hook_event_name: event, model: "gpt-6-luna", permission_mode: "default", ...fields });
  return Promise.all(
    lines.map(async (line) => {
      const child = Bun.spawn(process.platform === "win32" ? ["cmd", "/d", "/s", "/c", line] : ["sh", "-c", line], {
        cwd: project,
        env: { ...process.env, TMB_STATE_DIR: path.join(root, "state"), TMB_NO_UPDATE: "1" },
        stdin: new Blob([input]),
        stdout: "pipe",
        stderr: "pipe",
        windowsVerbatimArguments: true,
      });
      const [stdout, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      return { line, status, stdout, stderr };
    }),
  );
}

/** Starts a session and spawns a worker; returns the lines that gave the planner a text, and checks that the spawn was judged once and opened one run. */
async function sessionAndSpawn(): Promise<string[]> {
  const started = await deliver("SessionStart", { source: "startup" });
  expect(started.map(({ status, stderr }) => ({ status, stderr }))).toEqual(started.map(() => ({ status: 0, stderr: "" })));
  const texts = started.filter(({ stdout }) => stdout !== "");
  for (const { stdout } of texts) expect(stdout).toContain(OPEN_WORK_HEADING);

  const worktree = path.join(project, ".tmb", "worktrees", "a");
  mkdirSync(worktree, { recursive: true });
  const task = withStore((store) => store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: "goal" }), title: "task", spec: "{}", state: "in_progress", worktree }));
  const spawned = await deliver("PreToolUse", { turn_id: "t1", tool_name: "collaborationspawn_agent", tool_use_id: "call-1", tool_input: { agent_type: "worker", task_name: "task", message: "gAAAAA" } });
  expect(spawned.map(({ status, stdout, stderr }) => ({ status, stdout, stderr }))).toEqual(spawned.map(() => ({ status: 0, stdout: "", stderr: "" })));
  expect(withStore((store) => store.openRuns("worker").map((run) => run.taskId))).toEqual([task]);
  // A second judgment would be refused, as the task has its run.
  expect(withStore((store) => gateDecisionsOf(store))).toEqual([]);
  expect(withStore((store) => allowedGateCallsOf(store).filter((call) => call.type === "before-agent-start"))).toHaveLength(1);
  return texts.map(({ line }) => line);
}

test("in a project not moved yet, both files' lines give one planner text and one open run, from the project's own line", async () => {
  const lines = await sessionAndSpawn();
  expect(lines).toHaveLength(1);
  expect(lines[0]).not.toContain("--shared");
});

test("after init moves it, the shared lines alone give the same", async () => {
  adapter.setup(project, COMMAND);
  expect(existsSync(path.join(project, ".codex", "hooks.json"))).toBe(false);
  const lines = await sessionAndSpawn();
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain("hook --host codex --shared session-start");
});

test("a shared line in a project not moved yet records nothing", async () => {
  rmSync(path.join(project, ".codex", "config.toml"));
  const own = path.join(project, ".codex", "hooks.json");
  const hooks = JSON.parse(readFileSync(own, "utf8")) as HooksFile;
  writeFileSync(own, JSON.stringify({ hooks: { SessionEnd: hooks.hooks.SessionEnd } }));
  expect(await deliver("SessionStart", { source: "startup" })).toMatchObject([{ status: 0, stdout: "", stderr: "" }]);
  expect(withStore((store) => store.sessionOf("codex", "s1"))).toBeNull();
});

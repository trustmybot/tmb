// The tests every host adapter must pass, run once per host through the real entry points: tmb init and
// tmb remove as processes with the settings written in .tmb/config.toml, the hooks init wired run
// by a shell as the host runs them, and the tool server init registered. A new adapter adds a harness to HARNESSES and passes all of it.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HOST_ADAPTERS, SUPPORTED_HOST_IDS } from "../../../src/adapters/index.ts";
import { AWAITING_REVIEW_HEADING, graphDbPath, OPEN_WORK_HEADING, nameSpawn, openProjectStore, projectDbPath, TMB_EVENT_TYPES } from "../../../src/engine/index.ts";
import type { Store } from "../../../src/engine/record/index.ts";
import { antigravityHarness } from "./antigravity.ts";
import { claudeCodeHarness } from "./claude-code.ts";
import { codexHarness } from "./codex.ts";
import type { ContractEvent, HostHarness } from "./harness.ts";
import { excludeLines } from "../../lib/git.ts";
import { writeSettings } from "../../lib/config.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { usingStore } from "../../lib/record.ts";
import { humanTmb } from "../../lib/tmb-command.ts";
import { allowedGateCallsOf, gateDecisionsOf } from "../../lib/record-rows.ts";
import { buildGraphsAt } from "../../lib/first-graph.ts";

setDefaultTimeout(30_000);

const HARNESSES: readonly HostHarness[] = [claudeCodeHarness, codexHarness, antigravityHarness];

const ROOT = REPO_ROOT;
const CLI = path.join(ROOT, "src", "cli", "index.ts");

let scratch: string;
let env: Record<string, string>;

beforeAll(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-adapter-contract-")));
  const hostFolders = HARNESSES.map((harness) => harness.fakeHost(path.join(scratch, harness.adapter.id)));
  env = {
    ...(process.env as Record<string, string>),
    XDG_CONFIG_HOME: path.join(scratch, "no-xdg"),
    GIT_CONFIG_GLOBAL: path.join(scratch, "no-gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    PATH: [...hostFolders, process.env.PATH ?? ""].join(path.delimiter),
  };
  delete env.CLAUDE_PROJECT_DIR;
  delete env.TMB_UNATTENDED;
  // A handed-over tmb (one running the checks at a task's close) would wire the project's hooks to the installed tmb, not the code under test.
  delete env.TMB_HANDED_OVER;
  delete env.TMB_INSTALLED_FILE;
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Registered hosts whose hooks are not wired yet, so the shared tests, which run hooks, cannot run on them. None may be supported. */
const AWAITING_HOOKS: readonly string[] = [];

test("every host adapter but one awaiting its hooks has a harness, so none skips the shared tests", () => {
  expect(HARNESSES.map((harness) => harness.adapter.id).sort()).toEqual(HOST_ADAPTERS.map((adapter) => adapter.id).filter((id) => !AWAITING_HOOKS.includes(id)).sort());
});

test("a host awaiting its hooks is registered and not supported", () => {
  for (const id of AWAITING_HOOKS) {
    expect(HOST_ADAPTERS.map((adapter) => adapter.id)).toContain(id);
    expect(SUPPORTED_HOST_IDS).not.toContain(id);
  }
});

/** Runs a step only the Human may take, on a terminal where the Human types yes; returns what the terminal showed. */
function human(args: string[], cwd: string): string {
  return humanTmb(args, cwd, env);
}

function tmb(args: string[], cwd: string): string {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: "utf8", timeout: 60_000 });
  if (result.status !== 0) throw new Error(`tmb ${args.join(" ")} exited ${result.status}: ${result.stderr}`);
  return result.stdout;
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, env, encoding: "utf8", timeout: 10_000 });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function newProject(): string {
  const project = mkdtempSync(path.join(scratch, "project-"));
  git(project, "init", "-q", "-b", "main");
  writeFileSync(path.join(project, "README.md"), "hello\n");
  git(project, "add", ".");
  git(project, "commit", "-q", "-m", "first");
  return project;
}

/** Every file in the project outside .git, the record's folder and the code graph's, with its bytes. */
function snapshot(project: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const relative = path.relative(project, full);
      if (relative === ".git" || relative === ".tmb" || relative === ".code-graph") continue;
      if (entry.isDirectory()) walk(full);
      else files[relative] = readFileSync(full, "base64");
    }
  };
  walk(project);
  return files;
}

function withStore<T>(project: string, read: (store: Store) => T): T {
  return usingStore(openProjectStore(project, { create: false }), read);
}

for (const harness of HARNESSES) {
  const { adapter } = harness;

  /** Runs the hook init wired for the event through a shell, as the host does; the host's reading of its answer. */
  function raise(project: string, event: ContractEvent) {
    const call = harness.hookCall(project, event);
    if (!call) throw new Error(`${adapter.name} raises no ${event.type} event`);
    const result = spawnSync(call.command, { shell: true, cwd: project, env: { ...env, ...call.env }, input: call.input, encoding: "utf8", timeout: 30_000 });
    const answer = harness.readAnswer(event, { status: result.status, stdout: result.stdout, stderr: result.stderr });
    // Whatever form a host's deny takes, an allow is a clean run: exit 0 and nothing on stderr.
    if (answer.deny === null) {
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
    }
    return answer;
  }

  /**
   * A guarded call the host raises, which a record tmb cannot read denies: an agent's start, else a
   * worker's close of its task; null when the host raises neither.
   */
  function guardedEvent(project: string): ContractEvent | null {
    if (adapter.limits.events.includes("before-agent-start")) return { type: "before-agent-start", role: "Explore", prompt: "look" };
    if (adapter.limits.events.includes("worker-in-folder")) return { type: "worker-in-folder", task: "01ARZ3NDEKTSV4RRFFQ69G5FAV", folder: project, closing: true };
    return null;
  }

  function setUp(project: string, role = "planner"): string {
    const init = tmb(["init", "--host", adapter.id, "--role", role], project);
    // No build of init's outlives the test.
    buildGraphsAt(project, env);
    writeSettings(project, { base_branch: "main", checks: ["true"] });
    return init;
  }

  let shared: string | undefined;

  /**
   * The host's one project, set up by the first test that asks, for tests that only read it or whose writes no
   * other test here looks at. Such a test names its own tasks and reads only the rows it added, so it passes
   * alone, in any order and after another failed. A test of the runs or the session's role, or one that
   * changes the wiring or breaks the record, sets up its own.
   */
  function sharedProject(): string {
    if (shared === undefined) {
      const project = newProject();
      setUp(project);
      shared = project;
    }
    return shared;
  }

  /** The allowed calls that name the task, each with the host of its session. */
  const allowedOn = (project: string, task: string) =>
    withStore(project, (store) => allowedGateCallsOf(store).filter((call) => call.taskId === task).map(({ type, sessionId }) => ({ type, host: sessionId === null ? null : store.getSession(sessionId)!.host })));

  /** Reads the gate decisions made in the project after this call. */
  function newGateDecisions(project: string) {
    const all = () => withStore(project, (store) => gateDecisionsOf(store));
    const earlier = new Set(all().map((row) => row.id));
    return () => all().filter((row) => !earlier.has(row.id));
  }

  describe(`${adapter.name} (${adapter.id}): the adapter contract`, () => {
    test("detect finds the host's program on the path it is given, and nothing on an empty one", () => {
      const empty = mkdtempSync(path.join(scratch, "empty-path-"));
      expect(adapter.detect(empty)).toEqual({ installed: false });
      const found = adapter.detect(harness.fakeHost(mkdtempSync(path.join(scratch, "host-"))));
      expect(found.installed).toBe(true);
      expect(found.version).toMatch(/^\d+\.\d+\.\d+/);
    });

    test("limits name only tmb events, the session start on every supported host, and the harness raises exactly those", () => {
      expect(adapter.limits.events.every((type) => (TMB_EVENT_TYPES as readonly string[]).includes(type))).toBe(true);
      // A host set up only to be tried may wire no hook yet; a supported one always raises the session start.
      if (SUPPORTED_HOST_IDS.includes(adapter.id)) expect(adapter.limits.events).toContain("session-start");
      const project = sharedProject();
      const samples: Record<string, ContractEvent> = {
        "session-start": { type: "session-start" },
        "before-agent-start": { type: "before-agent-start", role: "reviewer", prompt: "review" },
        "agent-start-failed": { type: "agent-start-failed", role: "reviewer", prompt: "review" },
        "after-agent-stop": { type: "after-agent-stop", role: "reviewer" },
        "agent-tool-call": { type: "agent-tool-call", role: "reviewer", agentId: "agent-1" },
        "worker-in-folder": { type: "worker-in-folder", task: "01ARZ3NDEKTSV4RRFFQ69G5FAV", folder: project },
        "main-agent-prompt": { type: "main-agent-prompt", prompt: "go on", folder: project },
      };
      for (const type of TMB_EVENT_TYPES) {
        const raised = harness.hookCall(project, samples[type]!) !== null;
        expect({ type, raised }).toEqual({ type, raised: adapter.limits.events.includes(type) });
      }
    });

    test("init writes the record, a second init changes nothing, and remove gives back the Human's files and keeps the record", () => {
      const project = newProject();
      harness.seedHumanFiles(project);
      const gitignore = path.join(project, ".gitignore");
      writeFileSync(gitignore, "node_modules/\n");
      const before = snapshot(project);

      setUp(project);
      const afterSetup = snapshot(project);
      expect(afterSetup).not.toEqual(before);
      expect(withStore(project, () => true)).toBe(true);

      setUp(project);
      expect(snapshot(project)).toEqual(afterSetup);

      human(["remove", path.basename(project), "--host", adapter.id], project);
      const afterRemove = snapshot(project);
      // init and remove never edit .gitignore; remove leaves only the record's line, which stays with the record, in the repo's exclude file.
      expect(excludeLines(project)).toEqual(["/.tmb/"]);
      delete afterRemove[".git/info/exclude"];
      delete before[".git/info/exclude"];
      expect(afterRemove).toEqual(before);
      expect(readdirSync(path.dirname(projectDbPath(project)))).toContain(path.basename(projectDbPath(project)));
      // The code-graph command shares the graph file, so remove keeps it.
      expect(existsSync(graphDbPath(project))).toBe(true);
    });

    test("the session start the host raises is answered with the planner's role and the open work", () => {
      if (!adapter.limits.events.includes("session-start")) return;
      const project = sharedProject();
      const answer = raise(project, { type: "session-start" });
      expect(answer.deny).toBeNull();
      expect(answer.context).toContain("bro");
      expect(answer.context).toContain(OPEN_WORK_HEADING);
    });

    test("the registered tool server answers, and what it records names this host", async () => {
      const project = sharedProject();
      const server = harness.toolServer(project);
      const client = new Client({ name: "adapter-contract", version: "0.0.0" });
      await client.connect(new StdioClientTransport({ command: server.command, args: server.args, cwd: project, env, stderr: "pipe" }));
      try {
        const tools = await client.listTools();
        expect(tools.tools.map((tool) => tool.name)).toContain("issue_create");
        const result = (await client.callTool({ name: "issue_create", arguments: { title: "From the contract" } })) as { content: { text: string }[] };
        const issue = JSON.parse(result.content[0]!.text) as { id: string };
        expect(withStore(project, (store) => store.getIssue(issue.id)?.createdBy)).toEqual({ kind: "agent", role: "planner", host: adapter.id });
      } finally {
        await client.close();
      }
    });

    test("a guarded action is denied in the host's own terms, an allowed one goes through, and only the refusal is a gate decision, under this host", () => {
      if (!adapter.limits.events.includes("before-agent-start")) return;
      const project = newProject();
      setUp(project);
      const added = newGateDecisions(project);
      const planner = { kind: "agent", role: "planner", host: adapter.id } as const;
      const title = "Fix the activity list";
      const worktree = mkdtempSync(path.join(project, "worker-"));
      const { task, spawnName } = withStore(project, (store) => {
        const issueId = store.createIssue(planner, { title });
        const task = store.appendTask(planner, { issueId, title, spec: "{}", state: "in_progress", worktree });
        const spawnName = adapter.spawnName === undefined ? undefined : nameSpawn(store, adapter.spawnName, { kind: "task", id: task, title });
        return { task, spawnName };
      });
      const start = { type: "before-agent-start", role: "worker", prompt: `task_id=${task}\n${title}`, spawnName } as const;
      const antigravity = adapter.id === "antigravity";
      const guardedStart = { ...start, ...(antigravity ? { sessionModel: "gemini-4-neon-medium" } : {}) };
      if (antigravity) {
        const workerFile = path.join(project, ".agents", "agents", "worker.md");
        expect(readFileSync(workerFile, "utf8")).toContain("model: inherit");
        const pair = { model: "neon", effort: "medium" };
        writeSettings(project, { role_models: { antigravity: { worker: { ...pair, range: [pair, pair] } } } });
        expect(raise(project, start).deny).toContain('"gemini-helium-low" at "low" effort is outside its range');
        expect(raise(project, { ...start, sessionModel: "gemini-4-neon-low" }).deny).toContain('"gemini-4-neon-low" at "low" effort is outside its range');
        const savedFile = `${workerFile}.saved`;
        renameSync(workerFile, savedFile);
        try {
          expect(raise(project, guardedStart).deny).toContain("does not establish its model and effort");
        } finally {
          renameSync(savedFile, workerFile);
        }
        expect(withStore(project, (store) => store.listTaskRuns(task))).toHaveLength(0);
      }
      const denied = raise(project, { ...guardedStart, prompt: "fix the bug", spawnName: undefined }).deny;
      if (adapter.spawnName === undefined) expect(denied).toContain("task_id=<id>");
      else {
        expect(denied).toContain("copy the titled `spawnName`");
        expect(denied).toContain(`\`${spawnName}\` (${title})`);
        expect(denied).not.toContain(task);
      }
      expect(raise(project, guardedStart).deny).toBeNull();
      if (antigravity) expect(withStore(project, (store) => store.listTaskRuns(task)[0])).toMatchObject({ requestedModel: "gemini-4-neon-medium", effort: "medium" });
      const decisions = added();
      expect(decisions.map((row) => row.decision)).toEqual(antigravity ? ["deny", "deny", "deny", "deny"] : ["deny"]);
      expect(decisions.length).toBeGreaterThan(0);
      for (const decision of decisions) expect(decision.createdBy).toMatchObject({ kind: "agent", host: adapter.id });
    });

    test("a worker's close from inside another open task's worktree is denied in the host's own terms; from its own it goes through", () => {
      if (!adapter.limits.events.includes("worker-in-folder")) return;
      // A host that names no agent on a call cannot tell a worker's close from its main agent's, which the engine judges as the host's role.
      if (!adapter.limits.namesAgentOnToolCall) return;
      const project = sharedProject();
      const planner = { kind: "agent", role: "planner", host: adapter.id } as const;
      const [a, b] = ["Export activity", "Render totals"].map((title) => {
        const worktree = mkdtempSync(path.join(project, "worker-"));
        const id = withStore(project, (store) => store.appendTask(planner, { issueId: store.createIssue(planner, { title }), title, spec: "{}", state: "in_progress", worktree }));
        return { id, title, worktree };
      });
      const denied = raise(project, { type: "worker-in-folder", task: a!.id, folder: b!.worktree, closing: true }).deny;
      expect(denied).toContain(`the worktree for “${b!.title}” and may not close “${a!.title}”`);
      expect(denied).not.toContain(b!.id);
      expect(raise(project, { type: "worker-in-folder", task: a!.id, folder: b!.worktree }).deny).toBeNull();
      expect(raise(project, { type: "worker-in-folder", task: a!.id, folder: a!.worktree, closing: true }).deny).toBeNull();
    });

    test("a worker naming its task from the task's own folder goes through, and the newest allowed call is kept under this host", () => {
      if (!adapter.limits.events.includes("worker-in-folder")) return;
      const project = sharedProject();
      const planner = { kind: "agent", role: "planner", host: adapter.id } as const;
      const worktree = mkdtempSync(path.join(project, "wt-"));
      const task = withStore(project, (store) => store.appendTask(planner, { issueId: store.createIssue(planner, { title: "t" }), title: "t", spec: "{}", state: "in_progress", worktree }));
      const added = newGateDecisions(project);
      expect(raise(project, { type: "worker-in-folder", task, folder: worktree }).deny).toBeNull();
      expect(raise(project, { type: "worker-in-folder", task, folder: worktree, closing: true }).deny).toBeNull();
      expect(added()).toEqual([]);
      expect(allowedOn(project, task)).toEqual([{ type: "worker-in-folder", host: adapter.id }]);
    });

    test("a main session started in a task's worktree with the task's start line is that task's worker until it stops", () => {
      const project = newProject();
      setUp(project);
      const planner = { kind: "agent", role: "planner", host: adapter.id } as const;
      const worktree = mkdtempSync(path.join(project, "wt-"));
      const task = withStore(project, (store) => store.appendTask(planner, { issueId: store.createIssue(planner, { title: "t" }), title: "t", spec: "{}", state: "in_progress", worktree }));
      const prompt = `task_id=${task}\nRead your brief.`;

      if (harness.hookCall(project, { type: "main-agent-prompt", prompt, folder: worktree })!.command !== harness.hookCall(project, { type: "session-start" })!.command) {
        const started = raise(project, { type: "session-start", folder: worktree }).context!;
        expect(started).toContain(task);
        expect(started).not.toContain(OPEN_WORK_HEADING);
      }
      // A host may raise one hook twice.
      expect(raise(project, { type: "main-agent-prompt", prompt, folder: worktree }).context).toStartWith(`task_id=${task}\n`);
      raise(project, { type: "main-agent-prompt", prompt, folder: worktree });
      const runs = () => withStore(project, (store) => store.listTaskRuns(task));
      expect(runs()).toHaveLength(1);
      expect(runs()[0]).toMatchObject({ role: "worker", host: adapter.id, sessionId: expect.any(String), endedAt: null });

      raise(project, { type: "main-agent-stop", folder: worktree });
      raise(project, { type: "main-agent-stop", folder: worktree });
      expect(runs()).toHaveLength(1);
      expect(runs()[0]).toMatchObject({ outcome: "stopped", endedAt: expect.any(String) });
      expect(withStore(project, (store) => store.getTask(task)!.state)).toBe("in_progress");
    });

    test("a reviewer started and stopped through the host is recorded as one run of this host", () => {
      if (!adapter.limits.events.includes("before-agent-start")) return;
      const project = newProject();
      setUp(project);
      const planner = { kind: "agent", role: "planner", host: adapter.id } as const;
      const title = "fix/activity-list";
      const base = git(project, "rev-parse", "HEAD");
      const { feature, spawnName } = withStore(project, (store) => {
        const feature = store.createFeature(planner, { name: title, baseBranch: "main", baseCommit: base });
        const spawnName = adapter.spawnName === undefined ? undefined : nameSpawn(store, adapter.spawnName, { kind: "feature", id: feature, title });
        return { feature, spawnName };
      });
      if (adapter.id === "antigravity") {
        const pair = { model: "helium", effort: "low" };
        writeSettings(project, { role_models: { antigravity: { reviewer: { ...pair, range: [pair, pair] } } } });
      }
      expect(raise(project, { type: "before-agent-start", role: "reviewer", prompt: `feature=${title}\nReview the branch.`, spawnName }).deny).toBeNull();
      const open = withStore(project, (store) => store.openRuns("reviewer"));
      expect(open).toHaveLength(1);
      expect(open[0]!.featureId).toBe(feature);
      if (adapter.id === "antigravity") expect(open[0]).toMatchObject({ requestedModel: "gemini-helium-low", effort: "low" });
      // The harness does not say the payload's session id, so the run names some session of this host (trustmybot/tmb#63).
      expect(open[0]!.createdBy).toEqual({ kind: "agent", role: "reviewer", host: adapter.id, session: expect.any(String) });
      if (adapter.limits.events.includes("after-agent-stop")) {
        raise(project, { type: "after-agent-stop", role: "reviewer", spawnName });
        expect(withStore(project, (store) => store.openRuns("reviewer"))).toHaveLength(0);
      }
    });

    test("set up as the reviewer, the host's main agent is briefed and run as the reviewer", () => {
      if (!adapter.limits.events.includes("session-start")) return;
      const project = newProject();
      setUp(project, "reviewer");
      const started = raise(project, { type: "session-start" });
      expect(started.context).toContain(AWAITING_REVIEW_HEADING);
      expect(started.context).not.toContain(OPEN_WORK_HEADING);
      const open = () => withStore(project, (store) => store.openRuns("reviewer"));
      expect(open().map((run) => run.createdBy)).toEqual([{ kind: "agent", role: "reviewer", host: adapter.id, session: expect.any(String) }]);

      // A host with no session end event, such as agy, leaves the run to the lease.
      if (harness.hookCall(project, { type: "session-end" }) === null) return;
      expect(raise(project, { type: "session-end" }).deny).toBeNull();
      expect(open()).toHaveLength(0);
    });

    test("a record tmb cannot read denies, and bad input never breaks the host's session", () => {
      const project = newProject();
      const event = guardedEvent(project);
      if (event === null) return;
      setUp(project);
      const dbFile = projectDbPath(project);
      for (const suffix of ["-wal", "-shm"]) rmSync(dbFile + suffix, { force: true });
      writeFileSync(dbFile, "this is not a database, only text long enough to look like a header");
      if (adapter.limits.canDenyToolCall) expect(raise(project, event).deny).toContain("cannot read the project's record");

      const call = harness.hookCall(project, event)!;
      const garbled = spawnSync(call.command, { shell: true, cwd: project, env: { ...env, ...call.env }, input: "{not json", encoding: "utf8", timeout: 30_000 });
      expect(garbled.status).toBe(0);
      expect(garbled.stdout).toBe("");
    });
  });
}

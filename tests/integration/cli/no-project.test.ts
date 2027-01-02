// tmb where there may be no project: in a folder with none, every host's hooks say nothing and the tool
// server offers no tool, and neither writes a file; from a subfolder or a linked worktree of a
// project, and with a damaged record, both answer as in the project.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { TMB_HOOKS as ANTIGRAVITY_HOOKS } from "../../../src/adapters/antigravity/hooks-json.ts";
import { TMB_HOOKS as CLAUDE_CODE_HOOKS } from "../../../src/adapters/claude-code/settings.ts";
import { TMB_HOOKS as CODEX_HOOKS } from "../../../src/adapters/codex/hooks-json.ts";
import { HOST_ADAPTERS } from "../../../src/adapters/index.ts";
import { OPEN_WORK_HEADING, projectDbPath, version } from "../../../src/engine/index.ts";
import { SERVER_ICONS } from "../../../src/engine/tools/server-icons.ts";
import { pathWithFakeClaude } from "../../lib/fake-host.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { withParentClimb } from "../../lib/test-flag.ts";
import { buildGraphsAt } from "../../lib/first-graph.ts";

setDefaultTimeout(30_000);

const CLI = path.join(REPO_ROOT, "src", "cli", "index.ts");

/** Each host's hooks, what it reads as nothing to say, and a tool call its pre-tool hook judges. */
const HOSTS = [
  { id: "claude-code", hooks: CLAUDE_CODE_HOOKS, nothing: "", toolCall: { tool_name: "Agent", tool_input: { subagent_type: "worker", prompt: "go" } } },
  { id: "codex", hooks: CODEX_HOOKS, nothing: "", toolCall: { tool_name: "spawn_agent", tool_input: { agent_type: "worker", message: "go" } } },
  { id: "antigravity", hooks: ANTIGRAVITY_HOOKS, nothing: "{}\n", toolCall: { toolCall: { name: "define_subagent", args: {} } } },
] as const;

let scratch: string;
let state: string;
let env: Record<string, string>;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-no-project-")));
  state = path.join(scratch, "state");
  mkdirSync(state);
  writeFileSync(path.join(state, "tools.json"), JSON.stringify({ install: false }));
  env = withParentClimb({
    ...(process.env as Record<string, string>),
    HOME: path.join(scratch, "home"),
    XDG_CONFIG_HOME: path.join(scratch, "no-xdg"),
    GIT_CONFIG_GLOBAL: path.join(scratch, "no-gitconfig"),
    PATH: pathWithFakeClaude(scratch),
    TMB_STATE_DIR: state,
    TMB_NO_UPDATE: "1",
  });
});

afterEach(() => rmSync(scratch, { recursive: true, force: true }));

function run(cwd: string, command: string, args: readonly string[], input?: string) {
  const { status, stdout, stderr } = spawnSync(command, args, { cwd, env, input, encoding: "utf8", timeout: 30_000 });
  return { status, stdout, stderr };
}

function hook(host: string, event: string, cwd: string, fields: object = {}) {
  return run(cwd, process.execPath, [CLI, "hook", event, "--host", host], JSON.stringify({ cwd, session_id: "s1", conversationId: "s1", ...fields }));
}

function newFolder(name: string): string {
  const folder = path.join(scratch, name);
  mkdirSync(folder);
  return folder;
}

function newProject(): string {
  const project = newFolder("project");
  const git = (...args: string[]) => expect(run(project, "git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args]).status).toBe(0);
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "first");
  expect(run(project, process.execPath, [CLI, "init", "--host", "claude-code"]).status).toBe(0);
  // No build of init's outlives the test.
  buildGraphsAt(project, env);
  return project;
}

/** Every path under the folder, with each file's bytes. */
function contents(folder: string): Record<string, string | null> {
  return Object.fromEntries(
    readdirSync(folder, { recursive: true, withFileTypes: true }).map((entry) => {
      const full = path.join(entry.parentPath, entry.name);
      return [path.relative(folder, full), entry.isFile() ? readFileSync(full, "base64") : null];
    }),
  );
}

/** Runs `use` with a client connected to `tmb mcp --host <host>` started in `cwd`; connecting sends initialize. */
async function withServer<T>(host: string, cwd: string, use: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ name: "no-project-test", version: "0.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, "mcp", "--host", host], cwd, env, stderr: "pipe" }));
  try {
    return await use(client);
  } finally {
    await client.close();
  }
}

const toolNames = (client: Client) => client.listTools().then(({ tools }) => tools.map((tool) => tool.name));

test("every host is covered", () => {
  expect(HOSTS.map((host) => host.id as string).sort()).toEqual(HOST_ADAPTERS.map((adapter) => adapter.id).sort());
});

for (const { id, hooks, nothing, toolCall } of HOSTS) {
  describe(id, () => {
    test("in a folder with no project, every hook gives the host's no-op answer and writes nothing", () => {
      // The feedback program's first-run notice is one of the things a session start must not send or note.
      delete env.TMB_NO_FEEDBACK;
      const folder = newFolder("empty");
      const before = contents(state);
      for (const { name } of hooks) expect({ name, ...hook(id, name, folder, toolCall) }).toEqual({ name, status: 0, stdout: nothing, stderr: "" });
      expect(contents(folder)).toEqual({});
      expect(contents(state)).toEqual(before);
    });

    test("in a folder with no project, the server lists no tool, sends no instructions and writes nothing, as an installed build too", async () => {
      const folder = newFolder("empty");
      // Names a file to update, so this run from source would start a front and take a session lease.
      env.TMB_UPDATE_FILE = path.join(scratch, "installed-tmb");
      const before = contents(state);
      await withServer(id, folder, async (client) => {
        expect(client.getServerVersion()).toEqual({ name: "tmb", version, icons: SERVER_ICONS });
        expect(client.getInstructions()).toBeUndefined();
        expect(await toolNames(client)).toEqual([]);
        expect(contents(state)).toEqual(before);
      });
      expect(contents(folder)).toEqual({});
      expect(contents(state)).toEqual(before);
    });

    test("from a project's subfolder and a linked worktree, the session start briefs and the server lists tmb's tools", async () => {
      const project = newProject();
      const subfolder = path.join(project, "src");
      mkdirSync(subfolder);
      const worktree = path.join(scratch, "worktree");
      expect(run(project, "git", ["worktree", "add", "-q", worktree, "-b", "side"]).status).toBe(0);
      for (const folder of [subfolder, worktree]) {
        const started = hook(id, "session-start", folder);
        expect(started.status).toBe(0);
        expect(started.stdout).toContain(OPEN_WORK_HEADING);
        if (id === "codex") expect(started.stdout).toContain(`${OPEN_WORK_HEADING}\n\nNo open issues.`);
        expect(await withServer(id, folder, toolNames)).toContain("task_brief");
      }
    });

    test("a damaged record is still named by the session start and by a tool call", async () => {
      const project = newProject();
      for (const suffix of ["-wal", "-shm"]) rmSync(projectDbPath(project) + suffix, { force: true });
      writeFileSync(projectDbPath(project), "not a database, just text long enough for a header");
      expect(hook(id, "session-start", project).stdout).toContain("is not a readable SQLite database");
      const answer = await withServer(id, project, (client) => client.callTool({ name: "issue_list", arguments: {} }));
      expect(answer.isError).toBe(true);
      expect(JSON.stringify(answer.content)).toContain("is not a readable SQLite database");
    });
  });
}

test("an input the adapter cannot read is reported as before, with no answer", () => {
  const garbled = run(newFolder("empty"), process.execPath, [CLI, "hook", "session-start"], "{not json");
  expect(garbled).toMatchObject({ status: 0, stdout: "" });
  expect(garbled.stderr).toStartWith("tmb hook: ");
});

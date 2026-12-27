// `tmb init` then `tmb remove` as separate processes: init writes the three registrations
// (the tool server, the role files, the event hooks) and the record; remove takes back only
// what init added and leaves every file the Human wrote as it was.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isTmbHookCommand, TMB_HOOKS } from "../../../src/adapters/claude-code/settings.ts";
import { projectDbPath, SUBAGENT_ROLES } from "../../../src/engine/index.ts";
import { initLog } from "../../lib/init-log.ts";
import { pathWithFakeClaude, privateTmbEntry } from "../../lib/fake-host.ts";
import { excludeLines, statusLines } from "../../lib/git.ts";
import { asHuman } from "../../lib/as-human.ts";
import { roleFiles } from "../../../src/adapters/claude-code/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { withParentClimb } from "../../lib/test-flag.ts";
import { humanTmb } from "../../lib/tmb-command.ts";
import { buildGraphsAt } from "../../lib/first-graph.ts";

setDefaultTimeout(30_000);

const ROOT = REPO_ROOT;
const CLI = path.join(ROOT, "src", "cli", "index.ts");
const ROLE_NAMES = SUBAGENT_ROLES.map((role) => role.name);

const SETTINGS = path.join(".claude", "settings.local.json");
const MCP_JSON = ".mcp.json";
const MINE_AGENT = path.join(".claude", "agents", "mine.md");

let scratch: string;
let env: Record<string, string>;

beforeAll(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-init-remove-")));
  // Keep the machine's git configuration out of the project under test.
  env = {
    ...(process.env as Record<string, string>),
    XDG_CONFIG_HOME: path.join(scratch, "no-xdg"),
    GIT_CONFIG_GLOBAL: path.join(scratch, "no-gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    PATH: pathWithFakeClaude(scratch),
  };
  delete env.CLAUDE_PROJECT_DIR;
  // A handed-over tmb (one running the checks at a task's close) would wire the project to the installed tmb, not the code under test.
  delete env.TMB_HANDED_OVER;
  delete env.TMB_INSTALLED_FILE;
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Runs a step only the Human may take, on a terminal where the Human types yes; returns what the terminal showed. */
function human(args: string[], cwd: string): string {
  return humanTmb(args, cwd, env);
}

function tmb(args: string[], cwd: string): string {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: "utf8", timeout: 30_000 });
  // The graph is there for the test, and no build of init's outlives it.
  if (args[0] === "init" && result.status === 0) buildGraphsAt(cwd, env);
  if (result.status !== 0) throw new Error(`tmb ${args.join(" ")} exited ${result.status}: ${result.stderr}`);
  return result.stdout;
}

function newGitProject(): string {
  const project = mkdtempSync(path.join(scratch, "project-"));
  expect(spawnSync("git", ["init", "-q", "-b", "trunk"], { cwd: project, env, timeout: 10_000 }).status).toBe(0);
  return project;
}

/** Runs `tmb init`, which writes the engine's subagent roles among the rest. */
function setUp(project: string): void {
  tmb(["init"], project);
  const out = initLog(project);
  for (const name of ROLE_NAMES) expect(out).toContain(`Wrote the ${name} role to ${path.relative(project, roleFiles.filePath(project, name))}.`);
}

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
}

/** Every hook command in a settings object, from every event and group. */
function hookCommands(settings: Record<string, unknown>): unknown[] {
  const hooks = (settings.hooks ?? {}) as Record<string, { hooks?: { command?: unknown }[] }[]>;
  return Object.values(hooks).flatMap((groups) => groups.flatMap((group) => (group.hooks ?? []).map((hook) => hook.command)));
}

/** The tmb hook names wired in the settings, by host event. */
function tmbHooksByEvent(settings: Record<string, unknown>): Record<string, string[]> {
  const hooks = (settings.hooks ?? {}) as Record<string, { hooks?: { command?: unknown }[] }[]>;
  const wired: Record<string, string[]> = {};
  for (const [event, groups] of Object.entries(hooks)) {
    const names = groups.flatMap((group) => (group.hooks ?? []).map((hook) => hook.command)).filter((command) => isTmbHookCommand(command));
    if (names.length > 0) wired[event] = names.map((command) => String(command).split(" hook ").at(-1)!);
  }
  return wired;
}

/** Each Claude Code hook event tmb wires, with the names of its hooks there, in wiring order. */
function wiredByEvent(): Record<string, string[]> {
  const wired: Record<string, string[]> = {};
  for (const hook of TMB_HOOKS) wired[hook.hookEvent] = [...(wired[hook.hookEvent] ?? []), hook.name];
  return wired;
}

function noTmbHookLeft(project: string): void {
  const file = path.join(project, SETTINGS);
  if (!existsSync(file)) return;
  expect(hookCommands(readJson(file)).filter((command) => isTmbHookCommand(command))).toEqual([]);
}

describe("tmb init on a fresh project", () => {
  test("writes the tool server registration, the role registration, the three event hooks and the database", () => {
    const project = newGitProject();
    setUp(project);

    expect(existsSync(path.join(project, MCP_JSON))).toBe(false);
    expect(privateTmbEntry(project)).toMatchObject({ command: process.execPath, args: [CLI, "mcp", "--host", "claude-code"] });

    const settings = readJson(path.join(project, SETTINGS));
    expect(settings.enabledMcpjsonServers).toBeUndefined();
    expect(tmbHooksByEvent(settings)).toEqual(wiredByEvent());

    expect(readdirSync(path.join(project, ".claude", "agents")).sort()).toEqual(["curator.md", "reviewer.md", "worker.md"]);
    // Nothing of tmb's shows in the repo: git status is empty and no .gitignore was written.
    expect(statusLines(project)).toEqual([]);
    expect(existsSync(path.join(project, ".gitignore"))).toBe(false);
    for (const role of SUBAGENT_ROLES) expect(readFileSync(roleFiles.filePath(project, role.name), "utf8")).toContain(role.prompt.trim());

    tmb(["init", "--host", "claude-code"], project);
    const again = initLog(project);
    tmb(["init"], project);
    expect(initLog(project)).toContain("already set up here; nothing to add");
    for (const name of ROLE_NAMES) expect(again).toContain(`${path.relative(project, roleFiles.filePath(project, name))} already holds the ${name} role; nothing to change.`);

    expect(projectDbPath(project)).toBe(path.join(project, ".tmb", "trajectory.db"));
    expect(existsSync(projectDbPath(project))).toBe(true);
  });
});

describe("tmb remove", () => {
  test("in a project seeded with the Human's files, restores each of them and keeps the record", () => {
    const project = newGitProject();
    const humanSettings = {
      permissions: { allow: ["Bash(npm test)"], deny: ["Read(./.env)"] },
      enabledMcpjsonServers: ["mine"],
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: "echo hello from the Human" }] }],
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "./scripts/check-bash.sh" }] }],
      },
    };
    const humanMcp = { mcpServers: { mine: { command: "my-server", args: ["--stdio"] } } };
    const humanAgent = "---\nname: mine\ndescription: The user's own agent\n---\n\nHelp me.\n";
    const humanGitignore = "node_modules/\n# the Human's comment\ndist\n";

    mkdirSync(path.join(project, ".claude", "agents"), { recursive: true });
    writeFileSync(path.join(project, SETTINGS), JSON.stringify(humanSettings, null, 2));
    const mcpText = JSON.stringify(humanMcp);
    writeFileSync(path.join(project, MCP_JSON), mcpText);
    writeFileSync(path.join(project, MINE_AGENT), humanAgent);
    writeFileSync(path.join(project, ".gitignore"), humanGitignore);
    const agentBytes = readFileSync(path.join(project, MINE_AGENT));

    setUp(project);
    // Setup did wire itself in beside the Human's own entries, so remove has something to take back.
    expect(tmbHooksByEvent(readJson(path.join(project, SETTINGS)))).toEqual(wiredByEvent());
    expect(privateTmbEntry(project)).toBeDefined();
    expect(readFileSync(path.join(project, MCP_JSON), "utf8")).toBe(mcpText);

    human(["remove", path.basename(project)], project);

    expect(readJson(path.join(project, SETTINGS))).toEqual(humanSettings);
    expect(readFileSync(path.join(project, MCP_JSON), "utf8")).toBe(mcpText);
    expect(privateTmbEntry(project)).toBeUndefined();
    expect(readFileSync(path.join(project, MINE_AGENT)).equals(agentBytes)).toBe(true);
    expect(readdirSync(path.join(project, ".claude", "agents"))).toEqual(["mine.md"]);
    noTmbHookLeft(project);
    // The record is the Human's data: remove keeps it, and its .git/info/exclude line; init never touched .gitignore.
    expect(existsSync(projectDbPath(project))).toBe(true);
    expect(readFileSync(path.join(project, ".gitignore"), "utf8")).toBe(humanGitignore);
    expect(excludeLines(project)).toEqual(["/.tmb/"]);
  });

  test("after init on a fresh project, takes out the private tool server and leaves no tmb hook", () => {
    const project = newGitProject();
    setUp(project);
    expect(privateTmbEntry(project)).toBeDefined();

    human(["remove", path.basename(project)], project);

    expect(privateTmbEntry(project)).toBeUndefined();
    for (const name of ROLE_NAMES) expect(existsSync(roleFiles.filePath(project, name))).toBe(false);
    noTmbHookLeft(project);
    expect(existsSync(projectDbPath(project))).toBe(true);
  });
});

describe("tmb remove and tmb purge name the project they run in", () => {
  // These run tmb from a subfolder, which climbs to the project only without the test flag.
  const refused = (args: string[], cwd: string) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: withParentClimb(env), encoding: "utf8", timeout: 30_000 });

  test("with no name, a path or another name, each is refused and changes nothing; the refusal names the project found", () => {
    const project = newGitProject();
    setUp(project);
    const name = path.basename(project);
    const sub = path.join(project, "src");
    mkdirSync(sub);
    for (const command of ["remove", "purge"]) {
      for (const args of [[command], [command, "."], [command, project]]) {
        const result = refused(args, sub);
        expect({ args, status: result.status }).toEqual({ args, status: 2 });
        expect(result.stderr).toContain(`the project here is ${project}: run tmb ${command} ${name}`);
      }
      const other = refused([command, "backend"], sub);
      expect(other.status).toBe(1);
      expect(other.stderr).toContain(`the project here is ${project}, whose home folder is named ${name}, not backend`);
    }
    const outside = mkdtempSync(path.join(scratch, "outside-"));
    expect(refused(["purge", path.basename(outside)], outside).stderr).toContain("is in no tmb project");
    expect(existsSync(projectDbPath(project))).toBe(true);
    expect(privateTmbEntry(project)).toBeDefined();
  });

  test("purge, from a subfolder, asks a question naming the full home folder, removes tmb's wiring and deletes the record for good", () => {
    const project = newGitProject();
    setUp(project);
    const sub = path.join(project, "src");
    mkdirSync(sub);
    const result = asHuman(process.execPath, [CLI, "purge", path.basename(project)], { cwd: sub, env: withParentClimb(env) });
    expect(result.status).toBe(0);
    expect(result.output).toContain(`Project folder: ${project}. Its record there cannot be recovered.`);
    expect(result.output).toContain("it cannot be recovered");
    expect(existsSync(path.join(project, ".tmb"))).toBe(false);
    expect(privateTmbEntry(project)).toBeUndefined();
    noTmbHookLeft(project);
  });
});

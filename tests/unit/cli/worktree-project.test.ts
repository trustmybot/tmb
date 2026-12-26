// The command line and the tool server from a linked worktree beside a set-up repo or workspace: they
// act on the main folder's record and graph, and init there changes nothing. Each runs as a child
// without the test flag, on a machine of its own.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { signedOutGh } from "../../lib/fake-gh.ts";
import { fakeClaudeFolder } from "../../lib/fake-host.ts";
import { buildGraphsAt } from "../../lib/first-graph.ts";

setDefaultTimeout(30_000);

const CLI = path.resolve(import.meta.dir, "../../../src/cli/index.ts");

let scratch: string;
let env: Record<string, string>;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-cli-worktree-")));
  const bin = path.join(scratch, "bin");
  const state = path.join(scratch, "state");
  mkdirSync(bin);
  mkdirSync(state);
  writeFileSync(path.join(state, "tools.json"), JSON.stringify({ install: false }));
  env = {
    PATH: `${signedOutGh(scratch).bin}${path.delimiter}${fakeClaudeFolder(scratch)}${path.delimiter}${bin}${path.delimiter}/usr/bin${path.delimiter}/bin`,
    HOME: path.join(scratch, "home"),
    XDG_STATE_HOME: path.join(scratch, "xdg-state"),
    XDG_CACHE_HOME: path.join(scratch, "xdg-cache"),
    XDG_CONFIG_HOME: path.join(scratch, "xdg-config"),
    CLAUDE_CONFIG_DIR: path.join(scratch, "claude-config"),
    TMB_STATE_DIR: state,
    TMB_NO_UPDATE: "1",
    TMB_NO_FEEDBACK: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
});

afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const run = (dir: string, command: string, ...args: string[]) => spawnSync(command, args, { cwd: dir, env, encoding: "utf8" });
const tmb = (dir: string, ...args: string[]) => {
  const result = run(dir, process.execPath, CLI, ...args);
  // The graph is there for the test, and no build of init's outlives it.
  if (args[0] === "init" && result.status === 0) buildGraphsAt(dir, env);
  return result;
};

function repoAt(dir: string): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "a.ts"), "export function pick() {}\n");
  run(dir, "git", "init", "-q", "-b", "main");
  run(dir, "git", "add", "-A");
  run(dir, "git", "commit", "-q", "-m", "first");
  return dir;
}

function worktreeOf(repo: string): string {
  const wt = path.join(scratch, "wt");
  run(repo, "git", "worktree", "add", "-q", wt, "-b", "side");
  return wt;
}

/** The files that define `name`, as a code_graph_symbol call run in `dir` answers them. */
async function symbolPaths(dir: string, name: string, args: Record<string, unknown> = {}): Promise<string[]> {
  const { result } = JSON.parse(await toolCall(dir, "code_graph_symbol", { name, role: "planner", ...args })) as { result: { content: { text: string }[] } };
  return (JSON.parse(result.content[0]!.text) as { cards: { symbol: { path: string } }[] }).cards.map((card) => card.symbol.path);
}

/** The tool server's answer to one tool call, run in `dir`. */
async function toolCall(dir: string, name: string, args: Record<string, unknown>): Promise<string> {
  const server = spawn(process.execPath, [CLI, "mcp", "--host", "claude-code"], { cwd: dir, env, stdio: ["pipe", "pipe", "ignore"] });
  try {
    const send = (message: object) => server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
    send({ method: "notifications/initialized" });
    send({ id: 2, method: "tools/call", params: { name, arguments: args } });
    let text = "";
    for await (const chunk of server.stdout) {
      text += chunk;
      const answer = text.split("\n").slice(0, -1).find((line) => JSON.parse(line).id === 2);
      if (answer !== undefined) return answer;
    }
    return text;
  } finally {
    server.kill();
  }
}

describe("a linked worktree beside a set-up repo", () => {
  test("the tool server answers from the main folder's graph, and no second one is made", async () => {
    const repo = repoAt(path.join(scratch, "repo"));
    expect(tmb(repo, "init", "--host", "claude-code").status).toBe(0);
    const wt = worktreeOf(repo);
    expect(await symbolPaths(wt, "pick")).toEqual(["a.ts"]);
    expect(existsSync(path.join(wt, ".tmb"))).toBe(false);
  });

  test("init says whose project it uses and changes nothing", () => {
    const repo = repoAt(path.join(scratch, "repo"));
    tmb(repo, "init", "--host", "claude-code");
    const wt = worktreeOf(repo);
    const before = [readdirSync(wt).sort(), readdirSync(repo).sort()];
    const said = tmb(wt, "init", "--host", "claude-code");
    expect(said.status).toBe(0);
    expect(said.stdout).toBe(`This folder is a linked worktree of ${repo}, whose tmb project it already uses; there is nothing to set up.\n`);
    expect([readdirSync(wt).sort(), readdirSync(repo).sort()]).toEqual(before);
  });
});

describe("the commands that open the record from a linked worktree", () => {
  test("a build, `config` and `tools` act on the main folder's project, and index the base branch, not the worktree", async () => {
    const repo = repoAt(path.join(scratch, "repo"));
    expect(tmb(repo, "init", "--host", "claude-code").status).toBe(0);
    const wt = worktreeOf(repo);
    writeFileSync(path.join(wt, "b.ts"), "export function onlyInWorktree() {}\n");
    run(wt, "git", "add", "-A");
    run(wt, "git", "commit", "-q", "-m", "side");
    const base = run(repo, "git", "rev-parse", "main").stdout.trim();

    const indexed = tmb(wt, "dashboard", "--build-graph");
    expect(indexed.stderr).toBe("");
    expect(JSON.parse(indexed.stdout)).toMatchObject({ baseBranch: "main", commit: base, files: 1 });
    expect(await symbolPaths(wt, "onlyInWorktree")).toEqual([]);

    const config = tmb(wt, "config");
    expect(config.status).toBe(0);
    expect(config.stdout).toBe(tmb(repo, "config").stdout);

    const listed = tmb(wt, "tools");
    expect(listed.status).toBe(0);
    expect(listed.stdout).toBe(tmb(repo, "tools").stdout);
    expect(listed.stdout).toContain("typescript");

    // Installs are off on this machine, so nothing is downloaded: the languages are still the project's.
    expect(tmb(wt, "tools", "install").stderr).not.toContain("no indexed code");
    expect(existsSync(path.join(wt, ".tmb"))).toBe(false);
  });

  test("in no project, `tools install <language>` still works and `tools` says there is no record", () => {
    const plain = path.join(scratch, "plain");
    mkdirSync(plain);
    expect(tmb(plain, "tools", "install", "bash").status).toBe(0);
    expect(tmb(plain, "tools").stderr).toContain(`no tmb record in ${plain}`);
  });
});

describe("a linked worktree of a repo whose project is in a subfolder", () => {
  test("the commands find that project from the same subfolder of the worktree", async () => {
    const repo = repoAt(path.join(scratch, "repo"));
    const app = path.join(repo, "packages", "app");
    mkdirSync(app, { recursive: true });
    writeFileSync(path.join(app, "c.ts"), "export function packaged() {}\n");
    run(repo, "git", "add", "-A");
    run(repo, "git", "commit", "-q", "-m", "app");
    expect(tmb(app, "init", "--host", "claude-code").status).toBe(0);
    const inWt = path.join(worktreeOf(repo), "packages", "app");

    expect(await symbolPaths(inWt, "packaged")).toEqual(["c.ts"]);
    for (const args of [["dashboard", "--build-graph"], ["config"], ["tools"]]) expect(tmb(inWt, ...args).status).toBe(0);
    expect(tmb(inWt, "init").stdout).toBe(`This folder is a linked worktree of ${repo}, so it already uses the tmb project in ${app}; there is nothing to set up.\n`);
    expect(existsSync(path.join(inWt, ".tmb"))).toBe(false);
  });
});

describe("a linked worktree of a repo inside a workspace", () => {
  test("a lookup finds the workspace's project, and init names the workspace", async () => {
    const workspace = path.join(scratch, "ws");
    const api = repoAt(path.join(workspace, "api"));
    repoAt(path.join(workspace, "web"));
    expect(tmb(workspace, "init", "--host", "claude-code").status).toBe(0);
    const wt = worktreeOf(api);
    expect(await symbolPaths(wt, "pick", { repo: "api" })).toEqual(["a.ts"]);
    expect(tmb(wt, "init").stdout).toBe(`This folder is a linked worktree of ${api}, so it already uses the tmb project in ${workspace}; there is nothing to set up.\n`);
  });
});

test("a linked worktree of a project in a subfolder is told the folder to work from, never to run init", async () => {
  const repo = path.join(scratch, "repo");
  mkdirSync(path.join(repo, "app"), { recursive: true });
  mkdirSync(path.join(repo, "lib"));
  writeFileSync(path.join(repo, "app/a.ts"), "export function pick() {}\n");
  writeFileSync(path.join(repo, "lib/b.ts"), "export function other() {}\n");
  run(repo, "git", "init", "-q", "-b", "main");
  run(repo, "git", "add", "-A");
  run(repo, "git", "commit", "-q", "-m", "first");
  expect(tmb(path.join(repo, "app"), "init", "--host", "claude-code").status).toBe(0);
  const wt = worktreeOf(repo);
  const elsewhere = `The tmb project of this repo is in ${path.join(repo, "app")}; work from ${path.join(wt, "app")}, its folder in this worktree.`;
  for (const dir of [wt, path.join(wt, "lib")]) {
    for (const args of [["config"], ["tools"], ["dashboard", "--build-graph"]]) {
      const result = tmb(dir, ...args);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(elsewhere);
      expect(result.stderr).not.toContain("init");
    }
    const init = tmb(dir, "init", "--host", "claude-code");
    expect(init.status).toBe(1);
    expect(init.stderr).toContain(`Work from ${path.join(wt, "app")}, or run \`tmb remove\` in ${path.join(repo, "app")} first`);
    const doctor = tmb(dir, "doctor").stdout;
    expect(doctor).toContain(elsewhere);
    expect(doctor).not.toContain("tmb init");
  }
  const served = await toolCall(wt, "code_graph_symbol", { name: "pick", role: "planner" });
  expect(served).toContain(elsewhere);
  expect(served).not.toContain("tmb init");
  expect(await symbolPaths(path.join(wt, "app"), "pick")).toEqual(["a.ts"]);
});

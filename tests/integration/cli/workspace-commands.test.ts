// The record commands typed by hand and the code graph's lookup tools in a workspace
// (trustmybot/tmb#262): a folder `todo/` that is not a repo holds the repos api, tools and notes. Each
// command and each tool server runs as its own process, from the workspace folder or a repo folder.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathWithFakeClaude } from "../../lib/fake-host.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { withParentClimb } from "../../lib/test-flag.ts";
import { openProjectStore } from "../../../src/engine/index.ts";
import { stdoutOf } from "../../lib/tmb-command.ts";
import { buildGraphsAt } from "../../lib/first-graph.ts";

setDefaultTimeout(30_000);

const CLI = path.join(REPO_ROOT, "src", "cli", "index.ts");
const REPOS = ["api", "tools", "notes"];

let scratch: string;
let workspace: string;
let env: Record<string, string>;

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8", timeout: 10_000 });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

function run(args: string[], cwd: string) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: "utf8", timeout: 30_000 });
  // The graph is there for the test, and no build of init's outlives it.
  if (args[0] === "init" && result.status === 0) buildGraphsAt(cwd, env);
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** One tool call on the workspace's tool server, run in `cwd`. */
function callTool(tool: string, input: Record<string, unknown>, cwd = workspace): { isError: boolean; text: string } {
  const call = path.join(REPO_ROOT, "tests", "lib", "call-tool.ts");
  const result = spawnSync(process.execPath, [call, CLI, workspace, tool, JSON.stringify(input)], { cwd, env, encoding: "utf8", timeout: 60_000 });
  if (result.status !== 0) throw new Error(`${tool}: ${result.stdout}${result.stderr}`);
  return JSON.parse(result.stdout) as { isError: boolean; text: string };
}

/** Records an issue of the repo api in the workspace's record as the planner does, with its tool; a workspace's issue names its repo. */
function createIssue(title: string): void {
  const answer = callTool("issue_create", { title, repo: "api" });
  if (answer.isError) throw new Error(`issue_create: ${answer.text}`);
}

function tmb(args: string[], cwd: string): string {
  return stdoutOf(args, run(args, cwd));
}

/** The repo a lookup read, as its answer names the file that defines `handle`. */
function symbolPaths(repo: string, cwd = workspace): string[] {
  const answer = callTool("code_graph_symbol", { name: "handle", repo, role: "planner" }, cwd);
  return (JSON.parse(answer.text) as { cards: { symbol: { path: string } }[] }).cards.map((card) => card.symbol.path);
}

beforeAll(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-workspace-commands-")));
  // A command run in a repo folder climbs to the workspace's record, which the test flag turns off.
  env = {
    ...withParentClimb(process.env as Record<string, string>),
    XDG_CONFIG_HOME: path.join(scratch, "no-xdg"),
    GIT_CONFIG_GLOBAL: path.join(scratch, "no-gitconfig"),
    PATH: pathWithFakeClaude(scratch),
  };
  delete env.CLAUDE_PROJECT_DIR;
  workspace = path.join(scratch, "todo");
  for (const name of REPOS) {
    const dir = path.join(workspace, name);
    const origin = path.join(scratch, `${name}-origin.git`);
    mkdirSync(path.join(dir, "src"), { recursive: true });
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.name", "t");
    git(dir, "config", "user.email", "t@example.com");
    // Each repo defines `handle` in a file named after it, so an answer shows which repo it read.
    writeFileSync(path.join(dir, "src", `${name}.ts`), `export function handle() {}\n`);
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", `first in ${name}`);
    git(scratch, "init", "-q", "--bare", "-b", "main", origin);
    git(dir, "remote", "add", "origin", origin);
    git(dir, "push", "-q", "origin", "main");
    git(dir, "remote", "set-head", "origin", "main");
  }
  tmb(["init"], workspace);
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("record commands in a workspace", () => {
  test("run in the workspace folder and in a repo folder, they read the workspace's one record", () => {
    for (const title of ["Made in the workspace folder", "Made in a repo folder"]) createIssue(title);
    const api = path.join(workspace, "api");
    const deeper = path.join(api, "src");
    for (const cwd of [workspace, api, deeper]) {
      const list = tmb(["issue", "list"], cwd);
      expect(list).toContain("Made in the workspace folder");
      expect(list).toContain("Made in a repo folder");
    }
  });
});

describe("code graph lookups in a workspace", () => {
  test("a lookup that names no repo is refused with the repos", () => {
    const result = callTool("code_graph_symbol", { name: "handle", role: "planner" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("this workspace has 3 repos (api, notes, tools); name the one this works in with repo");
  });

  test("repo names the repo, from the workspace folder or from another repo's folder", () => {
    expect(symbolPaths("api")).toEqual(["src/api.ts"]);
    expect(symbolPaths("tools")).toEqual(["src/tools.ts"]);
    expect(symbolPaths("notes", path.join(workspace, "api"))).toEqual(["src/notes.ts"]);
  });

  test("every lookup takes repo", () => {
    for (const [tool, input] of [
      ["code_graph_map", {}],
      ["code_graph_find", { query: "handle" }],
      ["code_graph_scope", { objective: "change handle" }],
      ["code_graph_concept_list", {}],
      ["code_graph_area_list", {}],
    ] as const) {
      expect(callTool(tool, { ...input, repo: "notes", role: "planner" }).isError).toBe(false);
    }
    expect(callTool("code_graph_find", { query: "handle", repo: "notes", role: "planner" }).text).toContain("src/notes.ts");
  });

  test("an unknown repo is refused with the workspace's repos", () => {
    const result = callTool("code_graph_map", { repo: "web", role: "planner" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('no repo "web" in this workspace');
  });
});

describe("tmb search in a workspace", () => {
  test("above the repos it searches issues and says to name a repo for the code; in a repo, or with --repo, it searches that repo's code", () => {
    createIssue("Every handle is polished");
    for (const repo of ["api", "tools"]) expect(symbolPaths(repo)).toEqual([`src/${repo}.ts`]);
    const above = run(["search", "handle"], workspace);
    expect(above.status).toBe(0);
    expect(above.stdout).toContain("Every handle is polished");
    expect(above.stderr).toContain("code were not searched: this workspace has 3 repos (api, notes, tools); name the one this works in with --repo");
    const alone = run(["search", "handle", "--type", "code"], workspace);
    expect(alone.status).toBe(1);
    expect(alone.stderr).toContain("with --repo");
    const inRepo = tmb(["search", "handle"], path.join(workspace, "api", "src"));
    expect(inRepo).toContain("src/api.ts:1");
    expect(inRepo).toContain("Every handle is polished");
    expect(tmb(["search", "handle", "--type", "code", "--repo", "tools"], path.join(workspace, "api"))).toContain("src/tools.ts:1");
    expect(run(["search", "handle", "--repo", "web"], workspace).stderr).toContain('no repo "web" in this workspace');
  });
});

describe("the dashboard's build with --repo", () => {
  test("indexes only the repo it names", () => {
    const answer = JSON.parse(tmb(["dashboard", "--build-graph", "--repo", "tools"], workspace)) as { repo: string }[];
    expect(answer.map((stats) => stats.repo)).toEqual(["tools"]);
  });

  test("a name that is no working repo of the workspace is refused with its repos", () => {
    const result = run(["dashboard", "--build-graph", "--repo", "web"], workspace);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('no repo "web" in this workspace; its repos are api, notes, tools');
  });

  test("a project of one repo is refused, since it has no repo to name", () => {
    const single = path.join(scratch, "single");
    mkdirSync(single, { recursive: true });
    git(single, "init", "-q", "-b", "main");
    const opened = openProjectStore(single, { create: true });
    if (!opened.ok) throw opened.error;
    opened.store.close();
    const result = run(["dashboard", "--build-graph", "--repo", "single"], single);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("this project is one repo, so --repo names none");
  });
});

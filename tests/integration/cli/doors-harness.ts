// What the doors tests share: tmb run from source as separate processes in a scratch folder, the
// way a host and the Human use it, the command line and the tool server over stdio. Each test file
// calls openScratch before its tests and removeScratch after them.
import { expect } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathWithFakeClaude } from "../../lib/fake-host.ts";
import { asHuman } from "../../lib/as-human.ts";
import { REPO_ROOT } from "../../lib/paths.ts";

const ROOT = REPO_ROOT;
export const CLI = path.join(ROOT, "src", "cli", "index.ts");
export const TOOLS = [
  "issue_create",
  "issue_list",
  "issue_get",
  "issue_update",
  "discussion_append",
  "search",
  "history",
  "settings_get",
  "settings_set",
  "onboard_questions",
  "onboard_answer",
  "role_list",
  "role_change",
  "role_create",
  "role_delete",
  "feature_start",
  "feature_update",
  "feature_drop",
  "feature_list",
  "feature_brief",
  "review_record",
  "feature_waive",
  "feature_pr",
  "task_start",
  "task_brief",
  "task_close",
  "task_drop",
  "task_list",
  "task_review",
  "task_waive",
  "task_pr",
  "task_history",
  "run_list",
  "check_dry_run",
  "graph_map",
  "graph_find",
  "graph_symbol",
  "graph_scope",
  "graph_concept_upsert",
  "graph_concepts",
  "graph_area_upsert",
  "graph_area_remove",
  "graph_areas",
  "graph_miss",
  "feedback_draft",
  "feedback_send",
  "skill_eval",
  "skill_eval_report",
];

export let scratch: string;
export let env: Record<string, string>;

export function openScratch(): void {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-doors-")));
  // Keep the machine's global git ignore rules out of the project under test.
  env = {
    ...(process.env as Record<string, string>),
    XDG_CONFIG_HOME: path.join(scratch, "no-xdg"),
    GIT_CONFIG_GLOBAL: path.join(scratch, "no-gitconfig"),
    PATH: pathWithFakeClaude(scratch),
  };
  delete env.CLAUDE_PROJECT_DIR;
  // A handed-over tmb (one running the checks at a task's close) would hand the call to the installed tmb, not the code under test.
  delete env.TMB_HANDED_OVER;
  delete env.TMB_INSTALLED_FILE;
}

export function removeScratch(): void {
  rmSync(scratch, { recursive: true, force: true });
}

export function run(args: string[], cwd: string, input?: string) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, input, env, encoding: "utf8", timeout: 30_000 });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Runs a tmb command that must succeed and returns its stdout. */
/** Runs a step only the Human may take, on a terminal where the Human types yes; returns what the terminal showed. */
export function human(args: string[], cwd: string): string {
  const result = asHuman(process.execPath, [CLI, ...args], { cwd, env });
  if (result.status !== 0) throw new Error(`tmb ${args.join(" ")} exited ${result.status}: ${result.output}`);
  return result.output;
}

export function tmb(args: string[], cwd: string): string {
  const result = run(args, cwd);
  if (result.status !== 0) throw new Error(`tmb ${args.join(" ")} exited ${result.status}: ${result.stderr}`);
  return result.stdout;
}

export function tmbJson<T = any>(args: string[], cwd: string): T {
  return JSON.parse(tmb([...args, "--json"], cwd)) as T;
}

export function newGitProject(): string {
  const project = mkdtempSync(path.join(scratch, "project-"));
  const init = spawnSync("git", ["init", "-q"], { cwd: project, env, timeout: 10_000 });
  expect(init.status).toBe(0);
  return project;
}

export function readJson(file: string): any {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** A connected MCP client on `tmb mcp --host test --project <dir>`: connecting sends initialize. */
export async function connect(project: string): Promise<Client> {
  const client = new Client({ name: "doors-test", version: "0.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [CLI, "mcp", "--host", "test", "--project", project],
    env,
    stderr: "pipe",
  });
  await client.connect(transport);
  return client;
}

export type ToolResult = { isError?: boolean; content: { type: string; text: string }[] };

export async function call(client: Client, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args })) as ToolResult;
}

export async function callJson<T = any>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await call(client, name, args);
  if (result.isError) throw new Error(`${name} failed: ${result.content[0]?.text}`);
  return JSON.parse(result.content[0]!.text) as T;
}

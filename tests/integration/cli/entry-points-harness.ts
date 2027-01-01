// What the entry-point tests share: tmb run from source as separate processes in a scratch folder, the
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
import { writeSettings } from "../../lib/config.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import type { ToolAnswer } from "../../lib/tmb-processes.ts";
import type { OperationName } from "../../../src/engine/index.ts";
import { humanTmb, stdoutOf } from "../../lib/tmb-command.ts";
import { buildGraphsAt } from "../../lib/first-graph.ts";

const ROOT = REPO_ROOT;
export const CLI = path.join(ROOT, "src", "cli", "index.ts");
export const TOOLS = [
  "issue_create",
  "issue_list",
  "issue_get",
  "issue_update",
  "issue_note",
  "decision_link",
  "issue_answer_edits",
  "issue_confirm_ticks",
  "issue_search",
  "issue_history",
  "issue_form_list",
  "doc",
  "settings_get",
  "settings_set",
  "settings_questions",
  "settings_answer",
  "rules_scan",
  "rules_merge",
  "paper_scan",
  "paper_evaluate",
  "team_role_list",
  "team_role_permission_set",
  "team_role_create",
  "team_role_delete",
  "feature_start",
  "feature_abandon",
  "feature_list",
  "feature_brief",
  "feature_review",
  "feature_waive",
  "task_start",
  "task_brief",
  "task_close",
  "question_ask",
  "question_answer",
  "task_abandon",
  "task_list",
  "task_history",
  "change_trace",
  "run_list",
  "failed_check_list",
  "failed_review_list",
  "check_dry_run",
  "code_graph_map",
  "code_graph_find",
  "code_graph_symbol",
  "code_graph_scope",
  "code_search",
  "code_graph_concept_set",
  "code_graph_concept_remove",
  "code_graph_concept_list",
  "code_graph_area_set",
  "code_graph_area_remove",
  "code_graph_area_list",
  "code_graph_database_set",
  "code_graph_database_remove",
  "code_graph_database_list",
  "code_graph_database_diagram",
  "code_graph_feedback",
  // code-graph's read tools listed with no graph, served through to its GraphSession.
  "code_graph_impact",
  "code_graph_path",
  "code_graph_edges",
  "code_graph_tests_for",
  "code_graph_dead",
  "code_graph_diff",
  "code_graph_duplicates",
  "code_graph_unresolved",
  "code_graph_stats",
  "change_claim",
  "command_plan",
  "command_apply",
  "feedback_draft",
  "feedback_send",
  "skill_eval",
  "skill_eval_report",
  "skill_search",
];

export let scratch: string;
export let env: Record<string, string>;

export function openScratch(): void {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-entry-points-")));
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
  // The graph is there for the test, and no build of init's outlives it.
  if (args[0] === "init" && result.status === 0) buildGraphsAt(cwd, env);
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Runs a tmb command that must succeed and returns its stdout. */
/** Runs a step only the Human may take, on a terminal where the Human types yes; returns what the terminal showed. */
export function human(args: string[], cwd: string): string {
  return humanTmb(args, cwd, env);
}

export function tmb(args: string[], cwd: string): string {
  return stdoutOf(args, run(args, cwd));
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

/** Sets the project's base branch to the branch it is on, in its config file, as the Human does after init. */
export function writeBaseBranch(project: string): void {
  const branch = spawnSync("git", ["symbolic-ref", "--short", "HEAD"], { cwd: project, env, encoding: "utf8", timeout: 10_000 });
  expect(branch.status).toBe(0);
  writeSettings(project, { base_branch: branch.stdout.trim() });
}

export function readJson(file: string): any {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** A connected MCP client on `tmb mcp --host test --project <dir>`: connecting sends initialize. */
export async function connect(project: string, host = "test", extraEnv: Record<string, string> = {}): Promise<Client> {
  const client = new Client({ name: "entry-points-test", version: "0.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [CLI, "mcp", "--host", host, "--project", project],
    env: { ...env, ...extraEnv },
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

/** Calls a tool that must succeed and parses its JSON answer, typed as the tool's operation returns it. */
export function callAnswer<Name extends OperationName>(client: Client, name: Name, args: Record<string, unknown>): Promise<ToolAnswer<Name>> {
  return callJson<ToolAnswer<Name>>(client, name, args);
}

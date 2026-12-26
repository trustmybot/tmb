// Flow 1.1, Install and session start (docs/flows/FLOWS.md): this file is its scenario test.
// `tmb init` on a fresh project, run as the Human runs it, then the host's session start. The
// one-step install itself is the Install layer's (tests/install).
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";
import { plannerRole } from "../../src/engine/index.ts";
import { privateTmbEntry } from "../lib/fake-host.ts";
import { installPinnedTools } from "../lib/pinned-tools.ts";
import { buildGraphsAt } from "../lib/first-graph.ts";
import { CLI, tmbProcesses } from "../lib/tmb-processes.ts";

setDefaultTimeout(30_000);

// A machine with tmb's pinned tools installed: init then names no missing tool.
beforeAll(installPinnedTools);

const NO_INPUT_LIMIT_MS = 20_000;
const EMPTY = { base_branch: null, checks: null, shared_folders: null, graph_resolution: null, sync: null, labels: null, pr_merger: null, pr_tests: null, dashboard: null, host_billing: null, tmb_files: null, role_hosts: null, account: null, wake_from: null, issue_remote: null, attribution: null, types: null, fields: null, required: null };
/** The models init writes for Claude Code. */
const DEFAULT_MODELS = { "claude-code": { worker: { model: "claude-opus-5-6", effort: "medium" }, reviewer: { model: "claude-opus-5-6", effort: "medium" }, curator: { model: "claude-opus-5-6", effort: "medium" } } };
/** The planner's role as its session takes it: prompts/roles/planner/ROLE.md after its header, then the rules. */
const PLANNER_ROLE = plannerRole;
const { env, newProject, config, sessionStart, cleanup } = tmbProcesses("tmb-flow-install-");
afterAll(cleanup);

describe("flow 1.1: install and session start", () => {
  test("init prepares a fresh project with no question asked, and ends saying how the settings get filled; the session start then briefs the planner", async () => {
    const project = newProject();
    // stdin stays open and empty: an init that waited for an answer would never exit.
    const child = Bun.spawn([process.execPath, CLI, "init"], { cwd: project, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    const timer = setTimeout(() => child.kill(), NO_INPUT_LIMIT_MS);
    const status = await child.exited;
    clearTimeout(timer);
    const stdout = await new Response(child.stdout).text();
    expect(status).toBe(0);
    expect(stdout).toContain("Building the code graph for the first time in the background;");
    buildGraphsAt(project, env);
    // Piped, so plain: no colour codes around the commands.
    expect(stdout.trimEnd().split("\n").slice(-4)).toEqual([
      "tmb is set up for Claude Code. Next:",
      "  1. Run `claude` in this folder.",
      "  2. Send `@bro`.",
      "The settings are still empty: base branch and checks; bro applies the ones it recommends. To set them yourself, ask the planner, or edit `.tmb/config.toml`.",
    ]);
    expect(config(project)).toEqual({ host_roles: { "claude-code": "planner" }, role_models: DEFAULT_MODELS, ...EMPTY });
    for (const file of [".tmb/trajectory.db", ".claude/settings.local.json", ".claude/agents/worker.md", ".git/hooks/pre-push"]) {
      expect(existsSync(path.join(project, file))).toBe(true);
    }
    // The tool server is the user's private entry, and nothing of tmb's shows in the repo.
    expect(privateTmbEntry(project)).toMatchObject({ command: process.execPath, args: [CLI, "mcp", "--host", "claude-code"] });
    expect(existsSync(path.join(project, ".mcp.json"))).toBe(false);

    // The Human opens the host: its session start gives the planner its role and the project's state.
    const context = sessionStart(project);
    expect(context.split("\n")[0]).toBe(PLANNER_ROLE.split("\n")[0]);
    expect(context).toContain("## The project's settings are not set");
  });

});

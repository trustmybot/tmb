// A role running on a model a local server serves on Codex: every local setting goes as a `-c`
// override so no Codex config file is written, no key or sign-in is passed, and `enabled_tools` is
// passed only when a config Codex reads for the run registers tmb's server (trustmybot/tmb#1089).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter } from "../../../../src/adapters/codex/index.ts";
import { LOCAL_RUN } from "../../../../src/adapters/codex/host.ts";
import { agentModel, commandPair } from "../../../../src/adapters/codex/role-files.ts";
import { isolateCodexHome } from "../../../lib/codex-home.ts";
import { git } from "../../../lib/git.ts";

setDefaultTimeout(30_000);
isolateCodexHome();

const SERVER = "http://127.0.0.1:11434";
const TMB_CMD = ["/opt/tmb/bin/tmb"];
const LINE = "task_id=01MAB0000000000000000000AB";
const REVIEW = "feature=feat/goal";
const WORKER_TOOLS = ["task_brief", "task_close", "code_graph_find", "code_graph_symbol"];
const REVIEWER_TOOLS = ["feature_brief", "feature_review", "issue_get", "code_graph_find", "code_graph_symbol", "code_graph_impact"];

let root: string;
let project: string;
let worktree: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-codex-local-")));
  project = path.join(root, "app");
  worktree = path.join(project, ".tmb", "worktrees", "a");
  mkdirSync(path.dirname(worktree), { recursive: true });
  git(project, "init", "-q");
  git(project, "commit", "-q", "--allow-empty", "-m", "first");
  git(project, "worktree", "add", "-q", "--detach", worktree);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Every `-c` override value in `argv`, in order. */
function configOverrides(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length - 1; i++) {
    if (argv[i] === "-c") out.push(argv[i + 1]!);
  }
  return out;
}

describe("a role on a local model server on Codex", () => {
  test("for a worker with a server, names the server's model, inline provider with no key, effort, short prompt and worker tools", () => {
    adapter.parts.userWide.config.put(TMB_CMD);
    const { argv, stdin, env } = adapter.roleCommand(
      { name: "worker", model: "gpt-oss:20b", effort: "low", server: `${SERVER}/` },
      LINE,
      worktree,
      project,
    );
    expect(stdin).toBe(
      `${LINE}\n\nDo the whole task now, without asking anything. tmb's tools are named mcp__tmb__task_brief, mcp__tmb__task_close, mcp__tmb__code_graph_find, mcp__tmb__code_graph_symbol. On each call to a tool of tmb's, pass role "worker". You are done only when task_close says the task is closed. Leave out each optional input of a tool that you do not need. Write a file with a short shell command, a few lines at a time, and do not use apply_patch.`,
    );
    expect(stdin?.split("\n")[0]).toBe(LINE);
    expect(env).toBeUndefined();
    expect(argv[argv.indexOf("-m") + 1]).toBe("gpt-oss:20b");
    expect(argv[argv.indexOf("-s") + 1]).toBe("workspace-write");
    expect(argv.at(-1)).toBe("-");

    const overrides = configOverrides(argv);
    expect(overrides).toContain("model_reasoning_effort=low");
    const providerIdMatch = overrides.map((o) => /^model_provider="([^"]+)"$/.exec(o)).find((m) => m !== null);
    expect(providerIdMatch).toBeDefined();
    const providerId = providerIdMatch![1]!;
    expect(providerId).toMatch(new RegExp(`^${LOCAL_RUN.providerPrefix}_[A-Za-z0-9_]+$`));
    const provider = overrides.find((o) => o.startsWith(`model_providers.${providerId}=`));
    expect(provider).toBe(`model_providers.${providerId}={name="tmb local",base_url="${SERVER}/v1",wire_api="responses"}`);
    expect(provider).not.toMatch(/api_key|env_key|requires_openai_auth/);
    expect(overrides).toContain("features.multi_agent=false");
    expect(overrides).toContain("features.goals=false");
    expect(overrides).toContain('web_search="disabled"');
    expect(overrides).toContain(`model_context_window=${LOCAL_RUN.contextWindow}`);
    expect(overrides).toContain(`mcp_servers.tmb.enabled_tools=[${WORKER_TOOLS.map((t) => JSON.stringify(t)).join(",")}]`);
    expect(overrides).toContain('approval_policy="never"');
    expect(overrides).toContain('project_root_markers=[".tmb"]');
    expect(overrides.some((o) => o.startsWith("sandbox_workspace_write.writable_roots="))).toBe(true);
  });

  test("two local starts name two different provider ids, each matching in both overrides and valid as a bare TOML key", () => {
    const role = { name: "worker", model: "gpt-oss:20b", server: SERVER };
    const first = configOverrides(adapter.roleCommand(role, LINE, worktree, project).argv);
    const second = configOverrides(adapter.roleCommand(role, LINE, worktree, project).argv);

    const providerIdOf = (overrides: readonly string[]) => {
      const entry = overrides.find((o) => o.startsWith("model_provider="));
      expect(entry).toBeDefined();
      const match = /^model_provider="([^"]+)"$/.exec(entry!);
      expect(match).not.toBeNull();
      return match![1]!;
    };

    const firstId = providerIdOf(first);
    const secondId = providerIdOf(second);
    expect(firstId).not.toBe(secondId);
    for (const [id, overrides] of [[firstId, first], [secondId, second]] as const) {
      expect(id).toMatch(/^tmb_local_[A-Za-z0-9_]+$/);
      expect(overrides).toContain(`model_providers.${id}={name="tmb local",base_url="${SERVER}/v1",wire_api="responses"}`);
    }
  });

  test("for a reviewer with a server and no effort, omits effort, uses read-only sandbox and reviewer tools, and keeps the model name as given", () => {
    adapter.parts.userWide.config.put(TMB_CMD);
    const { argv, stdin } = adapter.roleCommand(
      { name: "reviewer", model: "opus", server: SERVER },
      REVIEW,
      worktree,
      project,
    );
    expect(stdin).toBe(
      `${REVIEW}\n\nDo the whole review now, without asking anything. tmb's tools are named mcp__tmb__feature_brief, mcp__tmb__feature_review, mcp__tmb__issue_get, mcp__tmb__code_graph_find, mcp__tmb__code_graph_symbol, mcp__tmb__code_graph_impact. On each call to a tool of tmb's, pass role "reviewer". You are done only when feature_review has recorded your verdict. Leave out each optional input of a tool that you do not need.`,
    );
    expect(stdin?.split("\n")[0]).toBe(REVIEW);
    // Does not substitute Codex's counterpart when a local server serves the model.
    expect(argv[argv.indexOf("-m") + 1]).toBe("opus");
    expect(argv[argv.indexOf("-s") + 1]).toBe("read-only");

    const overrides = configOverrides(argv);
    expect(overrides.some((o) => o.startsWith("model_reasoning_effort="))).toBe(false);
    expect(overrides.some((o) => o.startsWith("sandbox_workspace_write.writable_roots="))).toBe(false);
    expect(overrides).toContain(`mcp_servers.tmb.enabled_tools=[${REVIEWER_TOOLS.map((t) => JSON.stringify(t)).join(",")}]`);
  });

  test("for a created role not in LOCAL_ROLE_TOOLS, omits enabled_tools even when tmb's server is registered", () => {
    adapter.parts.userWide.config.put(TMB_CMD);
    const { argv, stdin } = adapter.roleCommand(
      { name: "designer", model: "qwen3:8b", effort: "medium", server: SERVER },
      "agent=designer\nDraw it.",
      project,
      project,
    );
    expect(stdin).toBe(
      `agent=designer\nDraw it.\n\nDo the whole work now, without asking anything. On each call to a tool of tmb's, pass role "designer". Leave out each optional input of a tool that you do not need.`,
    );
    expect(stdin?.split("\n")[0]).toBe("agent=designer");
    const overrides = configOverrides(argv);
    expect(overrides).toContain("model_reasoning_effort=medium");
    expect(overrides.some((o) => o.startsWith("mcp_servers.tmb.enabled_tools="))).toBe(false);
  });

  test("passes enabled_tools only when a config Codex will read for this run registers tmb's server", () => {
    const role = { name: "worker", model: "gpt-oss:20b", server: SERVER };
    const hasTools = (folder: string, projectDir: string | undefined = project) =>
      configOverrides(adapter.roleCommand(role, LINE, folder, projectDir).argv).some((o) => o.startsWith("mcp_servers.tmb.enabled_tools="));

    // Neither user config nor project config registers tmb's server.
    expect(hasTools(worktree)).toBe(false);
    expect(hasTools(project)).toBe(false);

    // Project's own .codex/config.toml registers tmb's server: loaded in project and in a worktree under it, not in a worktree outside it.
    adapter.parts.toolServer.register(project, TMB_CMD);
    expect(hasTools(project)).toBe(true);
    expect(hasTools(worktree)).toBe(true);

    const outside = path.join(root, "elsewhere", "a");
    mkdirSync(path.dirname(outside), { recursive: true });
    git(project, "worktree", "add", "-q", "--detach", outside);
    expect(hasTools(outside)).toBe(false);

    // User's own Codex config registers tmb's server: loaded in every folder, including outside.
    adapter.parts.userWide.config.put(TMB_CMD);
    expect(hasTools(outside)).toBe(true);
  });

  test("leaves commandPair, agentModel and a role with no server unchanged", () => {
    expect(agentModel({ name: "worker", model: "opus" })).toBe("gpt-6.2-sol");
    expect(commandPair({ name: "worker", model: "opus", effort: "medium" })).toEqual({ model: "gpt-6.2-sol", effort: "medium" });

    adapter.parts.userWide.config.put(TMB_CMD);
    const { argv, stdin } = adapter.roleCommand({ name: "reviewer", model: "opus", effort: "high" }, REVIEW, project, project);
    expect(stdin).toBe(REVIEW);
    expect(adapter.roleCommand({ name: "worker", model: "opus" }, LINE, worktree, project).stdin).toBe(LINE);
    expect(adapter.roleCommand({ name: "designer" }, "agent=designer\nDraw it.", project, project).stdin).toBe("agent=designer\nDraw it.");
    expect(argv).toEqual([
      "codex",
      "exec",
      "--json",
      "-m",
      "gpt-6.2-sol",
      "-c",
      "model_reasoning_effort=high",
      "-c",
      'approval_policy="never"',
      "-s",
      "read-only",
      "-",
    ]);
  });
});

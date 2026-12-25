// The Codex adapter as the command line sees it: detect, setup, remove, the Human's steps, its
// limits and its place in the registry.
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter, CodexAdapter } from "../../../../src/adapters/codex/index.ts";
import { HOOK_TEXT_CAP_BYTES, SESSION_TEXT_BUDGET_BYTES } from "../../../../src/adapters/codex/host.ts";
import { adapterById, DEFAULT_HOST_ID, HOST_ADAPTERS, SUPPORTED_HOST_IDS } from "../../../../src/adapters/index.ts";
import { isolateCodexHome } from "../../../lib/codex-home.ts";

setDefaultTimeout(30_000);
isolateCodexHome();

const COMMAND = ["/opt/tmb/bin/tmb"];
const SRC = path.resolve(import.meta.dir, "../../../../src");

let dir: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-codex-adapter-")));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A fake `codex` on the search path that prints `output` and exits with `status`. */
function fakeCodex(output: string, status = 0): string {
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  const file = path.join(bin, "codex");
  writeFileSync(file, `#!/bin/sh\n[ "$1" = "--version" ] || exit 9\necho '${output}'\nexit ${status}\n`);
  chmodSync(file, 0o755);
  return bin;
}

describe.skipIf(process.platform === "win32")("detect", () => {
  test("reports the version when codex runs", () => {
    expect(adapter.detect(fakeCodex("codex-cli 0.77.0"))).toEqual({ installed: true, version: "0.77.0" });
  });

  test("reports nothing installed on a path without codex", () => {
    expect(adapter.detect(dir)).toEqual({ installed: false });
  });
});

describe("setup and remove", () => {
  /** Every file under the project with its bytes, the record's folder left out. */
  function snapshot(project: string): Record<string, string> {
    const files: Record<string, string> = {};
    const walk = (folder: string) => {
      for (const name of readdirSync(folder)) {
        const full = path.join(folder, name);
        if (path.relative(project, full) === ".tmb") continue;
        if (statSync(full).isDirectory()) walk(full);
        else files[path.relative(project, full)] = readFileSync(full, "utf8");
      }
    };
    walk(project);
    return files;
  }

  const user = (name: string) => path.join(process.env.CODEX_HOME!, name);

  test("setup creates the record and wires the user's Codex folder, not the project, and a second setup changes nothing", () => {
    const lines = adapter.setup(dir, COMMAND);
    expect(lines).toContain(`Created ${user("config.toml")} with the tmb tool server, for all your projects.`);
    expect(lines).toContain(`Created ${user("hooks.json")} with the SessionStart, UserPromptSubmit, PreToolUse, SubagentStart, SubagentStop, SessionEnd and Stop hooks, for all your projects.`);
    expect(existsSync(path.join(dir, ".tmb"))).toBe(true);
    expect(Bun.TOML.parse(readFileSync(user("config.toml"), "utf8"))).toEqual({ mcp_servers: { tmb: { command: COMMAND[0], args: ["mcp", "--host", "codex"], default_tools_approval_mode: "approve" } } });
    expect(readdirSync(path.join(dir, ".codex"))).toEqual(["agents"]);

    const after = [snapshot(dir), snapshot(process.env.CODEX_HOME!)];
    expect(adapter.setup(dir, COMMAND)).toEqual(
      expect.arrayContaining([`${user("config.toml")} already registers the tmb tool server for all your projects; nothing to add.`, `${user("hooks.json")} already wires tmb's hooks for all your projects; nothing to add.`]),
    );
    expect([snapshot(dir), snapshot(process.env.CODEX_HOME!)]).toEqual(after);
  });

  test("setup leaves the Human's own config in the project alone; remove gives back their files and keeps the record", () => {
    const codexDir = path.join(dir, ".codex");
    mkdirSync(codexDir);
    writeFileSync(path.join(codexDir, "config.toml"), `model = "o3"\n\n[mcp_servers.mine]\ncommand = "mine"\n`);
    writeFileSync(path.join(codexDir, "AGENTS.md"), "mine\n");
    const before = snapshot(dir);

    adapter.setup(dir, COMMAND);
    expect(snapshot(dir)).toMatchObject(before);
    const own = adapter.ownFiles(dir);
    expect(own).toEqual(expect.arrayContaining([".codex/agents/worker.toml", ".codex/agents/reviewer.toml", ".agents/skills/tmb-planning/SKILL.md"]));
    expect(own).not.toContain(".codex/config.toml");
    expect(adapter.gitTargets(dir).machine).toEqual([]);

    const removed = adapter.remove(dir);
    expect(removed).toContain(`Removed the tmb tool server and the now-empty ${user("config.toml")}.`);
    expect(removed.some((line) => line.startsWith("Kept the record at"))).toBe(true);
    expect(snapshot(dir)).toEqual(before);
    expect(adapter.ownFiles(dir)).toEqual([]);
  });

  test("remove deletes the folder tmb created and left empty", () => {
    adapter.setup(dir, COMMAND);
    expect(adapter.remove(dir)).toContain("Removed the now-empty .codex/ tmb created.");
    expect(existsSync(path.join(dir, ".codex"))).toBe(false);
    expect(readdirSync(process.env.CODEX_HOME!)).toEqual([]);
  });

  test("remove where tmb set nothing up says so and changes nothing", () => {
    expect(adapter.remove(dir)).toEqual(["No tmb tool server found in .codex/config.toml; nothing to remove."]);
    expect(readdirSync(dir)).toEqual([]);
  });

  test("wiredCommand reads tmb's command back from the table", () => {
    expect(adapter.wiredCommand(dir)).toBeNull();
    adapter.setup(dir, COMMAND);
    expect(adapter.wiredCommand(dir)).toEqual(COMMAND);
  });
});

describe("what is left to the Human, and what Codex can do", () => {
  test("pendingSteps names trusting the project's folder, the sandbox lines and reviewing its hooks", () => {
    const steps = adapter.pendingSteps(dir);
    expect(steps).toHaveLength(3);
    expect(steps[0]).toContain("Trust this folder in Codex");
    expect(steps[0]).toContain(dir);
    expect(steps[1]).toContain("[sandbox_workspace_write]");
    expect(steps[2]).toContain("Review tmb's hooks in Codex and allow them: once on this machine");
  });

  test("the sandbox step names the absolute objects, refs, logs and worktrees folders under the git common dir, and why", () => {
    expect(spawnSync("git", ["init", "-q", dir]).status).toBe(0);
    const common = path.join(dir, ".git");
    const step = adapter.pendingSteps(dir)[1];
    const roots = ["objects", "refs", "logs", "worktrees"].map((folder) => JSON.stringify(path.join(common, folder))).join(", ");
    expect(step).toContain(`[sandbox_workspace_write]\nwritable_roots = [${roots}]`);
    expect(step).toContain(path.join(process.env.CODEX_HOME!, "config.toml"));
    expect(step).toContain("Codex keeps `.git` read-only");
  });

  test("from a linked worktree the sandbox step names the main repository's git dir", () => {
    const main = path.join(dir, "main");
    mkdirSync(main);
    const run = (cwd: string, args: string[]) => expect(spawnSync("git", args, { cwd }).status).toBe(0);
    run(main, ["init", "-q"]);
    run(main, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "base"]);
    const linked = path.join(dir, "linked");
    run(main, ["worktree", "add", "-q", linked]);
    expect(adapter.pendingSteps(linked)[1]).toContain(JSON.stringify(path.join(main, ".git", "objects")));
  });

  test("outside a git repository the sandbox step falls back to the project's .git", () => {
    expect(adapter.pendingSteps(dir)[1]).toContain(JSON.stringify(path.join(dir, ".git", "refs")));
  });

  test("pendingSteps writes no sandbox lines into the user's config.toml", () => {
    adapter.setup(dir, COMMAND);
    adapter.pendingSteps(dir);
    expect(readFileSync(path.join(process.env.CODEX_HOME!, "config.toml"), "utf8")).not.toContain("sandbox_workspace_write");
  });

  test("a config that already lists writable_roots gets the missing folders named for that list, and no step once it has them all", () => {
    const config = path.join(process.env.CODEX_HOME!, "config.toml");
    const folders = ["objects", "refs", "logs", "worktrees"].map((folder) => JSON.stringify(path.join(dir, ".git", folder)));
    writeFileSync(config, `[sandbox_workspace_write]\nwritable_roots = ["/mine", ${folders[0]}]\n`);
    const step = adapter.pendingSteps(dir)[1];
    expect(step).toContain(`add these folders to the \`writable_roots\` list already in ${config}: ${folders.slice(1).join(", ")}`);
    expect(step).not.toContain("[sandbox_workspace_write]");

    writeFileSync(config, "[sandbox_workspace_write]\nnetwork_access = true\n");
    expect(adapter.pendingSteps(dir)[1]).toContain(`add this line under \`[sandbox_workspace_write]\` in ${config}: writable_roots = [${folders.join(", ")}]`);

    writeFileSync(config, `[sandbox_workspace_write]\nwritable_roots = [${folders.join(", ")}]\n`);
    expect(adapter.pendingSteps(dir)).toHaveLength(2);
  });

  test("limits: denies tool calls, a model per role, names the agent; the session start, a subagent's start and stop and tmb tool calls are its events", () => {
    expect(adapter.limits).toEqual({
      canDenyToolCall: true,
      modelPerRole: true,
      namesAgentOnToolCall: true,
      events: ["session-start", "before-agent-start", "after-agent-stop", "worker-in-folder", "agent-tool-call", "main-agent-prompt"],
    });
    expect(adapter.sessionText).toEqual({ cap: HOOK_TEXT_CAP_BYTES, budget: SESSION_TEXT_BUDGET_BYTES, unit: "bytes" });
    expect(HOOK_TEXT_CAP_BYTES).toBe(10_000);
    expect(SESSION_TEXT_BUDGET_BYTES).toBeLessThan(HOOK_TEXT_CAP_BYTES);
  });

  test("the session listener starts at the session start, renews on a prompt or a tool call, stops at the session's end, on a 30-minute lease", () => {
    expect(adapter.sessionListener).toEqual({ start: ["session-start"], renew: ["user-prompt-submit", "pre-tool-use"], stop: ["session-end"], leaseMs: 30 * 60_000 });
  });

  test("the parts are passed in, so a test can hand in its own", () => {
    const nothing = { check: () => {}, takeOut: () => ({ file: path.join(dir, "x"), removed: false, hooksRemoved: [], fileDeleted: false, heldByGit: false }) };
    const parts = {
      userWide: { check: () => {}, isInside: () => false, register: () => ["wired for all"] },
      toolServer: nothing,
      hooksFile: nothing,
      roleFiles: { setUp: () => ["roles set up"], owned: () => [] },
      skillFiles: { setUp: () => ["skills set up"], owned: () => [] },
    };
    const lines = new CodexAdapter(parts as never).setup(dir, COMMAND);
    expect(lines).toContain("wired for all");
    expect(lines).toEqual(expect.arrayContaining(["roles set up", "skills set up"]));
  });
});

describe("the registry", () => {
  test("adapterById finds Codex, which is supported, and the default host stays Claude Code", () => {
    expect(adapterById("codex")).toBe(adapter);
    expect(HOST_ADAPTERS.map((host) => host.id)).toEqual(["claude-code", "codex", "antigravity"]);
    // In this release, Claude Code, Codex and Antigravity are supported.
    expect(SUPPORTED_HOST_IDS).toEqual(["claude-code", "codex", "antigravity"]);
    expect(DEFAULT_HOST_ID).toBe("claude-code");
  });
});

describe("the boundary", () => {
  /** Every TypeScript file under src outside src/adapters. */
  function filesOutsideAdapters(folder: string): string[] {
    return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) return full === path.join(SRC, "adapters") || entry.name === "node_modules" ? [] : filesOutsideAdapters(full);
      return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
    });
  }

  test("no file outside src/adapters names Codex's files, keys or deny exit code", () => {
    const named = filesOutsideAdapters(SRC).filter((file) => /\.codex[/"'`]|hooks\.json|mcp_servers|default_tools_approval_mode|exit(?:Code)?\W{0,4}2\b/.test(readFileSync(file, "utf8")));
    expect(named).toEqual([]);
  });
});

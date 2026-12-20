// The Codex adapter as the command line sees it: detect, setup, remove, the Human's steps, its
// limits and its place in the registry.
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter, CodexAdapter } from "../../../../src/adapters/codex/index.ts";
import { adapterById, DEFAULT_HOST_ID, HOST_ADAPTERS, SUPPORTED_HOST_IDS } from "../../../../src/adapters/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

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

  test("setup creates the record and the config with tmb's table, and a second setup changes nothing", () => {
    const lines = adapter.setup(dir, COMMAND);
    expect(lines).toContain("Created .codex/config.toml with the tmb tool server.");
    expect(lines).toContain("Created .codex/hooks.json with the SessionStart, UserPromptSubmit, PreToolUse, SubagentStart, SubagentStop and SessionEnd hooks.");
    expect(existsSync(path.join(dir, ".tmb"))).toBe(true);
    const config = Bun.TOML.parse(readFileSync(path.join(dir, ".codex", "config.toml"), "utf8"));
    expect(config).toEqual({ mcp_servers: { tmb: { command: COMMAND[0], args: ["mcp", "--host", "codex"], default_tools_approval_mode: "approve" } } });

    const after = snapshot(dir);
    expect(adapter.setup(dir, COMMAND)).toEqual(expect.arrayContaining([".codex/config.toml already registers the tmb tool server; nothing to add.", ".codex/hooks.json already wires tmb's hooks; nothing to add."]));
    expect(snapshot(dir)).toEqual(after);
  });

  test("setup on the Human's config registers in it; remove gives back their files and keeps the record", () => {
    const codexDir = path.join(dir, ".codex");
    mkdirSync(codexDir);
    writeFileSync(path.join(codexDir, "config.toml"), `model = "o3"\n\n[mcp_servers.mine]\ncommand = "mine"\n`);
    writeFileSync(path.join(codexDir, "AGENTS.md"), "mine\n");
    const before = snapshot(dir);

    expect(adapter.setup(dir, COMMAND)).toContain("Registered the tmb tool server in .codex/config.toml.");
    expect(adapter.ownFiles(dir)).toEqual(expect.arrayContaining([".codex/agents/worker.toml", ".codex/agents/reviewer.toml", ".agents/skills/tmb-planning/SKILL.md", ".codex/config.toml", ".codex/hooks.json"]));
    expect(adapter.ownFiles(dir).slice(-2)).toEqual([".codex/config.toml", ".codex/hooks.json"]);

    const removed = adapter.remove(dir);
    expect(removed).toContain("Removed the tmb tool server from .codex/config.toml.");
    expect(removed).toContain("Removed the SessionStart, UserPromptSubmit, PreToolUse, SubagentStart, SubagentStop and SessionEnd hooks and the now-empty .codex/hooks.json.");
    expect(removed.some((line) => line.startsWith("Kept the record at"))).toBe(true);
    expect(snapshot(dir)).toEqual(before);
    expect(adapter.ownFiles(dir)).toEqual([]);
  });

  test("remove deletes the file and folder tmb created and left empty", () => {
    adapter.setup(dir, COMMAND);
    expect(adapter.remove(dir)).toEqual(
      expect.arrayContaining([
        "Removed the SessionStart, UserPromptSubmit, PreToolUse, SubagentStart, SubagentStop and SessionEnd hooks and the now-empty .codex/hooks.json.",
        "Removed the tmb tool server and the now-empty .codex/config.toml.",
        "Removed the now-empty .codex/ tmb created.",
      ]),
    );
    expect(existsSync(path.join(dir, ".codex"))).toBe(false);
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
    expect(steps[2]).toContain("Review the project's hooks in Codex");
  });

  test("the sandbox step names the absolute objects, refs, logs and worktrees folders under the git common dir, and why", () => {
    expect(spawnSync("git", ["init", "-q", dir]).status).toBe(0);
    const common = path.join(dir, ".git");
    const step = adapter.pendingSteps(dir)[1];
    const roots = ["objects", "refs", "logs", "worktrees"].map((folder) => JSON.stringify(path.join(common, folder))).join(", ");
    expect(step).toContain(`[sandbox_workspace_write]\nwritable_roots = [${roots}]`);
    expect(step).toContain(".codex/config.toml");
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

  test("pendingSteps writes no sandbox lines into .codex/config.toml", () => {
    adapter.setup(dir, COMMAND);
    adapter.pendingSteps(dir);
    expect(readFileSync(path.join(dir, ".codex", "config.toml"), "utf8")).not.toContain("sandbox_workspace_write");
  });

  test("limits: denies tool calls, a model per role, names the agent; the session start, a subagent's start and stop and tmb tool calls are its events", () => {
    expect(adapter.limits).toEqual({
      canDenyToolCall: true,
      modelPerRole: true,
      namesAgentOnToolCall: true,
      events: ["session-start", "before-agent-start", "after-agent-stop", "worker-in-folder", "agent-tool-call"],
    });
  });

  test("the session listener starts at the session start, renews on a prompt or a tool call, stops at the session's end, on a 30-minute lease", () => {
    expect(adapter.sessionListener).toEqual({ start: ["session-start"], renew: ["user-prompt-submit", "pre-tool-use"], stop: ["session-end"], leaseMs: 30 * 60_000 });
  });

  test("the parts are passed in, so a test can hand in its own", () => {
    const parts = {
      toolServer: { register: () => ({ file: path.join(dir, "x.toml"), changed: false, created: false, gitignoreChanged: false }) },
      hooksFile: { install: () => ({ file: path.join(dir, "y.json"), hooksAdded: [], created: false, gitignoreChanged: false }) },
      roleFiles: { setUp: () => ["roles set up"], owned: () => [] },
      skillFiles: { setUp: () => ["skills set up"], owned: () => [] },
    };
    const lines = new CodexAdapter(parts as never).setup(dir, COMMAND);
    expect(lines).toContain("x.toml already registers the tmb tool server; nothing to add.");
    expect(lines).toEqual(expect.arrayContaining(["roles set up", "skills set up"]));
  });
});

describe("the registry", () => {
  test("adapterById finds Codex, which is set up but not supported yet, and the default host stays Claude Code", () => {
    expect(adapterById("codex")).toBe(adapter);
    expect(HOST_ADAPTERS.map((host) => host.id)).toEqual(["claude-code", "codex"]);
    expect(SUPPORTED_HOST_IDS).not.toContain("codex");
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

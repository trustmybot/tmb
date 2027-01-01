// The setup the Claude Code adapter's settings, .mcp.json, .gitignore, session-start and setup
// tests share: a fresh project per test, the executables tmb is wired with, and the hooks it writes.
import { afterEach, beforeEach, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { hookCommand } from "../../../../src/adapters/claude-code/settings.ts";

export const EXE = path.join(tmpdir(), "tmb bin", "tmb");
export const BINARY = [EXE];
export const ATTENDED = { unattended: false };
export const BUN = path.join(tmpdir(), "bun bin", "bun");
export const SOURCE = [BUN, path.join(tmpdir(), "my code", "tmb", "src", "cli", "index.ts")];

export let project: string;
const savedEnv = {
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
  CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR,
};

/** Gives each test of the calling file a fresh `project`, and puts the environment back after it. */
export function useTempProject(): void {
  beforeEach(() => {
    project = mkdtempSync(path.join(tmpdir(), "tmb-test-"));
    // Keep the machine's global git ignore rules out of the .gitignore tests.
    process.env.XDG_CONFIG_HOME = path.join(project, ".no-xdg");
    process.env.GIT_CONFIG_GLOBAL = path.join(project, ".no-gitconfig");
    delete process.env.CLAUDE_PROJECT_DIR;
  });

  afterEach(() => {
    rmSync(project, { recursive: true, force: true });
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

export function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, "utf8"));
}

export function gitInit(dir: string): void {
  const result = spawnSync("git", ["init", "-q"], { cwd: dir, timeout: 10_000 });
  expect(result.status).toBe(0);
}

export const GUARDED_MATCHER = "Agent|Task|mcp__tmb__task_brief|mcp__tmb__task_close|mcp__tmb__feature_brief|mcp__tmb__feature_review|mcp__tmb__change_claim|mcp__tmb__tool_call";
export const tmbHooks = (tmbCommand: readonly string[]) => ({
  SessionStart: [
    { hooks: [{ type: "command", command: hookCommand(tmbCommand, "session-start-role") }] },
    { hooks: [{ type: "command", command: hookCommand(tmbCommand, "session-start") }] },
    { hooks: [{ type: "command", command: hookCommand(tmbCommand, "botob-enroll"), timeout: 5 }] },
  ],
  PreToolUse: [{ matcher: GUARDED_MATCHER, hooks: [{ type: "command", command: hookCommand(tmbCommand, "pre-tool-use") }] }],
  PostToolUseFailure: [{ matcher: "Agent|Task", hooks: [{ type: "command", command: hookCommand(tmbCommand, "post-tool-use-failure") }] }],
  SubagentStop: [{ hooks: [{ type: "command", command: hookCommand(tmbCommand, "subagent-stop") }] }],
  UserPromptSubmit: [
    { hooks: [{ type: "command", command: hookCommand(tmbCommand, "user-prompt-submit") }] },
    { hooks: [{ type: "command", command: hookCommand(tmbCommand, "botob-enroll-prompt"), timeout: 5 }] },
    { hooks: [{ type: "command", command: hookCommand(tmbCommand, "botob-posts"), timeout: 20 }] },
  ],
  SessionEnd: [{ hooks: [{ type: "command", command: hookCommand(tmbCommand, "session-end"), timeout: 10 }] }],
  Stop: [{ hooks: [{ type: "command", command: hookCommand(tmbCommand, "stop") }] }],
});
export const tmbSettings = { hooks: tmbHooks(BINARY), enabledMcpjsonServers: ["tmb"] };
export const ALL_HOOKS = ["SessionStart", "PreToolUse", "PostToolUseFailure", "SubagentStop", "UserPromptSubmit", "SessionEnd", "Stop"];

// The setup Claude Code's hook tests share: a fresh project per test, its record made or broken,
// the guard decisions it holds, and a PreToolUse hook answered.
import { afterEach, beforeEach } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openProjectStore, projectDbPath } from "../../../../src/engine/index.ts";
import type { GuardDecision } from "../../../../src/engine/record/index.ts";
import { adapter } from "../../../../src/adapters/claude-code/index.ts";

export let project: string;
const savedProjectDir = process.env.CLAUDE_PROJECT_DIR;
export const ATTENDED = { unattended: false };

/** Gives each test of the calling file a fresh `project`, and puts CLAUDE_PROJECT_DIR back after it. */
export function useTempProject(): void {
  beforeEach(() => {
    project = mkdtempSync(path.join(tmpdir(), "tmb-hook-"));
    delete process.env.CLAUDE_PROJECT_DIR;
  });

  afterEach(() => {
    rmSync(project, { recursive: true, force: true });
    if (savedProjectDir === undefined) delete process.env.CLAUDE_PROJECT_DIR;
    else process.env.CLAUDE_PROJECT_DIR = savedProjectDir;
  });
}

export function createRecord(): void {
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  opened.store.close();
}

export function breakRecord(): void {
  mkdirSync(path.dirname(projectDbPath(project)), { recursive: true });
  writeFileSync(projectDbPath(project), "this is not a database, only text long enough to look like a header");
}

/** A folder inside the project, where a session may have moved with cd. */
export function subfolder(): string {
  const dir = path.join(project, "src", "deep");
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function guardDecisions(): GuardDecision[] {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return opened.store.listGuardDecisions();
  } finally {
    opened.store.close();
  }
}

export function preToolUse(toolName: string, toolInput: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
  return adapter.answerHook(
    "pre-tool-use",
    JSON.stringify({ hook_event_name: "PreToolUse", cwd: project, tool_name: toolName, tool_input: toolInput, ...extra }),
    ATTENDED,
  );
}

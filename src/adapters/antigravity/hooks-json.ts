// The project's .agents/hooks.json, where agy finds workspace hooks: a JSON object of named hook sets,
// each holding its events' handlers. tmb's set is the one under HOOK_SET_KEY, which tmb writes whole and
// takes out whole; every other set is the Human's and stays.
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { commandGroup, hookCommandLine, ignoreInGit, isObject, type JsonObject, readJsonObject, writeJsonObject } from "../common/index.ts";
import { readCreated, recordCreated } from "./created-marker.ts";
import { FILES, HOOK_SET_KEY, HOST_ID, PRE_TOOL_MATCHER, SPAWN_TOOL } from "./host.ts";

/**
 * Each agy hook tmb wires: the hook event, the `tmb hook` name it runs, and for a tool event the tools it
 * runs for. SessionStart and Stop take a flat list of handlers; a tool event takes groups with a matcher.
 */
export const TMB_HOOKS = [
  { hookEvent: "SessionStart", name: "session-start" },
  { hookEvent: "PreToolUse", name: "pre-tool-use", matcher: PRE_TOOL_MATCHER },
  // Names the new subagent's conversation in the start's result, which binds its run.
  { hookEvent: "PostToolUse", name: "post-tool-use", matcher: SPAWN_TOOL },
  { hookEvent: "Stop", name: "stop" },
] as const satisfies readonly { hookEvent: string; name: string; matcher?: string }[];

export type HookName = (typeof TMB_HOOKS)[number]["name"];

/** The hook's shell command: each part of the tmb command quoted, then `hook --host antigravity` and the hook's name. */
export function hookCommand(tmbCommand: readonly string[], name: HookName): string {
  return hookCommandLine(tmbCommand, ["--host", HOST_ID, name]);
}

/** tmb's hook set: each event's handlers, all running the tmb command. */
export function tmbHookSet(tmbCommand: readonly string[]): JsonObject {
  const set: JsonObject = {};
  for (const hook of TMB_HOOKS) {
    const command = hookCommand(tmbCommand, hook.name);
    set[hook.hookEvent] = "matcher" in hook ? [commandGroup(command, hook.matcher)] : [{ type: "command", command }];
  }
  return set;
}

function read(file: string): JsonObject {
  try {
    return readJsonObject(file);
  } catch (error) {
    throw new Error(`${file} is not a JSON object (${error instanceof Error ? error.message : String(error)}); fix it, then run tmb again`);
  }
}

export type HooksInstallResult = { file: string; changed: boolean; created: boolean; gitignoreChanged: boolean };
export type HooksRemoveResult = { file: string; removed: boolean; fileDeleted: boolean };

/** tmb's hook set in the project's .agents/hooks.json. */
export class AntigravityHooksFile {
  path(projectDir: string): string {
    return path.join(projectDir, FILES.hooks);
  }

  /** Whether the file holds tmb's hook set. Reads only; false when the file cannot be read. */
  wiresTmb(projectDir: string): boolean {
    try {
      return isObject(readJsonObject(this.path(projectDir))[HOOK_SET_KEY]);
    } catch {
      return false;
    }
  }

  install(projectDir: string, tmbCommand: readonly string[]): HooksInstallResult {
    const file = this.path(projectDir);
    const existed = existsSync(file);
    const content = read(file);
    const set = tmbHookSet(tmbCommand);
    const changed = JSON.stringify(content[HOOK_SET_KEY]) !== JSON.stringify(set);
    if (changed) {
      content[HOOK_SET_KEY] = set;
      writeJsonObject(file, content);
      if (!existed) recordCreated(projectDir, { hooks: true });
    }
    // A hooks file tmb made holds only machine-specific paths, so it stays out of git.
    const gitignoreChanged = readCreated(projectDir).hooks && ignoreInGit(projectDir, FILES.hooksGitignoreEntry);
    return { file, changed, created: !existed && changed, gitignoreChanged };
  }

  /** Takes tmb's set out; deletes the file when tmb created it and nothing else is left. The folder and the marker are the config's to settle, after this. */
  remove(projectDir: string): HooksRemoveResult {
    const file = this.path(projectDir);
    const unchanged: HooksRemoveResult = { file, removed: false, fileDeleted: false };
    if (!existsSync(file)) return unchanged;
    const content = read(file);
    if (!Object.hasOwn(content, HOOK_SET_KEY)) return unchanged;
    delete content[HOOK_SET_KEY];
    if (readCreated(projectDir).hooks && Object.keys(content).length === 0) {
      rmSync(file);
      return { file, removed: true, fileDeleted: true };
    }
    writeJsonObject(file, content);
    return { file, removed: true, fileDeleted: false };
  }
}

// The project's .codex/hooks.json, where Codex finds project-scoped hooks: each event holds groups of
// command hooks. tmb adds, replaces and removes only its own hooks, the ones that run `tmb hook --host
// codex <name>`; every other entry is the Human's and stays.
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { commandGroup, commandOf, hookCommandLine, hooksOf, ignoreInGit, isObject, type JsonObject, readJsonObject, tmbHookNameReader, wiredOnce, withoutHooks, writeJsonObject } from "../common/index.ts";
import { readCreated, recordCreated } from "./created-marker.ts";
import { FILES, HOST_ID } from "./host.ts";

/**
 * Each Codex hook tmb wires: the hook event and the `tmb hook` name it runs. Codex runs a hook on
 * every tool call, since a matcher is not proven, so the translator picks tmb's tools from the input.
 */
export const TMB_HOOKS = [
  { hookEvent: "SessionStart", name: "session-start" },
  // Before the main agent's turn: what changed outside its chat, such as the Human's issue changes on the dashboard.
  { hookEvent: "UserPromptSubmit", name: "user-prompt-submit" },
  { hookEvent: "PreToolUse", name: "pre-tool-use" },
  // A subagent's first turn and the end of each of its turns, with its agent_id and agent_type: they open and end its run.
  { hookEvent: "SubagentStart", name: "subagent-start" },
  { hookEvent: "SubagentStop", name: "subagent-stop" },
  { hookEvent: "SessionEnd", name: "session-end" },
] as const;

type TmbHook = (typeof TMB_HOOKS)[number];
export type HookName = TmbHook["name"];

/** The words a Codex hook line puts between `hook` and the hook's name, so `tmb hook` answers as Codex. */
const HOST_WORDS = ["--host", HOST_ID] as const;

const tmbHookName = tmbHookNameReader(
  TMB_HOOKS.map((hook) => hook.name),
  HOST_WORDS,
);

/** The hook's shell command: each part of the tmb command quoted, then `hook --host codex` and the hook's name. */
export function hookCommand(tmbCommand: readonly string[], name: HookName): string {
  return hookCommandLine(tmbCommand, [...HOST_WORDS, name]);
}

/** Whether the command is one of tmb's Codex hooks, any of them, or the one named. */
export function isTmbHookCommand(command: unknown, name?: HookName): boolean {
  const found = tmbHookName(command);
  return found !== null && (name === undefined || found === name);
}

const isTmbHookOf =
  (name?: HookName) =>
  (hook: unknown): boolean =>
    isTmbHookCommand(commandOf(hook), name);

/** The file's hooks object; none when it has no `hooks`. Throws when `hooks` is not an object. */
function hooksIn(content: JsonObject, file: string): JsonObject {
  if (content.hooks === undefined) return {};
  if (!isObject(content.hooks)) throw new Error(`hooks in ${file} is not an object; fix it, then run tmb again`);
  return content.hooks;
}

const groupsOf = (hooks: JsonObject, event: string): unknown[] => (Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : []);

/**
 * Takes out tmb's hooks `stray` picks, by name and event, from every event's groups, dropping the
 * events and the `hooks` object left empty. Returns the events it changed.
 */
function removeTmbHooks(content: JsonObject, hooks: JsonObject, stray: (name: string, event: string) => boolean): string[] {
  const changed: string[] = [];
  for (const event of Object.keys(hooks)) {
    const groups = hooks[event];
    if (!Array.isArray(groups)) continue;
    const kept = withoutHooks(groups, (hook) => {
      const name = tmbHookName(commandOf(hook));
      return name !== null && stray(name, event);
    });
    if (kept.length === groups.length && kept.every((group, i) => group === groups[i])) continue;
    if (kept.length > 0) hooks[event] = kept;
    else delete hooks[event];
    changed.push(event);
  }
  if (Object.keys(hooks).length === 0) delete content.hooks;
  return changed;
}

const wiredUnder = (name: string, event: string) => TMB_HOOKS.some((hook) => hook.name === name && hook.hookEvent === event);

/** `hooksAdded` names the Codex hook events tmb wired or rewired, in wiring order. */
export type HooksInstallResult = { file: string; hooksAdded: string[]; created: boolean; gitignoreChanged: boolean };
/** `hooksRemoved` names the Codex hook events tmb took its hooks from. */
export type HooksRemoveResult = { file: string; hooksRemoved: string[]; fileDeleted: boolean };

/** tmb's hooks in the project's .codex/hooks.json. */
export class CodexHooksFile {
  path(projectDir: string): string {
    return path.join(projectDir, FILES.hooks);
  }

  /** Whether the file wires any of tmb's hooks, from any tmb. Reads only; false when the file cannot be read. */
  wiresTmb(projectDir: string): boolean {
    try {
      const file = this.path(projectDir);
      const hooks = hooksIn(readJsonObject(file), file);
      return Object.keys(hooks).some((event) => groupsOf(hooks, event).some((group) => hooksOf(group).some(isTmbHookOf())));
    } catch {
      return false;
    }
  }

  install(projectDir: string, tmbCommand: readonly string[]): HooksInstallResult {
    const file = this.path(projectDir);
    const existed = existsSync(file);
    const folderExisted = existsSync(path.dirname(file));
    const content = readJsonObject(file);
    const hooks = hooksIn(content, file);

    const strayEvents = removeTmbHooks(content, hooks, (name, event) => !wiredUnder(name, event));
    const hooksAdded: string[] = [];
    for (const hook of TMB_HOOKS) {
      const command = hookCommand(tmbCommand, hook.name);
      const groups = groupsOf(hooks, hook.hookEvent);
      if (wiredOnce(groups, isTmbHookOf(hook.name), command)) continue;
      hooks[hook.hookEvent] = [...withoutHooks(groups, isTmbHookOf(hook.name)), commandGroup(command)];
      hooksAdded.push(hook.hookEvent);
    }
    if (hooksAdded.length > 0 || strayEvents.length > 0) {
      content.hooks = hooks;
      writeJsonObject(file, content);
      if (!existed) recordCreated(projectDir, { hooks: true, folder: !folderExisted });
    }
    // A hooks file tmb made holds only machine-specific paths, so it stays out of git.
    const gitignoreChanged = readCreated(projectDir).hooks && ignoreInGit(projectDir, FILES.hooksGitignoreEntry);
    return { file, hooksAdded, created: !existed && hooksAdded.length > 0, gitignoreChanged };
  }

  /** Takes out every tmb hook; deletes the file when tmb created it and nothing else is left. The folder and the marker are the config's to settle, after this. */
  remove(projectDir: string): HooksRemoveResult {
    const file = this.path(projectDir);
    const unchanged: HooksRemoveResult = { file, hooksRemoved: [], fileDeleted: false };
    if (!existsSync(file)) return unchanged;
    const content = readJsonObject(file);
    const hooksRemoved = removeTmbHooks(content, hooksIn(content, file), () => true);
    if (hooksRemoved.length === 0) return unchanged;
    if (readCreated(projectDir).hooks && Object.keys(content).length === 0) {
      rmSync(file);
      return { file, hooksRemoved, fileDeleted: true };
    }
    writeJsonObject(file, content);
    return { file, hooksRemoved, fileDeleted: false };
  }
}

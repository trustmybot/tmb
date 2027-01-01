// Codex's hooks.json, the user's or a project's own: each event holds groups of command hooks, and
// Codex runs the matching hooks of every file. tmb adds, replaces and removes only its own hooks, the
// ones that run `tmb hook --host codex <name>`, with `--shared` before the name in the user's file; every other entry is the Human's and stays.
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { commandGroup, commandOf, gitVersionOf, hookCommandLine, hooksOf, isObject, type JsonObject, readHumanJson, tmbHookNameReader, wiredOnce, withoutHooks, writeWhole } from "../common/index.ts";
import { programOfCommand } from "../../engine/index.ts";
import { readCreated, recordCreated } from "./created-marker.ts";
import { FILES, HOST_ID } from "./host.ts";

/** The hook in which BoToB gives the chat the unread posts of its groups. */
export const CODEX_POSTS_HOOK = "botob-posts";
/**
 * The seconds that hook may take: 2 for tmb's own part, the native helper's proofs included, and 9 for BoToB. Both count from the start of
 * their own code, and a newly installed tmb took up to 2.1 before that, so the rest is for slow starts. No prompt waits longer for it.
 */
const POSTS_HOOK_TIMEOUT_SECONDS = 20;

/**
 * Each Codex hook tmb wires: the hook event, the `tmb hook` name it runs, and its options. Codex runs a hook on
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
  // The end of the main agent's turn, which ends the run its session claimed. Last, where a refresh of a project wired without it adds it.
  { hookEvent: "Stop", name: "stop" },
  // A hook of its own, as BoToB writes its answer. Never at a session start: posts come with the user's prompt alone.
  { hookEvent: "UserPromptSubmit", name: CODEX_POSTS_HOOK, options: { timeout: POSTS_HOOK_TIMEOUT_SECONDS } },
] as const;

type TmbHook = (typeof TMB_HOOKS)[number];
export type HookName = TmbHook["name"];
export type HookEvent = TmbHook["hookEvent"];

const optionsOf = (hook: TmbHook) => ("options" in hook ? hook.options : undefined);

/** The words a Codex hook line puts between `hook` and the hook's name, so `tmb hook` answers as Codex. */
const HOST_WORDS = ["--host", HOST_ID] as const;

/** The word that marks a hook line as the one all projects share, in the user's hooks file. */
const SHARED_WORD = "--shared";

/** The program a hook line starts with, which `hookCommandLine` quotes. */
const QUOTED_PROGRAM = /^"([^"]*)"/;

const hookNames = TMB_HOOKS.map((hook) => hook.name);
const unsharedHookName = tmbHookNameReader(hookNames, HOST_WORDS);
const sharedHookName = tmbHookNameReader(hookNames, [...HOST_WORDS, SHARED_WORD]);
const tmbHookName = (command: unknown) => unsharedHookName(command) ?? sharedHookName(command);

/** The hook's shell command: each part of the tmb command quoted, then `hook --host codex`, `--shared` for the shared one, and the hook's name. */
export function hookCommand(tmbCommand: readonly string[], name: HookName, shared = false): string {
  return hookCommandLine(tmbCommand, [...HOST_WORDS, ...(shared ? [SHARED_WORD] : []), name]);
}

/** Whether the command is one of tmb's Codex hooks, shared or not, any of them, or the one named. */
export function isTmbHookCommand(command: unknown, name?: HookName): boolean {
  const found = tmbHookName(command);
  return found !== null && (name === undefined || found === name);
}

/** Whether the command is one of tmb's hooks all projects share. */
export const isSharedHookCommand = (command: unknown): boolean => sharedHookName(command) !== null;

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
export type HooksInstallResult = { file: string; hooksAdded: string[]; created: boolean };
/** `hooksRemoved` names the Codex hook events tmb took its hooks from. */
export type HooksRemoveResult = { file: string; hooksRemoved: string[]; fileDeleted: boolean };

/** `heldByGit` is whether the file git holds wires hooks of tmb's itself, so git shows the removal as a change. */
export type HooksTakenOut = { hooksRemoved: string[]; fileDeleted: boolean; heldByGit: boolean };

const wiresAny = (hooks: JsonObject, isOurs: (hook: unknown) => boolean = isTmbHookOf()) => Object.keys(hooks).some((event) => groupsOf(hooks, event).some((group) => hooksOf(group).some(isOurs)));

/** The JSON object git's bytes hold; null when they hold none. */
function objectIn(bytes: Buffer | null): JsonObject | null {
  if (bytes === null) return null;
  try {
    const parsed: unknown = JSON.parse(bytes.toString("utf8"));
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** The content without an empty hooks object, which says the same as none. */
function withoutEmptyHooks(content: JsonObject): JsonObject {
  const { hooks, ...rest } = content;
  return isObject(hooks) && Object.keys(hooks).length === 0 ? rest : content;
}

const textOf = (content: JsonObject) => `${JSON.stringify(content, null, 2)}\n`;

/** tmb's hooks in one Codex hooks file, the user's or a project's; `shared` makes the lines it writes the ones all projects share. */
export class HooksJson {
  constructor(
    readonly file: string,
    private readonly shared = false,
  ) {}

  private read(): { content: JsonObject; hooks: JsonObject } {
    const content = readHumanJson(this.file);
    const hooks = hooksIn(content, this.file);
    for (const { hookEvent } of TMB_HOOKS) {
      if (hooks[hookEvent] !== undefined && !Array.isArray(hooks[hookEvent])) throw new Error(`hooks.${hookEvent} in ${this.file} is not a list; fix it, then run tmb again`);
    }
    return { content, hooks };
  }

  /** Throws, naming the file, when tmb cannot read it. Never writes. */
  check(): void {
    this.read();
  }

  /** Whether the file wires any of tmb's hooks, from any tmb. Reads only; false when the file cannot be read. */
  wiresTmb(): boolean {
    try {
      return wiresAny(this.read().hooks);
    } catch {
      return false;
    }
  }

  /** Whether the file wires any of tmb's hooks as a project's own, not as the shared ones. Reads only; false when the file cannot be read. */
  wiresUnshared(): boolean {
    try {
      return wiresAny(this.read().hooks, (hook) => unsharedHookName(commandOf(hook)) !== null);
    } catch {
      return false;
    }
  }

  /** The tmb programs the file's hooks run, each once. Throws when the file cannot be read. */
  programs(): string[] {
    const { hooks } = this.read();
    const commands = Object.keys(hooks).flatMap((event) => groupsOf(hooks, event).flatMap(hooksOf).map(commandOf).filter((command) => isTmbHookCommand(command)));
    return [...new Set(commands.map((command) => programOfCommand([QUOTED_PROGRAM.exec(command as string)![1]!])))];
  }

  private missingHooks(): TmbHook[] {
    const { hooks } = this.read();
    return TMB_HOOKS.filter((hook) => !groupsOf(hooks, hook.hookEvent).some((group) => hooksOf(group).some(isTmbHookOf(hook.name))));
  }

  /** The hook events for which the file lacks a hook of tmb's, each once. Throws when the file cannot be read. */
  missing(): string[] {
    return [...new Set(this.missingHooks().map((hook) => hook.hookEvent))];
  }

  /** The names of tmb's hooks that the file lacks. Throws when the file cannot be read. */
  missingNames(): HookName[] {
    return this.missingHooks().map((hook) => hook.name);
  }

  /** Wires each of tmb's hooks once, running `tmbCommand`; `newMode` is for a file not there yet. */
  put(tmbCommand: readonly string[], newMode?: number): { hooksAdded: string[]; created: boolean } {
    const existed = existsSync(this.file);
    const { content, hooks } = this.read();
    const strayEvents = removeTmbHooks(content, hooks, (name, event) => !wiredUnder(name, event));
    const added = new Set<string>();
    for (const hook of TMB_HOOKS) {
      const command = hookCommand(tmbCommand, hook.name, this.shared);
      const groups = groupsOf(hooks, hook.hookEvent);
      if (wiredOnce(groups, isTmbHookOf(hook.name), command, undefined, optionsOf(hook))) continue;
      hooks[hook.hookEvent] = [...withoutHooks(groups, isTmbHookOf(hook.name)), commandGroup(command, undefined, optionsOf(hook))];
      added.add(hook.hookEvent);
    }
    const hooksAdded = [...added];
    if (hooksAdded.length > 0 || strayEvents.length > 0) {
      content.hooks = hooks;
      writeWhole(this.file, textOf(content), newMode);
    }
    return { hooksAdded, created: !existed && hooksAdded.length > 0 };
  }

  /**
   * Takes every tmb hook out. When what is left says what git holds, given as `held`, git's own bytes go
   * back, so git status shows no change; a file left with nothing is deleted when `mayDelete`.
   */
  takeOut(mayDelete: boolean, held: Buffer | null = null): HooksTakenOut {
    const { content, hooks } = this.read();
    const hooksRemoved = removeTmbHooks(content, hooks, () => true);
    if (hooksRemoved.length === 0) return { hooksRemoved, fileDeleted: false, heldByGit: false };
    const heldContent = objectIn(held);
    if (held !== null && heldContent !== null && isDeepStrictEqual(withoutEmptyHooks(heldContent), withoutEmptyHooks(content))) writeWhole(this.file, held);
    else if (mayDelete && Object.keys(content).length === 0) {
      rmSync(this.file);
      return { hooksRemoved, fileDeleted: true, heldByGit: false };
    } else writeWhole(this.file, textOf(content));
    return { hooksRemoved, fileDeleted: false, heldByGit: isObject(heldContent?.hooks) && wiresAny(heldContent.hooks) };
  }
}

/** tmb's hooks in a project's own .codex/hooks.json, where an earlier build put them. */
export class CodexHooksFile {
  path(projectDir: string): string {
    return path.join(projectDir, FILES.hooks);
  }

  hooks(projectDir: string): HooksJson {
    return new HooksJson(this.path(projectDir));
  }

  check(projectDir: string): void {
    this.hooks(projectDir).check();
  }

  /** Whether the file wires any of tmb's hooks, from any tmb. Reads only; false when the file cannot be read. */
  wiresTmb(projectDir: string): boolean {
    return this.hooks(projectDir).wiresTmb();
  }

  install(projectDir: string, tmbCommand: readonly string[]): HooksInstallResult {
    const file = this.path(projectDir);
    const folderExisted = existsSync(path.dirname(file));
    const { hooksAdded, created } = this.hooks(projectDir).put(tmbCommand);
    if (created) recordCreated(projectDir, { hooks: true, folder: !folderExisted });
    return { file, hooksAdded, created };
  }

  /** Takes every tmb hook out of the project's file, and leaves the folder and the marker as they are. */
  takeOut(projectDir: string): HooksTakenOut & { file: string } {
    return { file: this.path(projectDir), ...this.hooks(projectDir).takeOut(readCreated(projectDir).hooks, gitVersionOf(projectDir, FILES.hooksPosixPath)) };
  }

  /** Takes out every tmb hook; deletes the file when tmb created it and nothing else is left. The folder and the marker are the config's to settle, after this. */
  remove(projectDir: string): HooksRemoveResult {
    const { file, hooksRemoved, fileDeleted } = this.takeOut(projectDir);
    return { file, hooksRemoved, fileDeleted };
  }
}

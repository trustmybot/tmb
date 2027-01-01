// Claude Code's per-user, per-project settings file: the Human's own, never shared. tmb adds
// its hooks, and enables its tool server where that is in the project's .mcp.json.
import { existsSync, lstatSync, statSync } from "node:fs";
import path from "node:path";
import {
  commandGroup,
  commandOf,
  deleteFile,
  hookCommandLine,
  homeFolder,
  hostFolder,
  isObject,
  type JsonObject,
  readJsonObject,
  RUN_TOOL_NAMES,
  TASK_CLOSE_TOOL_NAME,
  TASK_NAMING_TOOL_NAMES,
  tmbHookNameReader,
  TOOL_CALL_TOOL,
  wiredOnce,
  withoutHooks,
  hooksOf,
  writeJsonObject,
} from "../common/index.ts";
import { configuredRoleModel, linkedWorktreeOf, type ModelSource, type OperationName, type RoleModelPair, runGit } from "../../engine/index.ts";
import { ENABLED_SERVERS_KEY, FILES, SERVER_KEY } from "./host.ts";

/** A tmb tool as Claude Code names it. */
const toolName = (tool: string) => `mcp__${SERVER_KEY}__${tool}`;

/** tmb's task_close tool as Claude Code names it: the one naming call the gate may deny. */
export const TASK_CLOSE_TOOL = toolName(TASK_CLOSE_TOOL_NAME);

/** tmb's own tools a worker names its task with, as Claude Code names them; the first call tells tmb the worker's folder. */
export const TASK_NAMING_TOOLS = TASK_NAMING_TOOL_NAMES.map(toolName);

/**
 * tmb's own tools, beside the ones a worker names its task with, that need their caller's run open:
 * a resumed subagent's call of one reopens the run its earlier stop ended (trustmybot/tmb#736).
 */
export const RUN_TOOLS = RUN_TOOL_NAMES.map(toolName);

/** tmb's change_claim as Claude Code names it, which its hook denies to a subagent: the call itself does not say who made it. */
export const CHANGE_CLAIM_TOOL = toolName("change_claim" satisfies OperationName);

/**
 * The tools whose calls the hook reads: subagent starts, a worker naming its task, a subagent's call
 * that needs its run open, change_claim, or tool_call, which may run one of these. tmb reads no shell command.
 */
export const GUARDED_TOOLS = ["Agent", "Task", ...TASK_NAMING_TOOLS, ...RUN_TOOLS, CHANGE_CLAIM_TOOL, TOOL_CALL_TOOL] as const;

/**
 * The seconds tmb's SessionEnd hook may take. Without a timeout in the settings, Claude Code cancels all
 * SessionEnd hooks after 1.5 seconds, too short for a slow start on a loaded computer.
 */
const SESSION_END_TIMEOUT_SECONDS = 10;

/** The seconds tmb's BoToB hooks may take: tmb itself ends within 2, and the rest is for the shared program that takes its place. */
const BOTOB_ENROLL_TIMEOUT_SECONDS = 5;

/** The hooks in which BoToB's shared program takes tmb's place to register the chat: at a session start, and at a prompt when that one came to nothing. */
export const BOTOB_ENROLL_HOOKS = { start: "botob-enroll", prompt: "botob-enroll-prompt" } as const;

/**
 * The seconds the hook of the group posts may take: 2 for tmb's own part and 9 for the shared program that takes its place. Both count from
 * the start of their own code, and a newly installed tmb took up to 2.1 before that, so the rest is for slow starts. No prompt waits longer for it.
 */
const BOTOB_POSTS_TIMEOUT_SECONDS = 20;

/** The hook in which BoToB's shared program takes tmb's place to give the chat the unread posts of its groups. */
export const BOTOB_POSTS_HOOK = "botob-posts";

/**
 * Each Claude Code hook tmb wires: the hook event, its matcher, the `tmb hook` name it runs, and its options.
 * A session start is two hooks, so the role and the project's state are two texts, each under
 * Claude Code's cap on one hook's text (trustmybot/tmb#295).
 */
export const TMB_HOOKS = [
  { hookEvent: "SessionStart", name: "session-start-role" },
  { hookEvent: "SessionStart", name: "session-start" },
  { hookEvent: "PreToolUse", name: "pre-tool-use", matcher: GUARDED_TOOLS.join("|") },
  { hookEvent: "PostToolUseFailure", name: "post-tool-use-failure", matcher: "Agent|Task" },
  { hookEvent: "SubagentStop", name: "subagent-stop" },
  // Before the main agent's turn: what changed outside its chat, such as the Human's issue changes on the dashboard.
  { hookEvent: "UserPromptSubmit", name: "user-prompt-submit" },
  { hookEvent: "SessionEnd", name: "session-end", options: { timeout: SESSION_END_TIMEOUT_SECONDS } },
  // The end of the main agent's turn, which ends the run its session claimed. After the others, where a refresh of a project wired without it adds it.
  { hookEvent: "Stop", name: "stop" },
  // Each a hook of its own, as its input is left unread for BoToB, and two names, as nothing else tells the event.
  { hookEvent: "SessionStart", name: BOTOB_ENROLL_HOOKS.start, options: { timeout: BOTOB_ENROLL_TIMEOUT_SECONDS } },
  { hookEvent: "UserPromptSubmit", name: BOTOB_ENROLL_HOOKS.prompt, options: { timeout: BOTOB_ENROLL_TIMEOUT_SECONDS } },
  // Never at a session start, where BoToB would count posts as read that the desktop app then drops.
  { hookEvent: "UserPromptSubmit", name: BOTOB_POSTS_HOOK, options: { timeout: BOTOB_POSTS_TIMEOUT_SECONDS } },
] as const;

type TmbHook = (typeof TMB_HOOKS)[number];
export type HookName = TmbHook["name"];

/**
 * The hooks an earlier version wired and this one no longer does. tmb still knows them as its own,
 * so init, the session-start refresh and remove take them out, and a chat opened before that gets no answer from them; a hook that moves to another event needs no entry here.
 */
export const RETIRED_HOOK_NAMES: readonly string[] = ["wake", "cwd-changed"];

/** The `tmb hook` name a command runs when it is one of tmb's hooks, else null. */
const tmbHookName = tmbHookNameReader([...TMB_HOOKS.map((hook) => hook.name), ...RETIRED_HOOK_NAMES]);

/** The hook's shell command: each part of the tmb command quoted, then the hook arguments. */
export function hookCommand(tmbCommand: readonly string[], name: HookName): string {
  return hookCommandLine(tmbCommand, [name]);
}

/** Whether the command is a tmb hook, any of them, or the one named. */
export function isTmbHookCommand(command: unknown, name?: HookName): boolean {
  const found = tmbHookName(command);
  return found !== null && (name === undefined || found === name);
}

function isTmbHookOf(name: HookName): (hook: unknown) => boolean {
  return (hook) => isTmbHookCommand(commandOf(hook), name);
}

const matcherOf = (hook: TmbHook): string | undefined => ("matcher" in hook ? hook.matcher : undefined);
const optionsOf = (hook: TmbHook) => ("options" in hook ? hook.options : undefined);

/** Adds the hook unless it is there already; a tmb hook of the same kind pointing elsewhere is stale and replaced. */
function addHook(settings: JsonObject, hook: TmbHook, command: string): boolean {
  const hooks = isObject(settings.hooks) ? settings.hooks : {};
  const groups = Array.isArray(hooks[hook.hookEvent]) ? (hooks[hook.hookEvent] as unknown[]) : [];
  if (wiredOnce(groups, isTmbHookOf(hook.name), command, matcherOf(hook), optionsOf(hook))) return false;
  settings.hooks = { ...hooks, [hook.hookEvent]: [...withoutHooks(groups, isTmbHookOf(hook.name)), commandGroup(command, matcherOf(hook), optionsOf(hook))] };
  return true;
}

function removeHook(settings: JsonObject, hook: TmbHook): boolean {
  const hooks = settings.hooks;
  const groups = isObject(hooks) ? hooks[hook.hookEvent] : undefined;
  if (!isObject(hooks) || !Array.isArray(groups)) return false;
  const kept = withoutHooks(groups, isTmbHookOf(hook.name));
  if (kept.length === groups.length && kept.every((group, i) => group === groups[i])) return false;
  if (kept.length > 0) hooks[hook.hookEvent] = kept;
  else delete hooks[hook.hookEvent];
  if (Object.keys(hooks).length === 0) delete settings.hooks;
  return true;
}

function enabledServers(settings: JsonObject, file: string): unknown[] {
  const enabled = settings[ENABLED_SERVERS_KEY];
  if (enabled === undefined) return [];
  if (!Array.isArray(enabled)) throw new Error(`${ENABLED_SERVERS_KEY} in ${file} is not a list`);
  return enabled;
}

/**
 * Takes out each tmb hook wired under an event its kind no longer uses: a retired hook, or one an
 * earlier version wired under another event. Returns the events it changed.
 */
function removeStrayHooks(settings: JsonObject): string[] {
  const hooks = settings.hooks;
  if (!isObject(hooks)) return [];
  const changed: string[] = [];
  for (const event of Object.keys(hooks)) {
    const groups = hooks[event];
    if (!Array.isArray(groups)) continue;
    const stray = (hook: unknown) => {
      const name = tmbHookName(commandOf(hook));
      return name !== null && !TMB_HOOKS.some((wired) => wired.name === name && wired.hookEvent === event);
    };
    if (!groups.some((group) => hooksOf(group).some(stray))) continue;
    const kept = groups.flatMap((group) => {
      const all = hooksOf(group);
      if (!all.some(stray)) return [group];
      const remaining = all.filter((hook) => !stray(hook));
      return remaining.length > 0 ? [{ ...(group as JsonObject), hooks: remaining }] : [];
    });
    if (kept.length > 0) hooks[event] = kept;
    else delete hooks[event];
    changed.push(event);
  }
  if (Object.keys(hooks).length === 0) delete settings.hooks;
  return changed;
}

/**
 * What the enabled servers from .mcp.json must say of tmb's: listed where the entry is in .mcp.json,
 * unlisted where it is the user's private one, which needs no line, or left as it is.
 */
export type ServerListing = "listed" | "unlisted" | "as it is";

/** Takes tmb's server off the enabled servers; returns whether it was there. */
function unlistServer(settings: JsonObject, enabled: readonly unknown[]): boolean {
  if (!enabled.includes(SERVER_KEY)) return false;
  const remaining = enabled.filter((name) => name !== SERVER_KEY);
  if (remaining.length > 0) settings[ENABLED_SERVERS_KEY] = remaining;
  else delete settings[ENABLED_SERVERS_KEY];
  return true;
}

/** `hooksAdded` and `hooksRemoved` name the Claude Code hook events tmb changed, in wiring order. */
export type SetupResult = { settingsFile: string; hooksAdded: string[]; hooksRemoved: string[]; serverEnabled: boolean; serverDisabled: boolean };
export type RemoveResult = { settingsFile: string; hooksRemoved: string[]; serverDisabled: boolean; fileDeleted: boolean };

function repositoryLocalSettingsRoot(primaryDir: string): string | null {
  if (process.platform === "win32") return null;
  const uid = process.geteuid?.();
  if (uid === undefined) return null;
  const checkout = runGit(primaryDir, ["rev-parse", "--show-toplevel"]);
  if (!checkout.ok) return null;

  try {
    const root = linkedWorktreeOf(checkout.stdout)?.mainCheckout ?? checkout.stdout;
    const rootEntry = lstatSync(root);
    const home = statSync(homeFolder(process.env), { throwIfNoEntry: false });
    if (home?.dev === rootEntry.dev && home.ino === rootEntry.ino) return null;
    if (rootEntry.uid !== uid) return null;

    const entries = [path.join(root, ".git"), path.dirname(path.join(root, FILES.settings))];
    for (const entry of entries) {
      const stats = lstatSync(entry, { throwIfNoEntry: false });
      if (stats !== undefined && stats.uid !== uid) return null;
    }
    return root;
  } catch {
    return null;
  }
}

/** tmb's hooks and enabled tool server in the Human's own settings file for the project. */
export class SettingsFile {
  userSettings(): JsonObject {
    const file = path.join(hostFolder(process.env, "CLAUDE_CONFIG_DIR", ".claude"), "settings.json");
    try {
      return readJsonObject(file);
    } catch {
      return {};
    }
  }

  modelEnvironment({ projectDir, folder = projectDir, hostProjectDir = folder }: ModelSource): Record<string, string> {
    const user = this.userSettings().env;
    const local = this.path(hostProjectDir);
    const shared = path.join(path.dirname(local), "settings.json");
    const root = repositoryLocalSettingsRoot(hostProjectDir);
    // Claude Code still reads legacy local settings beside the shared file, then applies repository-local settings over them.
    const files = new Set([shared, local, ...(root === null ? [] : [this.path(root)])]);
    const envOf = (file: string): unknown => {
      try {
        return readJsonObject(file).env;
      } catch {
        return undefined;
      }
    };
    const entries = [user, ...Array.from(files, envOf)].flatMap((env) =>
      isObject(env) ? Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string") : [],
    );
    return Object.fromEntries(entries);
  }

  defaultRoleModel(): RoleModelPair | undefined {
    const { model, effortLevel } = this.userSettings();
    return configuredRoleModel(model, effortLevel);
  }

  path(projectDir: string): string {
    return path.join(projectDir, FILES.settings);
  }

  /** Whether the project's settings wire one of tmb's hooks, from any tmb, under its event. Reads only; false when the file cannot be read. */
  wiresHook(projectDir: string, name: HookName): boolean {
    try {
      const hooks = readJsonObject(this.path(projectDir)).hooks;
      const event = TMB_HOOKS.find((hook) => hook.name === name)!.hookEvent;
      const groups = isObject(hooks) && Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : [];
      return groups.some((group) => hooksOf(group).some(isTmbHookOf(name)));
    } catch {
      return false;
    }
  }

  /** Whether the project's settings wire any of tmb's hooks, so tmb writes there. Reads only; false when the file cannot be read. */
  wiresTmb(projectDir: string): boolean {
    return TMB_HOOKS.some((hook) => this.wiresHook(projectDir, hook.name));
  }

  /**
   * Only tmb's own hook groups from the project's settings, with their matchers and commands as
   * they are there; null when there are none or the file cannot be read. Reads only.
   */
  tmbHooks(projectDir: string): JsonObject | null {
    try {
      const hooks = readJsonObject(this.path(projectDir)).hooks;
      if (!isObject(hooks)) return null;
      const kept: JsonObject = {};
      for (const [event, groups] of Object.entries(hooks)) {
        if (!Array.isArray(groups)) continue;
        const own = groups.flatMap((group) => {
          const matched = hooksOf(group).filter((hook) => isTmbHookCommand(commandOf(hook)));
          return matched.length > 0 ? [{ ...(group as JsonObject), hooks: matched }] : [];
        });
        if (own.length > 0) kept[event] = own;
      }
      return Object.keys(kept).length > 0 ? kept : null;
    } catch {
      return null;
    }
  }

  install(projectDir: string, tmbCommand: readonly string[], listing: ServerListing = "listed"): SetupResult {
    const file = this.path(projectDir);
    const settings = readJsonObject(file);
    const enabled = enabledServers(settings, file);

    const hooksRemoved = removeStrayHooks(settings);
    const hooksAdded = [...new Set(TMB_HOOKS.filter((hook) => addHook(settings, hook, hookCommand(tmbCommand, hook.name))).map((hook) => hook.hookEvent))];
    const serverEnabled = listing === "listed" && !enabled.includes(SERVER_KEY);
    if (serverEnabled) settings[ENABLED_SERVERS_KEY] = [...enabled, SERVER_KEY];
    const serverDisabled = listing === "unlisted" && unlistServer(settings, enabled);
    if (hooksAdded.length > 0 || hooksRemoved.length > 0 || serverEnabled || serverDisabled) writeJsonObject(file, settings);

    return { settingsFile: file, hooksAdded, hooksRemoved, serverEnabled, serverDisabled };
  }

  remove(projectDir: string): RemoveResult {
    const file = this.path(projectDir);
    const unchanged: RemoveResult = { settingsFile: file, hooksRemoved: [], serverDisabled: false, fileDeleted: false };
    if (!existsSync(file)) return unchanged;

    const settings = readJsonObject(file);
    const enabled = enabledServers(settings, file);
    const stray = removeStrayHooks(settings);
    const hooksRemoved = [...new Set([...stray, ...TMB_HOOKS.filter((hook) => removeHook(settings, hook)).map((hook) => hook.hookEvent)])];
    const serverDisabled = unlistServer(settings, enabled);
    if (hooksRemoved.length === 0 && !serverDisabled) return unchanged;

    if (Object.keys(settings).length === 0) {
      deleteFile(file, projectDir);
      return { settingsFile: file, hooksRemoved, serverDisabled, fileDeleted: true };
    }
    writeJsonObject(file, settings);
    return { settingsFile: file, hooksRemoved, serverDisabled, fileDeleted: false };
  }

  /** What `tmb doctor` finds wrong with tmb's hooks and tool server in the settings file: one line each, none when init would change nothing. Never writes. */
  gaps(projectDir: string, tmbCommand: readonly string[], listing: ServerListing = "listed"): string[] {
    const file = this.path(projectDir);
    const shown = FILES.settings;
    try {
      const settings = readJsonObject(file);
      const gaps: string[] = [];
      const hooks = isObject(settings.hooks) ? settings.hooks : {};
      const missing = [
        ...new Set(
          TMB_HOOKS.filter((hook) => {
            const groups = Array.isArray(hooks[hook.hookEvent]) ? (hooks[hook.hookEvent] as unknown[]) : [];
            return !wiredOnce(groups, isTmbHookOf(hook.name), hookCommand(tmbCommand, hook.name), matcherOf(hook), optionsOf(hook));
          }).map((hook) => hook.hookEvent),
        ),
      ];
      if (missing.length > 0) gaps.push(`${shown} lacks tmb's current ${missing.join(", ")} hook${missing.length === 1 ? "" : "s"}`);
      const stray = removeStrayHooks(structuredClone(settings));
      if (stray.length > 0) gaps.push(`${shown} holds tmb hooks this version no longer wires under ${stray.join(", ")}`);
      const isListed = enabledServers(settings, file).includes(SERVER_KEY);
      if (listing === "listed" && !isListed) gaps.push(`${shown} does not enable the tmb tool server`);
      if (listing === "unlisted" && isListed) gaps.push(`${shown} still enables a tmb tool server from ${FILES.mcpJson}`);
      return gaps;
    } catch (error) {
      return [`${shown} cannot be read: ${error instanceof Error ? error.message : String(error)}`];
    }
  }
}

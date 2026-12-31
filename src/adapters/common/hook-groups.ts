// The hook lists hosts share in shape: each event holds groups, each group an optional matcher and
// its command hooks. tmb's own hooks run `tmb hook ...`; everything else in the lists is the Human's.
import { isObject, type JsonObject } from "./json-file.ts";

type HookCommand = { type?: unknown; command?: unknown } & JsonObject;
type HookGroup = { matcher?: unknown; hooks?: unknown } & JsonObject;

/** A hook's shell command: each part of the tmb command quoted, then `hook` and the words that name the hook. */
export function hookCommandLine(tmbCommand: readonly string[], words: readonly string[]): string {
  return `${tmbCommand.map((part) => `"${part}"`).join(" ")} hook ${words.join(" ")}`;
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Reads which of `names` a hook command runs, when it is one of tmb's hook lines: `hookCommandLine`'s
 * form with `leadingWords` before the name, from a compiled tmb or a source run. Returns the name
 * lower-cased, else null.
 */
export function tmbHookNameReader(names: readonly string[], leadingWords: readonly string[] = []): (command: unknown) => string | null {
  const words = [...leadingWords.map(escaped), `(${names.map(escaped).join("|")})`].join(String.raw`\s+`);
  // The hook a compiled tmb writes: its quoted executable, named tmb, then the hook arguments.
  const binary = new RegExp(String.raw`^"(?:[^"]*[\\/])?tmb(?:[^"\\/]*)"\s+hook\s+${words}$`, "i");
  // The hook a source run writes: quoted Bun, then tmb's entry, src/cli/index.ts (src/cli.ts before the move to
  // components), quoted or not, then the arguments.
  const source = new RegExp(String.raw`^"[^"]*"\s+(?:"[^"]*[\\/]src[\\/]cli(?:[\\/]index)?\.ts"|[^"\s]*[\\/]src[\\/]cli(?:[\\/]index)?\.ts)\s+hook\s+${words}$`, "i");
  return (command) => {
    if (typeof command !== "string") return null;
    const match = binary.exec(command) ?? source.exec(command);
    return match ? match[1]!.toLowerCase() : null;
  };
}

/** The command a hook entry runs, or undefined when it is no object. */
export function commandOf(hook: unknown): unknown {
  return (hook as HookCommand | null)?.command;
}

/** The hooks of a group; none when the group is not an object holding a list. */
export function hooksOf(group: unknown): unknown[] {
  const hooks = (group as HookGroup | null)?.hooks;
  return isObject(group) && Array.isArray(hooks) ? hooks : [];
}

/** The groups without the hooks `isOurs` picks, dropping groups left empty; a group with none of them stays the same object. */
export function withoutHooks(groups: readonly unknown[], isOurs: (hook: unknown) => boolean): unknown[] {
  const kept: unknown[] = [];
  for (const group of groups) {
    const hooks = hooksOf(group);
    if (!hooks.some(isOurs)) {
      kept.push(group);
      continue;
    }
    const remaining = hooks.filter((hook) => !isOurs(hook));
    if (remaining.length > 0) kept.push({ ...(group as JsonObject), hooks: remaining });
  }
  return kept;
}

/**
 * What a hook's entry says beside its command, to a host that knows it: `asyncRewake` runs the hook in the
 * background and starts a turn when it exits with 2; `timeout` is the seconds it may take.
 */
type HookOptions = { readonly asyncRewake?: true; readonly timeout?: number };

/** A group of one command hook, with its matcher when given, and its options. */
export function commandGroup(command: string, matcher?: string, options: HookOptions = {}): JsonObject {
  const group: JsonObject = matcher === undefined ? {} : { matcher };
  group.hooks = [{ type: "command", command, ...options }];
  return group;
}

/** True when the groups hold exactly one hook `isOurs` picks, and it runs `command` in a group with `matcher` (none when undefined), and with each of `options` at its value. */
export function wiredOnce(groups: readonly unknown[], isOurs: (hook: unknown) => boolean, command: string, matcher?: string, options: HookOptions = {}): boolean {
  const wired = groups.flatMap((group) => hooksOf(group).filter(isOurs).map((found) => ({ group: group as HookGroup, found })));
  if (wired.length !== 1) return false;
  const { group, found } = wired[0]!;
  return commandOf(found) === command && group.matcher === matcher && Object.entries(options).every(([key, value]) => (found as JsonObject)[key] === value);
}

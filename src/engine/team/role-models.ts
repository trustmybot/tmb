// The model and effort each subagent role runs on. The project stores a pair per role; the host's
// adapter names the pairs it offers and writes each role's pair into the host's role definitions.
// The engine names no host and no model: it stores what it is given.
import type { Permission } from "../gates/index.ts";
import { type HostRoleModels, type RoleModel, SESSION_MODEL, SettingError, validateServerUrl } from "../workspace/index.ts";
import type { Capability } from "./prompt-types.ts";

/**
 * The model a role stores to run on the session's model and effort, whatever the role's header names.
 * A role with nothing stored runs on its header's pair, or on the host's counterpart of it; one
 * whose header names none, on the session's.
 */
export { SESSION_MODEL };

/** The pair that runs a role on the session's model and effort. */
export const SESSION_ROLE_MODEL: RoleModel = Object.freeze({ model: SESSION_MODEL });

/** Whether a stored pair runs its role on the session's model and effort. */
export function isSessionModel(pair: RoleModel): boolean {
  return pair.model === SESSION_MODEL;
}

/** One pair a host offers for a role, worded for a person new to tmb. */
export type ModelChoice = RoleModel & {
  /** The pair in a few words. */
  label: string;
  /** Its benefit and its cost, one short clause. */
  detail: string;
  /** Why the host recommends it, as the rest of a sentence; given on the recommended pair alone. */
  reason?: string;
};

/**
 * "Recommend models": what a host's adapter says about the models its subagents run on. The engine
 * words the questions from it and passes `startOn` to the planner; it knows no model of its own.
 */
export type ModelAdvice = {
  /** The pairs the host offers for a role, the recommended one first; none for a role it offers nothing for. */
  choices(role: string): readonly ModelChoice[];
  /** One line on how a start on this host names another model or effort for that one subagent. */
  readonly startOn: string;
};

/** What a host's run of a role is built from: the role's name, its model and effort on that host, the local server's base address when a local server serves it, and its capabilities and permissions when known. */
export type RoleRun = {
  readonly name: string;
  readonly model?: string;
  readonly effort?: string;
  readonly server?: string;
  readonly capabilities?: readonly Capability[];
  readonly permissions?: readonly Permission[];
};

/**
 * A host's command: its argv, what it reads on stdin (which is ended at once when there is none),
 * `warning` saying what the host will not do in the folder the command runs in, `env` holding
 * environment variables to set or (with undefined) remove from the inherited environment, and
 * `unsetEnvPrefixes` naming prefixes of inherited environment variables to remove before `env` is applied.
 */
export type HostCommand = {
  readonly argv: string[];
  readonly stdin?: string;
  readonly warning?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly unsetEnvPrefixes?: readonly string[];
};

/** A host's own run of one prompt as a role, `prompt` opening with the start line, `folder` where it runs and `projectDir` the project folder tmb resolved for the start. */
export type RoleCommand = (role: RoleRun, prompt: string, folder: string, projectDir: string) => HostCommand;

/** The model and effort a host's command names for a role, each absent when it names none and the host picks its own. */
export type CommandPair = { model?: string; effort?: string };

const commandPairs = new Map<string, (role: RoleRun) => CommandPair>();

/** Records which model and effort host `id`'s command names for a role; a later call for the same id replaces it. */
export function registerCommandPair(id: string, pair: (role: RoleRun) => CommandPair): void {
  commandPairs.set(id, pair);
}

/** The model and effort host `id`'s command names for `role`; none while no adapter registered them. */
export function commandPairOf(id: string, role: RoleRun): CommandPair {
  return commandPairs.get(id)?.(role) ?? {};
}

const roleCommands = new Map<string, RoleCommand>();

/** Records how host `id` runs a role as a command; a later call for the same id replaces it. */
export function registerRoleCommand(id: string, command: RoleCommand): void {
  roleCommands.set(id, command);
}

/** How host `id` runs a role as a command, or null while no adapter registered it. */
export function roleCommandOf(id: string): RoleCommand | null {
  return roleCommands.get(id) ?? null;
}

const interactiveCommands = new Map<string, RoleCommand>();

/** Records how host `id` runs an interactive local session as a role; a later call for the same id replaces it. */
export function registerInteractiveCommand(id: string, command: RoleCommand): void {
  interactiveCommands.set(id, command);
}

/** How host `id` runs an interactive local session as a role, or null while no adapter registered it. */
export function interactiveCommandOf(id: string): RoleCommand | null {
  return interactiveCommands.get(id) ?? null;
}

/** An effort's name: a word, so a model's name that holds a colon followed by a number is kept whole. */
const EFFORT_NAME = /^[A-Za-z][A-Za-z-]*$/;
/**
 * The efforts read after a local model's name. Local servers use words as tags too, such as
 * `llama3.1:latest`, so there any other word stays part of the name.
 */
const LOCAL_EFFORTS: ReadonlySet<string> = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
/** The separator between a model (with optional effort) and its local server, as `roleModelText` writes it. */
const SERVER_SEPARATOR = " at ";
const HTTP_SCHEME = /^https?:\/\//i;

/**
 * Reads `<model>`, `<model>:<effort>`, `<model> at <server>` or `<model>:<effort> at <server>` as a pair,
 * or the session word as the session's pair, matching `roleModelText`. Names are kept as typed; a model
 * whose part after the last colon is no effort word keeps that colon, and so does a local server's model
 * whose part is a word tag such as `latest`. Throws SettingError for an empty
 * model or effort, an invalid server address, or an effort or server on the session.
 */
export function parseRoleModel(text: string): RoleModel {
  const typed = text.trim();
  const sep = typed.lastIndexOf(SERVER_SEPARATOR);
  const after = sep === -1 ? "" : typed.slice(sep + SERVER_SEPARATOR.length).trim();
  const hasServer = sep !== -1 && HTTP_SCHEME.test(after);
  const server = hasServer ? validateServerUrl("a model's server", after) : undefined;
  const base = hasServer ? typed.slice(0, sep).trim() : typed;
  if (base.toLowerCase() === SESSION_MODEL) {
    if (server !== undefined) throw new SettingError(`${SESSION_MODEL} takes no server: the role runs on the session's own, got ${JSON.stringify(text)}`);
    return { ...SESSION_ROLE_MODEL };
  }
  const at = base.lastIndexOf(":");
  const effort = at === -1 ? "" : base.slice(at + 1).trim();
  const isEffort = server === undefined ? EFFORT_NAME.test(effort) : LOCAL_EFFORTS.has(effort.toLowerCase());
  if (at !== -1 && (effort === "" || isEffort || base.slice(0, at).trim().toLowerCase() === SESSION_MODEL)) {
    const model = base.slice(0, at).trim();
    if (model === "" || effort === "") throw new SettingError(`a model is given as <model> or <model>:<effort>, got ${JSON.stringify(text)}`);
    if (model.toLowerCase() === SESSION_MODEL) throw new SettingError(`${SESSION_MODEL} takes no effort: the role runs on the session's own, got ${JSON.stringify(text)}`);
    return server === undefined ? { model, effort } : { model, effort, server };
  }
  if (base === "") throw new SettingError(`a model is given as <model> or <model>:<effort>, got ${JSON.stringify(text)}`);
  return server === undefined ? { model: base } : { model: base, server };
}

/** Whether two pairs name the same model, effort and server. */
export function sameRoleModel(a: RoleModel, b: RoleModel): boolean {
  return a.model === b.model && a.effort === b.effort && a.server === b.server;
}

/** The stored role models with `changes` applied to the host's own map: a pair sets the role's own, null takes it away. Other hosts' maps stay. */
export function mergedRoleModels(current: HostRoleModels | null, host: string, changes: Readonly<Record<string, RoleModel | null>>): HostRoleModels {
  const own: Record<string, RoleModel> = { ...(current?.[host] ?? {}) };
  for (const [role, pair] of Object.entries(changes)) {
    if (pair === null) delete own[role];
    else own[role] = pair;
  }
  return { ...(current ?? {}), [host]: own };
}

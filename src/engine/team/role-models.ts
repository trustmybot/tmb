// Role model preferences and the host commands that run them.
import type { Permission } from "../gates/index.ts";
import { hasKeyShape } from "../platform/index.ts";
import { type API_BILLING, type HostRoleModels, isRoleModelFamily, type RoleModel, type RoleModelPair, sameRoleModelPair, SESSION_MODEL, type CatalogModel, modelRulesOf, type ModelSource } from "../workspace/index.ts";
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

/** Whether a role on this pair starts through `tmb role start` on its planner's own host too: a subagent has its session's server and sign-in. */
export function startsByCommand(pair: RoleModel): boolean {
  return pair.server !== undefined || pair.billing !== undefined;
}

/** A pair with nothing said of its billing, which a host's offers and a typed model never name. */
export function withoutBilling({ billing: _billing, max_usd: _max, ...pair }: RoleModel): RoleModel {
  return pair;
}

/** `answer`, a hosted model picked for a role, with the billing its stored pair has: a question about the model does not change who pays. */
export function withStoredBilling(answer: RoleModel, stored: RoleModel | undefined): RoleModel {
  if (stored?.billing === undefined || answer.server !== undefined || isSessionModel(answer)) return answer;
  return { ...answer, billing: stored.billing, ...(stored.max_usd === undefined ? {} : { max_usd: stored.max_usd }) };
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
  /** One line on how a start on this host names another model or effort for that one subagent; absent when no way is known. */
  readonly startOn?: string;
  /** A pair in the host's plain form, without what does not change its run: two pairs with one plain form run alike. Absent when every pair is its own. */
  plainPair?(pair: RoleModel): RoleModel;
};

const familyReaders = new Set<(model: string) => string | undefined>();

/** Registers how an adapter recognizes family keywords in its provider's model IDs. */
export function registerRoleModelFamily(read: (model: string) => string | undefined): void {
  familyReaders.add(read);
}

/** The unversioned family keyword for a hosted model, when it can be identified. */
export function roleModelFamilyOf(model: string): string | undefined {
  if (hasKeyShape(model)) return undefined;
  const name = model.trim().toLowerCase();
  for (const read of familyReaders) {
    const family = read(name.slice(name.lastIndexOf("/") + 1).split(":", 1)[0]!);
    if (family !== undefined && isRoleModelFamily(family)) return family;
  }
  return isRoleModelFamily(name) ? name : undefined;
}

/** A hosted preference from a model and effort read from user settings: the model's family, or its ID as it stands when no family is known. */
export function configuredRoleModel(model: unknown, effort: unknown): RoleModelPair | undefined {
  if (typeof model !== "string" || model.trim() === "" || hasKeyShape(model)) return undefined;
  const name = roleModelFamilyOf(model) ?? model.trim();
  const level = typeof effort === "string" && !hasKeyShape(effort) ? effort.trim() : "";
  return level === "" ? { model: name } : { model: name, effort: level };
}

/** The host's default pair for a role, the first one it recommends; undefined when it recommends none. */
export function defaultRoleModel(advice: ModelAdvice | undefined, role: string): RoleModel | undefined {
  const choice = advice?.choices(role)[0];
  if (choice === undefined) return undefined;
  const { model, effort, server } = choice;
  return { model, ...(effort === undefined ? {} : { effort }), ...(server === undefined ? {} : { server }) };
}

/** What a host's run of a role is built from: the role's name, its model and effort on that host, the local server's base address when a local server serves it, `billing` and the most it may spend when the user's API key pays for it, the most turns it may take, and its capabilities and permissions when known. */
export type RoleRun = {
  readonly name: string;
  readonly model?: string;
  readonly resolvedModel?: true;
  readonly configuredModel?: true;
  readonly effort?: string;
  readonly server?: string;
  readonly billing?: typeof API_BILLING;
  readonly maxUsd?: number;
  readonly maxTurns?: number;
  readonly capabilities?: readonly Capability[];
  readonly permissions?: readonly Permission[];
};

/**
 * A host's command: its argv, what it reads on stdin (which is ended at once when there is none),
 * `warning` saying what the host will not do in the folder the command runs in, `env` holding
 * environment variables to set or (with undefined) remove from the inherited environment, and
 * `unsetEnvPrefixes` naming prefixes of inherited environment variables to remove before `env` is applied, and
 * `paidProvider` the host's id of the provider that takes the user's API key, which the session must then name.
 */
export type HostCommand = {
  readonly argv: string[];
  readonly stdin?: string;
  readonly warning?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly unsetEnvPrefixes?: readonly string[];
  readonly paidProvider?: string;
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

/** The model and effort host `id`'s command names for `role`; the fallback when no adapter registered them. */
export function commandPairOf(id: string, role: RoleRun, fallback: CommandPair = {}): CommandPair {
  return commandPairs.get(id)?.(role) ?? fallback;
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

/**
 * How a host goes on with a session of its own that ended: `command` runs `prompt` as its next turn, as `role` with the same
 * model, sign-in and tools as `RoleCommand` gives it, and `holds` says whether the host still has the session `hostSessionId`.
 */
export type HostResume = {
  command(role: RoleRun, hostSessionId: string, prompt: string, folder: string, projectDir: string): HostCommand;
  holds(hostSessionId: string): boolean;
};

const resumes = new Map<string, HostResume>();

/** Records how host `id` goes on with a session; a later call for the same id replaces it. */
export function registerResume(id: string, resume: HostResume): void {
  resumes.set(id, resume);
}

/** How host `id` goes on with a session, or null while no adapter registered it. */
export function resumeOf(id: string): HostResume | null {
  return resumes.get(id) ?? null;
}

/** The endpoints of the role's choices in configured order. A single preference supplies both. */
export function roleModelBounds(preference: RoleModel): { minimum: RoleModelPair; maximum: RoleModelPair } {
  const { model, effort, choices } = preference;
  const pair = effort === undefined ? { model } : { model, effort };
  return { minimum: choices?.[0] ?? pair, maximum: choices?.at(-1) ?? pair };
}

/** Selects an allowed pair while keeping the role's server, billing and spending limit. */
export function selectRoleModel(preference: RoleModel, requested: RoleModelPair = preference): RoleModel | undefined {
  if (preference.choices !== undefined && !preference.choices.some((choice) => choice.effort === requested.effort && choice.model === (roleModelFamilyOf(requested.model) ?? requested.model))) return undefined;
  const { effort: _effort, ...settings } = preference;
  const { model, effort } = requested;
  return { ...settings, model, ...(effort === undefined ? {} : { effort }) };
}

type ModelResolution = { pair: RoleModelPair } | { error: string };

function releaseId({ id, effort }: CatalogModel): string {
  const slug = id.slice(id.lastIndexOf("/") + 1);
  return effort !== undefined && slug.endsWith(`-${effort}`) ? slug.slice(0, -effort.length - 1) : slug;
}

function latestModels(models: readonly CatalogModel[], family: string): CatalogModel[] {
  return [...models].sort((a, b) => {
    const byDate = (b.releasedAt ?? 0) - (a.releasedAt ?? 0);
    const [left, right] = [releaseId(a), releaseId(b)] as const;
    return byDate || Number(left === family) - Number(right === family) || right.localeCompare(left, "en", { numeric: true });
  });
}

export function resolveRoleModel(host: string, requested: RoleModelPair, source: ModelSource): ModelResolution {
  const rules = modelRulesOf(host);
  const catalog = rules.modelCatalog?.(source);
  const { model, effort } = requested;
  const alias = rules.modelAlias?.(model, source, effort);
  if (typeof alias === "object") return alias;
  const family = alias === undefined && isRoleModelFamily(model) && roleModelFamilyOf(model) === model && !rules.knownModels?.includes(model);
  const fallback = catalog === undefined && family ? rules.modelFallback?.(model, source, effort) : undefined;
  if (catalog === undefined && family && fallback === undefined && (rules.modelCatalog !== undefined || rules.modelAlias !== undefined)) {
    return { error: `model discovery is unavailable for ${host}; refresh the provider catalog to resolve the family "${model}", or name a full model ID` };
  }
  if (catalog === undefined && rules.modelCatalog === undefined && rules.modelAlias === undefined &&
      rules.knownModels !== undefined && !rules.knownModels.includes(model)) {
    return { error: `${host} does not know the model "${model}"; it knows ${rules.knownModels.join(", ")}` };
  }
  const matches = family
    ? latestModels(catalog?.models.filter((entry) => roleModelFamilyOf(entry.id) === model) ?? [], model)
    : catalog?.models.filter((entry) => entry.id === (alias ?? model)) ?? [];
  const supports = (entry: CatalogModel): boolean => {
    const fixed = entry.effort ?? rules.modelVariantEffort?.(entry.id);
    if (effort === undefined) return !family || fixed === undefined;
    return (fixed === undefined || fixed === effort) && (entry.efforts === undefined || entry.efforts.includes(effort));
  };
  const found = matches.find(supports);
  const incompatible = found === undefined ? matches[0] : undefined;
  if (incompatible !== undefined) {
    const fixed = incompatible.effort ?? rules.modelVariantEffort?.(incompatible.id);
    if (effort === undefined) {
      const variants = matches.filter((entry) => releaseId(entry) === releaseId(incompatible)).flatMap((entry) => entry.effort ?? []);
      return { error: `${host} requires an effort for "${model}"; select ${variants.join(", ")}` };
    }
    const detail = fixed === undefined ? `it takes ${incompatible.efforts?.join(", ") || "no effort override"}` : `it would run at "${fixed}"`;
    return { error: `${host} does not run "${incompatible.id}" at the effort "${effort}"; ${detail}` };
  }
  if (catalog !== undefined && found === undefined) {
    return { error: `${catalog.provider} does not list the ${family ? "family" : "model"} "${model}" in its model catalog` };
  }
  const resolved = found?.id ?? alias ?? fallback ?? model;
  const fixedEffort = found?.effort ?? rules.modelVariantEffort?.(resolved);
  if (effort !== undefined && fixedEffort !== undefined && fixedEffort !== effort) {
    return { error: `${host} does not run "${resolved}" at the effort "${effort}"; it would run at "${fixedEffort}"` };
  }
  const selectedEffort = effort ?? fixedEffort;
  return { pair: { model: resolved, ...(selectedEffort === undefined ? {} : { effort: selectedEffort }) } };
}

/** Whether two pairs name the same model, effort, server and billing. */
export function sameRoleModel(a: RoleModel, b: RoleModel): boolean {
  return sameRoleModelPair(a, b) && a.server === b.server && a.billing === b.billing && a.max_usd === b.max_usd;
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

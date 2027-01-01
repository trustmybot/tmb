// Role model preferences and the host commands that run them.
import type { Permission } from "../gates/index.ts";
import { hasKeyShape } from "../platform/index.ts";
import { type API_BILLING, type HostRoleModels, isRoleModelFamily, type RoleModel, type RoleModelPair, sameRoleModelPair, SESSION_MODEL, type CatalogModel, effortsOf, hostNameOf, modelRulesOf, type ModelSource, RELEASE_DATE } from "../workspace/index.ts";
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
  /** The full ID of the model behind a family, which setup stores when the host cannot resolve the family now. */
  fullId?: string;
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

const familyReaders = new Map<(model: string) => string | undefined, (model: string) => boolean>();

/**
 * Registers how an adapter recognizes family keywords in its provider's model IDs. `isQualified` says whether an ID names
 * more than its provider, family, version and date, such as a context size, which its family alone would lose.
 */
export function registerRoleModelFamily(read: (model: string) => string | undefined, isQualified: (model: string) => boolean = () => false): void {
  familyReaders.set(read, isQualified);
}

/** The family an adapter's provider names its model IDs by, and whether the name says more than that family's version; undefined for a name of a form no adapter knows. */
function readFamily(model: string): { family: string; qualified: boolean } | undefined {
  if (hasKeyShape(model)) return undefined;
  const name = model.trim().toLowerCase();
  const [id, ...suffixes] = name.slice(name.lastIndexOf("/") + 1).split(":") as [string, ...string[]];
  for (const [read, isQualified] of familyReaders) {
    const family = read(id);
    // A number after a colon is a version, as in `-v1:0`; anything else, such as `:free`, picks a variant.
    if (family !== undefined && isRoleModelFamily(family)) return { family, qualified: isQualified(id) || suffixes.some((suffix) => !/^\d+$/u.test(suffix)) };
  }
  return undefined;
}

function knownFamilyOf(model: string): string | undefined {
  return readFamily(model)?.family;
}

/** The unversioned family keyword for a hosted model: its known family, or the name itself when it has a keyword's form. */
export function roleModelFamilyOf(model: string): string | undefined {
  const name = model.trim().toLowerCase();
  return knownFamilyOf(model) ?? (isRoleModelFamily(name) && !hasKeyShape(model) ? name : undefined);
}

/** The model and effort read from the user's own host settings, as written; undefined when they name no model. */
export function configuredRoleModel(model: unknown, effort: unknown): RoleModelPair | undefined {
  if (typeof model !== "string" || model.trim() === "" || hasKeyShape(model)) return undefined;
  const level = typeof effort === "string" && !hasKeyShape(effort) ? effort.trim() : "";
  return level === "" ? { model: model.trim() } : { model: model.trim(), effort: level };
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

/**
 * Whether a pair starts on a host: `pair` is what the host is handed, `unverified` when nothing tmb can read says the host
 * runs it, so that the host answers, and `error` is the evidence that it cannot start.
 */
export type ModelResolution = { pair: RoleModelPair; unverified?: true } | { error: string };

/** A model's ID without its provider, the effort it is listed for and its release date. */
function releaseId({ id, effort }: CatalogModel): string {
  const slug = id.slice(id.lastIndexOf("/") + 1);
  return (effort !== undefined && slug.endsWith(`-${effort}`) ? slug.slice(0, -effort.length - 1) : slug).replace(RELEASE_DATE, "");
}

function byVersion(a: CatalogModel, b: CatalogModel): number {
  const [left, right] = [a, b].map((model) => (releaseId(model).match(/\d+/gu) ?? []).map(Number)) as [number[], number[]];
  for (let at = 0; at < Math.max(left.length, right.length); at++) {
    const difference = (left[at] ?? -1) - (right[at] ?? -1);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** The order of `models` of one family, the oldest first. Release dates order them only when each has one, as a mix of dates and versions gives no one order. */
function byAge(models: readonly CatalogModel[]): (a: CatalogModel, b: CatalogModel) => number {
  const dated = models.every(({ releasedAt }) => releasedAt !== undefined);
  return (a, b) => (dated ? a.releasedAt! - b.releasedAt! : 0) || byVersion(a, b);
}

/** The offered models of a family, the latest first. */
function latestModels(models: readonly CatalogModel[], family: string): CatalogModel[] {
  const own = models.filter((entry) => entry.notOffered !== true && roleModelFamilyOf(entry.id) === family);
  const age = byAge(own);
  return own.sort((a, b) => age(b, a) || b.id.localeCompare(a.id, "en", { numeric: true }));
}

/** Whether `family` resolved to a model older than `own`, an ID of that family. False when the host resolves the family itself, or to a name whose version tmb cannot read. */
function resolvesToOlder(host: string, family: string, resolved: string, own: string, source: ModelSource): boolean {
  if (resolved === family || knownFamilyOf(resolved) !== family) return false;
  const models = modelRulesOf(host).modelCatalog?.(source)?.models ?? [];
  const entry = (id: string): CatalogModel => models.find((model) => model.id === id) ?? { id };
  const [found, wanted] = [entry(resolved), entry(own)];
  return byAge([...latestModels(models, family), found, wanted])(found, wanted) < 0;
}

/**
 * Whether `requested` starts on `host`, and as which model and effort. `bounded` says that its model comes from a role's
 * `choices`, which hold families alone; any other word can also be a model's own name. An ID that carries its effort runs at that one.
 */
export function resolveRoleModel(host: string, requested: RoleModelPair, source: ModelSource, bounded = false): ModelResolution {
  const rules = modelRulesOf(host);
  const { model, effort } = requested;
  const alias = rules.modelAlias?.(model, source, effort);
  const handed = (id: string, verified: boolean, listed?: CatalogModel): ModelResolution => {
    const level = listed?.effort ?? rules.modelVariantEffort?.(id) ?? effort;
    return { pair: { model: id, ...(level === undefined ? {} : { effort: level }) }, ...(verified ? {} : { unverified: true as const }) };
  };
  if (rules.modelCatalog === undefined) {
    if (alias === undefined && rules.modelAlias === undefined && rules.knownModels?.includes(model) === false) {
      return { error: `${host} does not know the model "${model}"; it knows ${rules.knownModels.join(", ")}` };
    }
    return handed(alias?.model ?? model, alias === undefined ? rules.knownModels !== undefined : alias.unverified !== true);
  }
  const catalog = rules.modelCatalog(source);
  const word = alias === undefined && isRoleModelFamily(model) && !rules.knownModels?.includes(model);
  const matches = word ? latestModels(catalog?.models ?? [], model) : catalog?.models.filter(({ id }) => id === (alias?.model ?? model)) ?? [];
  // A family's variants are told apart by their effort; an exact ID runs at its own.
  const supports = (entry: CatalogModel): boolean => {
    const fixed = word ? entry.effort ?? rules.modelVariantEffort?.(entry.id) : undefined;
    if (effort === undefined) return fixed === undefined;
    return (fixed === undefined || fixed === effort) && (entry.efforts === undefined || entry.efforts.includes(effort));
  };
  const found = matches.find(supports);
  if (found !== undefined) return handed(found.id, catalog?.origin !== "shipped", found);
  const [incompatible] = matches;
  if (incompatible !== undefined) {
    const fixed = incompatible.effort ?? rules.modelVariantEffort?.(incompatible.id);
    if (effort === undefined) {
      const variants = matches.filter((entry) => releaseId(entry) === releaseId(incompatible)).flatMap((entry) => entry.effort ?? []);
      return { error: `${host} requires an effort for "${model}"; select ${variants.join(", ")}` };
    }
    const detail = fixed === undefined ? `it takes ${incompatible.efforts?.join(", ") || "no effort override"}` : `it would run at "${fixed}"`;
    return { error: `${host} does not run "${incompatible.id}" at the effort "${effort}"; ${detail}` };
  }
  const family = word && (bounded || knownFamilyOf(model) === model);
  if (catalog !== undefined && (catalog.origin === "configured" || (family && catalog.origin !== "shipped"))) {
    return { error: `${catalog.provider} does not list the ${family ? "family" : "model"} "${model}" in its model catalog` };
  }
  if (family) {
    return { error: `model discovery is unavailable for ${host}; refresh the provider catalog to resolve the family "${model}", or name a full model ID` };
  }
  return handed(alias?.model ?? model, false);
}

/** The refusal of a pair for a role with `choices`, naming the pairs it allows. */
function outsideChoices(role: string, choices: readonly RoleModelPair[], pair: RoleModelPair): string {
  const options = choices.map(({ model, effort }) => `${model} (${effort ?? "default"} effort)`).join(", ");
  return `the ${role}'s model pair "${pair.model}" at "${pair.effort ?? "default"}" effort is outside its allowed choices; choose ${options}`;
}

/** Why the role's `choices` leave out the pair as asked; undefined when they hold it, or when the role has none. */
export function choicesRefusal(role: string, preference: RoleModel | undefined, asked: RoleModelPair): string | undefined {
  if (preference?.choices === undefined || selectRoleModel(preference, asked) !== undefined) return undefined;
  return outsideChoices(role, preference.choices, asked);
}

/**
 * Whether a role with the stored `preference` starts on `requested`, by command or natively. `choices` bound the pair as asked:
 * the model it resolves to is refused only when it is known to be of another family, or to run at another effort.
 */
export function startPair(host: string, role: string, preference: RoleModel | undefined, requested: RoleModelPair, source: ModelSource): ModelResolution {
  const choices = preference?.choices;
  if (choices === undefined) return resolveRoleModel(host, requested, source);
  const rules = modelRulesOf(host);
  const effort = requested.effort ?? rules.modelVariantEffort?.(requested.model);
  const asked = { model: requested.model, ...(effort === undefined ? {} : { effort }) };
  const refusal = choicesRefusal(role, preference, asked);
  if (refusal !== undefined) return { error: refusal };
  const resolved = resolveRoleModel(host, asked, source, true);
  if ("error" in resolved) return resolved;
  const family = knownFamilyOf(resolved.pair.model);
  // A word the host itself lists, such as an alias of its own, names its model whatever that model's family.
  const otherFamily = family !== undefined && family !== roleModelFamilyOf(asked.model) && !rules.knownModels?.includes(asked.model);
  return otherFamily || (effort !== undefined && resolved.pair.effort !== effort) ? { error: outsideChoices(role, choices, resolved.pair) } : resolved;
}

/** The pair setup stores for a role, and why it is not the user's own default as written; `pair` is missing when nothing can start. */
export type SetupRoleModel = { pair?: RoleModelPair; why?: string };

/**
 * What setup stores for a role: a pair not known to fail. The user's default comes first, without an effort the host is not known
 * to take: as its family when that loses only a version or a date and resolves to one of its models that is no older, else as
 * written, else as its family on an older model; then the first recommendation that starts, by its family when that is known to resolve.
 */
export function setupRoleModel(host: string, role: string, configured: RoleModelPair | undefined, recommended: readonly ModelChoice[], source: ModelSource): SetupRoleModel {
  const withModel = (model: string, { effort }: RoleModelPair): RoleModelPair => ({ model, ...(effort === undefined ? {} : { effort }) });
  const byFamily = (pair: RoleModelPair): { pair: RoleModelPair; resolved: string; unverified?: true } | undefined => {
    const family = knownFamilyOf(pair.model);
    if (family === undefined) return undefined;
    const wanted = withModel(family, pair);
    const resolved = startPair(host, role, { ...wanted, choices: [wanted] }, wanted, source);
    return "error" in resolved ? undefined : { ...resolved, pair: wanted, resolved: resolved.pair.model };
  };
  let why = "its settings name no default model tmb can read";
  if (configured !== undefined) {
    if (modelRulesOf(host).isSettingWord?.(configured.model) === true) why = `"${configured.model}" is a choice for a session and names no model a role can run on`;
    else {
      const efforts = effortsOf(host);
      const effortLeftOut = configured.effort !== undefined && efforts?.includes(configured.effort) === false;
      const own = effortLeftOut ? { model: configured.model } : configured;
      const said = effortLeftOut ? { why: `${hostNameOf(host)} does not take the effort "${configured.effort}"; it takes ${efforts!.join(", ")}` } : {};
      const family = readFamily(own.model)?.qualified === true ? undefined : byFamily(own);
      const resolves = family !== undefined && !family.unverified;
      const older = resolves && resolvesToOlder(host, family.pair.model, family.resolved, own.model, source);
      if (resolves && !older) return { pair: family.pair, ...said };
      const exact = resolveRoleModel(host, own, source);
      if (!("error" in exact)) return { pair: own, ...said };
      why = exact.error;
      if (older) return { pair: family!.pair, why };
    }
  }
  for (const choice of recommended) {
    const family = byFamily(choice);
    if (family !== undefined && (!family.unverified || choice.fullId === undefined)) return { pair: family.pair, why };
    const pair = withModel(choice.fullId ?? choice.model, choice);
    if (!("error" in resolveRoleModel(host, pair, source))) return { pair, why };
  }
  return { why };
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

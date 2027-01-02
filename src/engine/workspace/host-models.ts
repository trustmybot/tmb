export type CatalogModel = { id: string; efforts?: readonly string[]; effort?: string; releasedAt?: number;
  /** The provider hides the model or does not serve it as this start pays, so a family never picks it. */
  notOffered?: true;
};
export type ModelSource = {
  projectDir: string;
  /** Current working directory for a native start, or launch directory for a generated command. */
  folder?: string;
  /** Primary directory reported by the host for an existing session. */
  hostProjectDir?: string;
  /** Model reported for the parent session of a native subagent start. */
  sessionModel?: string;
  billing?: "api";
};
/**
 * The models a host can run, as far as tmb can read. `configured`: the user named this catalog, so it says which models to offer.
 * `shipped`: the host's own list could not be read and these are tmb's recommendations. With neither, it is the host's own
 * list. Any of them can be out of date or cut short, so the host answers for an ID it leaves out.
 */
export type ModelCatalog = { provider: string; models: readonly CatalogModel[]; origin?: "configured" | "shipped" };

// What the engine is told about each host and its models, by the host's adapter when it loads: the host's name, the models
// a host knows, whether its agent files take an effort, how it is billed when its files never say it, and whether it is the host an old `role_models` of roles straight to pairs belonged
// to. The engine names no host and no model: an adapter registers its own.
import type { Billing } from "../record/index.ts";

export type HostModelRules = {
  /** Model IDs or aliases known by the adapter. Dynamic catalogs may include further IDs. */
  knownModels?: readonly string[];
  modelCatalog?: (source: ModelSource) => ModelCatalog | undefined;
  /** The provider a start uses, also when its models cannot be read. Left out, tmb cannot tell a start the API bills from another one by its provider. */
  modelProvider?: (source: ModelSource) => string;
  /** The model a word of the host's own stands for; `unverified` when only the host can tell which model that is. */
  modelAlias?: (family: string, source: ModelSource, effort?: string) => { model: string; unverified?: true } | undefined;
  /** Whether a word of the host's own settings chooses models for a session and is no model a role can run on. */
  isSettingWord?: (model: string) => boolean;
  /** The effort an ID of the host's carries. A host with this rule takes an effort in the ID alone, so an ID without one takes none. */
  modelVariantEffort?: (model: string) => string | undefined;
  needsCommandForModel?: (pair: { model: string; effort?: string }) => boolean;
  nativeModelPair?: (source: ModelSource, role: string) => { model?: string; effort?: string } | undefined;
  /** Whether the model and effort of a role's agent file win over those the call that starts its subagent names. Left out, the call's win. */
  agentFileWins?: boolean;
  /** Whether a `role_models` that maps roles straight to pairs, as files did before one table per host, reads as this host's. */
  readsOldRoleModels?: boolean;
  /** Whether the host's agent files take no effort, so a role's start there asks for none, whatever its pair or header names. */
  takesNoEffort?: boolean;
  /** Whether the host can run a role on a model a local server serves (`server` in `role_models` or `--server` on `tmb role start`). */
  takesServer?: boolean;
  /** Whether tmb can start the host on the user's own API key (`billing` in `role_models` or `--billing` on `tmb role start`). */
  takesApiKey?: boolean;
  /** Why the host cannot ask OpenRouter for one serving company or quantization; left out on a host that can. */
  noOpenRouterPin?: string;
  /** The efforts the host takes; an effort named for one start that is not among them is refused. Left out, the host's own command judges it. */
  efforts?: readonly string[];
  /** Whether a model's name is a full id, which a run's reported model can be compared with, and not an alias. Left out, every name is one. */
  isFullModelId?: (model: string) => boolean;
  /** How the host is billed, for a host whose own files never say it. Left out, its session file is to say it. */
  billedAs?: Billing;
};

const hosts = new Map<string, HostModelRules>();
const names = new Map<string, string>();
const startOnly = new Set<string>();

/** Records that host `id` gives tmb no way to tell a planner's session its news at each turn, so one hears of it at its start alone. */
export function registerNewsAtStartOnly(id: string): void {
  startOnly.add(id);
}

/** Whether a planner's session on the host is told its news at each turn; true for a host that said nothing. */
export const hearsAtTurns = (id: string): boolean => !startOnly.has(id);

/** Records the display name of host `id`, for a question that names the host to the Human. */
export function registerHostName(id: string, name: string): void {
  names.set(id, name);
}

/** The display name of host `id`, or its id while no adapter gave one. */
export function hostNameOf(id: string): string {
  return names.get(id) ?? id;
}

/** Records the rules of host `id`; a later call for the same id replaces them. */
export function registerHostModels(id: string, rules: HostModelRules): void {
  hosts.set(id, rules);
}

/**
 * A model's name read for its parts, whatever its case: the `provider/` it opens with, the name alone, and the context size
 * it ends in, such as `[1m]`; each part is empty when the name has none.
 */
export function modelNameOf(model: string): { provider: string; name: string; context: string } {
  const [, provider = "", name = "", context = ""] = /^(.*\/)?(.*?)(\[\d+[km]\])?$/su.exec(model.trim().toLowerCase())!;
  return { provider, name, context };
}

/** The effort a model's ID carries on host `id`; undefined when it carries none, or the host's IDs never do. */
export function variantEffortOf(id: string, model: string): string | undefined {
  return modelRulesOf(id).modelVariantEffort?.(modelNameOf(model).name);
}

export function modelRulesOf(id: string): HostModelRules {
  return hosts.get(id) ?? {};
}

/** The full model IDs host `id` knows, or null while it lists none. */
export function knownModelsOf(id: string): readonly string[] | null {
  return hosts.get(id)?.knownModels ?? null;
}

/** Whether a role on host `id` can be given an effort; true for a host that says nothing of it. */
export function hostTakesEffort(id: string): boolean {
  return hosts.get(id)?.takesNoEffort !== true;
}

/** Whether host `id` can run a role on a local server; false for a host that says nothing of it. */
export function hostTakesServer(id: string): boolean {
  return hosts.get(id)?.takesServer === true;
}

/** Whether tmb can start host `id` on the user's own API key; false for a host that says nothing of it. */
export function hostTakesApiKey(id: string): boolean {
  return hosts.get(id)?.takesApiKey === true;
}

/** How host `id` is billed as its adapter registered it; null for a host that says nothing of it. */
export function billedAs(id: string): Billing | null {
  return hosts.get(id)?.billedAs ?? null;
}

/** The efforts host `id` takes, or null while it lists none. */
export function effortsOf(id: string): readonly string[] | null {
  return hosts.get(id)?.efforts ?? null;
}

/** What a host may add to a full id for the very same model: its context size, such as `[1m]`. */
const CONTEXT_SIZE = /\[[^\]]*\]$/u;
/** The release date that ends an id's dated form: `-20251001`, `@20251001` or `-2025-10-01`. */
export const RELEASE_DATE = /(?:[-@]\d{8}|-\d{4}-\d{2}-\d{2})$/u;

/** Whether `reported` is another model than the full id `named` on host `id`; false for an alias, which names no one model. The dated form of `named` is the same model. */
export function isAnotherModel(id: string, named: string, reported: string): boolean {
  if (hosts.get(id)?.isFullModelId?.(named) === false) return false;
  const [asked, ran] = [named, reported].map((model) => model.replace(CONTEXT_SIZE, "").toLowerCase()) as [string, string];
  return ran !== asked && ran.replace(RELEASE_DATE, "") !== asked;
}

/** The id of the host an old role-to-pair `role_models` reads as, or null while no host claims it. */
export function oldRoleModelsHost(): string | null {
  for (const [id, rules] of hosts) if (rules.readsOldRoleModels === true) return id;
  return null;
}

// What the engine is told about each host and its models, by the host's adapter when it loads: the host's name, the models
// a host knows, whether its agent files take an effort, how it is billed when its files never say it, and whether it is the host an old `role_models` of roles straight to pairs belonged
// to. The engine names no host and no model: an adapter registers its own.
import type { Billing } from "../record/index.ts";

export type HostModelRules = {
  /** The full model IDs the host knows; a pair naming another is refused. Left out, any name is kept as typed. */
  knownModels?: readonly string[];
  /** Whether a `role_models` that maps roles straight to pairs, as files did before one table per host, reads as this host's. */
  readsOldRoleModels?: boolean;
  /** Whether the host's agent files take no effort, so a role's start there asks for none, whatever its pair or header names. */
  takesNoEffort?: boolean;
  /** Whether the host can run a role on a model a local server serves (`server` in `role_models` or `--server` on `tmb role start`). */
  takesServer?: boolean;
  /** Whether tmb can start the host on the user's own API key (`billing` in `role_models` or `--billing` on `tmb role start`). */
  takesApiKey?: boolean;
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
const RELEASE_DATE = /(?:[-@]\d{8}|-\d{4}-\d{2}-\d{2})$/u;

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

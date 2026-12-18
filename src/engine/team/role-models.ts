// The model and effort each subagent role runs on. The project stores a pair per role; the host's
// adapter names the pairs it offers and writes each role's pair into the host's role definitions.
// The engine names no host and no model: it stores what it is given.
import { type RoleModel, type RoleModels, SESSION_MODEL, SettingError } from "../workspace/index.ts";

/**
 * The model a role stores to run on the session's model and effort, whatever the role's header names.
 * A role with nothing stored runs on its header's pair; one whose header names none, on the session's.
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
  /** Its benefit and its cost, in one line. */
  detail: string;
  /** Its benefit alone, one short line; with `cost`, the card shows the two in place of `detail`. */
  benefit?: string;
  /** Its risk or cost alone, one short line. */
  cost?: string;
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

/** An effort's name: a word, so a model's name that holds a colon followed by a number is kept whole. */
const EFFORT_NAME = /^[A-Za-z][A-Za-z-]*$/;

/**
 * Reads `<model>` or `<model>:<effort>` as a pair, or the session word as the session's pair. Names
 * are kept as typed. Throws SettingError for an empty model or effort, or an effort on the session.
 */
export function parseRoleModel(text: string): RoleModel {
  const typed = text.trim();
  if (typed.toLowerCase() === SESSION_MODEL) return { ...SESSION_ROLE_MODEL };
  const at = typed.lastIndexOf(":");
  const effort = at === -1 ? "" : typed.slice(at + 1).trim();
  if (at !== -1 && (effort === "" || EFFORT_NAME.test(effort))) {
    const model = typed.slice(0, at).trim();
    if (model === "" || effort === "") throw new SettingError(`a model is given as <model> or <model>:<effort>, got ${JSON.stringify(text)}`);
    if (model.toLowerCase() === SESSION_MODEL) throw new SettingError(`${SESSION_MODEL} takes no effort: the role runs on the session's own, got ${JSON.stringify(text)}`);
    return { model, effort };
  }
  if (typed === "") throw new SettingError(`a model is given as <model> or <model>:<effort>, got ${JSON.stringify(text)}`);
  return { model: typed };
}

/** Whether two pairs name the same model and effort. */
export function sameRoleModel(a: RoleModel, b: RoleModel): boolean {
  return a.model === b.model && a.effort === b.effort;
}

/** The stored role models with `changes` applied: a pair sets the role's own, null takes it away. */
export function mergedRoleModels(current: RoleModels | null, changes: Readonly<Record<string, RoleModel | null>>): RoleModels {
  const next: RoleModels = { ...(current ?? {}) };
  for (const [role, pair] of Object.entries(changes)) {
    if (pair === null) delete next[role];
    else next[role] = pair;
  }
  return next;
}

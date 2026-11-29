// The model and effort each subagent role runs on. The project stores a pair per role; the host's
// adapter names the pairs it offers and writes each role's pair into the host's role definitions.
// The engine names no host and no model: it stores what it is given.
import { type RoleModel, type RoleModels, SettingError } from "../workspace/index.ts";

/** The word that takes a role's own model away, so it runs on the session's. */
export const SESSION_MODEL = "session";

/** One pair a host offers for a role, worded for a person new to tmb. */
export type ModelChoice = RoleModel & {
  /** The pair in a few words. */
  label: string;
  /** Its benefit and its cost, in one line. */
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

/** An effort's name: a word, so a model's name that holds a colon followed by a number is kept whole. */
const EFFORT_NAME = /^[A-Za-z][A-Za-z-]*$/;

/**
 * Reads `<model>` or `<model>:<effort>` as a pair, or the session word as null. Names are kept as
 * typed. Throws SettingError for an empty model or effort.
 */
export function parseRoleModel(text: string): RoleModel | null {
  const typed = text.trim();
  if (typed.toLowerCase() === SESSION_MODEL) return null;
  const at = typed.lastIndexOf(":");
  const effort = at === -1 ? "" : typed.slice(at + 1).trim();
  if (at !== -1 && (effort === "" || EFFORT_NAME.test(effort))) {
    const model = typed.slice(0, at).trim();
    if (model === "" || effort === "") throw new SettingError(`a model is given as <model> or <model>:<effort>, got ${JSON.stringify(text)}`);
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

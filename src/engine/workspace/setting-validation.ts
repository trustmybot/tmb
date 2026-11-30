// Checks each setting's value before it is stored, and refuses a role model for a role that runs no
// subagent: every refusal is a SettingError that says what failed.
import { RESOLUTION_STRATEGIES, type ResolutionStrategy } from "../graph/index.ts";
import { HUMAN_ROLE, isRoleName, isShippedRole } from "../gates/permissions.ts";
import type { Store } from "../record/index.ts";
import { renamedHint } from "./setting-renames.ts";
import { AVAILABLE_REVIEW_MODES, HOST_ROLES, type HostRole, type HostRoles, ISSUE_SYNC_MODES, type IssueSync, type RepoPolicies, type RepoPolicy, type ReviewMode, type RoleModel, type RoleModels, SETTING_NAMES, type SettingName, type SettingValues } from "./setting-types.ts";

export class SettingError extends Error {
  override name = "SettingError";
}

function nonEmptyText(name: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new SettingError(`${name} must be a non-empty text, got ${JSON.stringify(value)}`);
  return value.trim();
}

function reviewMode(value: unknown): ReviewMode {
  if (!AVAILABLE_REVIEW_MODES.includes(value as ReviewMode)) {
    throw new SettingError(`review mode must be ${AVAILABLE_REVIEW_MODES.join(" or ")}, got ${JSON.stringify(value)}`);
  }
  return value as ReviewMode;
}

/** Checks a resolution strategy for the code graph's edges (trustmybot/tmb#311). Throws SettingError. */
function resolutionStrategy(value: unknown): ResolutionStrategy {
  if (!RESOLUTION_STRATEGIES.includes(value as ResolutionStrategy)) throw new SettingError(`graph resolution must be ${RESOLUTION_STRATEGIES.join(" or ")}, got ${JSON.stringify(value)}`);
  return value as ResolutionStrategy;
}

/** Checks one host role. Throws SettingError. */
export function validateHostRole(value: unknown): HostRole {
  if (!HOST_ROLES.includes(value as HostRole)) throw new SettingError(`a host's role must be ${HOST_ROLES.join(" or ")}, got ${JSON.stringify(value)}`);
  return value as HostRole;
}

function hostRoles(value: unknown): HostRoles {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new SettingError(`host roles must map each host to its role, got ${JSON.stringify(value)}`);
  const roles: HostRoles = {};
  for (const host of Object.keys(value).sort()) roles[nonEmptyText("a host", host)] = validateHostRole((value as Record<string, unknown>)[host]);
  return roles;
}

function checkList(value: unknown): string[] {
  if (!Array.isArray(value)) throw new SettingError(`checks must be a list of commands, got ${JSON.stringify(value)}`);
  return value.map((check) => nonEmptyText("each check", check));
}

/**
 * Checks the shared folders: each a folder's path inside the repo, relative, with forward slashes,
 * named once. Throws SettingError.
 */
function folderList(value: unknown): string[] {
  if (!Array.isArray(value)) throw new SettingError(`shared folders must be a list of folders inside the repo, got ${JSON.stringify(value)}`);
  const folders = value.map((folder) => {
    const name = nonEmptyText("each shared folder", folder).replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
    const parts = name.split("/");
    if (name.startsWith("/") || /^[A-Za-z]:/.test(name) || parts.some((part) => part === "" || part === "." || part === "..") || name === ".git" || name.startsWith(".git/")) {
      throw new SettingError(`a shared folder is named by its path inside the repo, such as node_modules or apps/web/.venv, got ${JSON.stringify(folder)}`);
    }
    return name;
  });
  return [...new Set(folders)];
}

/** Checks a repo's name: a path inside the workspace, relative, with forward slashes. Throws SettingError. */
export function validateRepoName(value: unknown): string {
  const name = nonEmptyText("a repo's name", value).replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = name.split("/");
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name) || parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new SettingError(`a repo is named by its path inside the workspace, such as tmb or apps/web, got ${JSON.stringify(value)}`);
  }
  return name;
}

/** Checks the role models for shape only: each role a role's name, each pair a non-empty model and, when given, effort. Throws SettingError. */
function roleModels(value: unknown): RoleModels {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new SettingError(`role models must map each role to its model and effort, got ${JSON.stringify(value)}`);
  const models: RoleModels = {};
  for (const role of Object.keys(value).sort()) {
    if (!isRoleName(role)) throw new SettingError(`a role is named in lowercase letters, digits and -, got ${JSON.stringify(role)}`);
    const given = (value as Record<string, unknown>)[role];
    if (typeof given !== "object" || given === null || Array.isArray(given)) throw new SettingError(`the role ${role}'s model must be an object with model and effort, got ${JSON.stringify(given)}`);
    const fields = given as Record<string, unknown>;
    const unknown = Object.keys(fields).filter((key) => key !== "model" && key !== "effort");
    if (unknown.length > 0) throw new SettingError(`the role ${role}'s model takes model and effort, not ${unknown.join(", ")}`);
    const pair: RoleModel = { model: nonEmptyText(`the role ${role}'s model`, fields.model) };
    if (fields.effort !== undefined) pair.effort = nonEmptyText(`the role ${role}'s effort`, fields.effort);
    models[role] = pair;
  }
  return models;
}

/** Whether a role runs as a subagent, so takes a model of its own: the worker, the reviewer and the roles the project created. */
function takesRoleModel(role: string, created: ReadonlySet<string>): boolean {
  return (isShippedRole(role) && role !== HUMAN_ROLE && role !== "planner") || created.has(role);
}

/**
 * The role models with each stored pair of a role that no longer exists dropped: a pair left from a
 * deleted role is carried by every merge, and is not the caller's to answer for. A pair that differs
 * from the stored one is the caller's own, so it stays to be refused.
 */
export function withoutStalePairs(store: Store, models: RoleModels): RoleModels {
  const stored = store.newestSettingChange("role_models", null, true)?.newValue;
  if (stored === undefined || stored === null) return models;
  const before = JSON.parse(stored) as RoleModels;
  const created = new Set(store.listRoles().map((role) => role.name));
  const kept: RoleModels = {};
  for (const [role, pair] of Object.entries(models)) {
    const was = before[role];
    const stale = !takesRoleModel(role, created) && was !== undefined && was.model === pair.model && was.effort === pair.effort;
    if (!stale) kept[role] = pair;
  }
  return kept;
}

/**
 * Why a role in `models` takes no model of its own, or null when each may: the worker, the reviewer
 * and the roles the project created run as subagents; the planner and the Human do not.
 */
export function roleModelsRefusal(store: Store, models: RoleModels): string | null {
  const created = new Set(store.listRoles().map((role) => role.name));
  const others = Object.keys(models).filter((role) => !takesRoleModel(role, created));
  if (others.length === 0) return null;
  return `a model is set for the worker, the reviewer or a role the project created, not ${others.join(", ")}${created.size === 0 ? "" : `; the project's roles are ${[...created].join(", ")}`}`;
}

function repoPolicies(value: unknown): RepoPolicies {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new SettingError(`repos must map each repo to its policy, got ${JSON.stringify(value)}`);
  const repos: RepoPolicies = {};
  for (const raw of Object.keys(value).sort()) {
    const name = validateRepoName(raw);
    const given = (value as Record<string, unknown>)[raw];
    if (typeof given !== "object" || given === null || Array.isArray(given)) throw new SettingError(`the repo ${name}'s policy must be an object, got ${JSON.stringify(given)}`);
    const fields = given as Record<string, unknown>;
    const unknown = Object.keys(fields).filter((key) => !["base_branch", "checks", "shared_folders", "review_mode", "graph_resolution", "exempt", "git"].includes(key));
    if (unknown.length > 0) throw new SettingError(`the repo ${name}'s policy takes base_branch, checks, shared_folders, review_mode, graph_resolution, exempt and git, not ${unknown.join(", ")}${renamedHint(unknown)}`);
    if (fields.git !== undefined) {
      // A folder that is no repo takes no policy: tmb records it and leaves it alone.
      if (fields.git !== false) throw new SettingError(`git is given only as false, for a folder that is not a repo; got ${JSON.stringify(fields.git)} for ${name}`);
      if (Object.keys(fields).length > 1) throw new SettingError(`the folder ${name} is not a repo, so it takes no base_branch, checks, shared_folders, review_mode, graph_resolution or exempt`);
      repos[name] = { git: false };
      continue;
    }
    const policy: RepoPolicy = {};
    if (fields.exempt !== undefined && typeof fields.exempt !== "boolean") throw new SettingError(`the repo ${name}'s exempt must be true or false, got ${JSON.stringify(fields.exempt)}`);
    if (fields.exempt === true) policy.exempt = true;
    if (fields.base_branch !== undefined) policy.base_branch = nonEmptyText(`the repo ${name}'s base branch`, fields.base_branch);
    if (fields.checks !== undefined) policy.checks = checkList(fields.checks);
    if (fields.shared_folders !== undefined) policy.shared_folders = folderList(fields.shared_folders);
    if (fields.review_mode !== undefined) policy.review_mode = reviewMode(fields.review_mode);
    if (fields.graph_resolution !== undefined) policy.graph_resolution = resolutionStrategy(fields.graph_resolution);
    if (policy.exempt !== true && policy.base_branch === undefined) throw new SettingError(`the repo ${name} needs a base_branch, or exempt: true`);
    repos[name] = policy;
  }
  return repos;
}

/** Checks a value for a setting and returns it as it is stored: text trimmed. Throws SettingError. */
export function validateSetting<N extends SettingName>(name: N, value: unknown): SettingValues[N] {
  switch (name) {
    case "host":
      return nonEmptyText("host", value) as SettingValues[N];
    case "host_roles":
      return hostRoles(value) as SettingValues[N];
    case "base_branch":
      return nonEmptyText("base branch", value) as SettingValues[N];
    case "review_mode":
      return reviewMode(value) as SettingValues[N];
    case "checks":
      return checkList(value) as SettingValues[N];
    case "shared_folders":
      return folderList(value) as SettingValues[N];
    case "graph_resolution":
      return resolutionStrategy(value) as SettingValues[N];
    case "repos":
      return repoPolicies(value) as SettingValues[N];
    case "issue_sync":
      if (!ISSUE_SYNC_MODES.includes(value as IssueSync)) throw new SettingError(`issue sync must be ${ISSUE_SYNC_MODES.join(" or ")}, got ${JSON.stringify(value)}`);
      return value as SettingValues[N];
    case "role_models":
      return roleModels(value) as SettingValues[N];
  }
  throw new SettingError(`unknown setting ${JSON.stringify(name)}; the settings are ${SETTING_NAMES.join(", ")}`);
}

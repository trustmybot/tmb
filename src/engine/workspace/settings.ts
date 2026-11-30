// The project's configuration lives in the record: each change to a setting is one
// setting_changes row, and a setting's current value is its newest row (trustmybot/tmb#408).
import { runningName } from "../platform/index.ts";
import { DEFAULT_RESOLUTION_STRATEGY, RESOLUTION_STRATEGIES, type ResolutionStrategy } from "../graph/index.ts";
import { HUMAN_ROLE, isRoleName, isShippedRole } from "../gates/permissions.ts";
import type { Actor, Role, Store } from "../record/index.ts";

export const SETTING_NAMES = ["host", "host_roles", "base_branch", "review_mode", "checks", "shared_folders", "graph_resolution", "repos", "issue_sync", "role_models"] as const;
export type SettingName = (typeof SETTING_NAMES)[number];

/**
 * How much of the remote's issues the syncer brings into the record: the open ones, all of them, or
 * none. Unset is open, the cheap choice for a big repo. Records written when the setting was on or
 * off read on as all, which is what on did.
 */
export const ISSUE_SYNC_MODES = ["open", "all", "off"] as const;
export type IssueSync = (typeof ISSUE_SYNC_MODES)[number];
export const DEFAULT_ISSUE_SYNC: IssueSync = "open";
/** One line on what each choice copies and costs, as the questions show it. */
export const ISSUE_SYNC_COSTS: Record<IssueSync, string> = {
  open: "only the issues open on the remote, and those that close later; fast, and a small record",
  all: "open and closed issues; a big repo with thousands of closed issues takes longer and makes a bigger record",
  off: "no issues from the remote; the record holds only local ones",
};

export const REVIEW_MODES = ["agile", "truest"] as const;
export type ReviewMode = (typeof REVIEW_MODES)[number];
/** The review modes built so far; the others are refused until their level. */
export const AVAILABLE_REVIEW_MODES: readonly ReviewMode[] = ["agile", "truest"];

/** The roles a host's main agent can take: it plans, or it only reviews. A worker is always a subagent. */
export const HOST_ROLES = ["planner", "reviewer"] as const satisfies readonly Role[];
export type HostRole = (typeof HOST_ROLES)[number];
/** The role each host set up in the project takes, by host id. */
export type HostRoles = Record<string, HostRole>;
/** A host with no role in the record is the planner, as every host was before roles per host. */
export const DEFAULT_HOST_ROLE: HostRole = "planner";

/**
 * One folder's policy in a workspace: for a repo, the branch its pull requests merge into and the
 * checks its tasks run, or exempt, when tmb wires nothing in it; git false for a folder that is no
 * repo, recorded and left alone (trustmybot/tmb#163). A repo may name its own review mode, the
 * Human's choice; one that names none uses the workspace's (trustmybot/tmb#216). Its shared folders
 * are linked from its main folder into every task worktree (trustmybot/tmb#286).
 */
export type RepoPolicy = { base_branch?: string; checks?: string[]; shared_folders?: string[]; review_mode?: ReviewMode; graph_resolution?: ResolutionStrategy; exempt?: boolean; git?: false };
/** Each folder of a workspace by its path from the workspace folder, with forward slashes. */
export type RepoPolicies = Record<string, RepoPolicy>;

/**
 * The model, and the effort when one is named, a role's subagents run on. The names are the host's,
 * stored as given and never checked against a list: the host's adapter offers them, and a name the
 * Human types is kept as typed.
 */
export type RoleModel = { model: string; effort?: string };
/**
 * Each subagent role's own model by the role's name, the session word for the session's model and
 * effort; a role left out runs on its header's pair, or on the session's when its header names none.
 */
export type RoleModels = Record<string, RoleModel>;

export type SettingValues = {
  host: string;
  host_roles: HostRoles;
  base_branch: string;
  review_mode: ReviewMode;
  checks: string[];
  shared_folders: string[];
  graph_resolution: ResolutionStrategy;
  repos: RepoPolicies;
  issue_sync: IssueSync;
  role_models: RoleModels;
};
/** Each setting's current value, null while it has never been set. */
export type Settings = { [N in SettingName]: SettingValues[N] | null };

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
function withoutStalePairs(store: Store, models: RoleModels): RoleModels {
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
function roleModelsRefusal(store: Store, models: RoleModels): string | null {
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

/**
 * The names the resolution strategy's setting was stored under before the industry's terms
 * (CODE_GRAPH.md, "Name-based and type-based resolution"): a record written then still holds them,
 * so they are read as the new key and values, and the next write of the setting stores the new names.
 */
const RESOLUTION_KEY_BEFORE_RENAME = "graph_links";
const RESOLUTION_VALUES_BEFORE_RENAME: Readonly<Record<string, ResolutionStrategy>> = { "built-in": "name-based", "language-tool": "type-based" };
const resolutionRenamed = (value: unknown): unknown => (typeof value === "string" ? (RESOLUTION_VALUES_BEFORE_RENAME[value] ?? value) : value);

/** The hint a refusal adds when it names the resolution strategy's old key. */
export function renamedHint(keys: readonly string[]): string {
  return keys.includes(RESOLUTION_KEY_BEFORE_RENAME) ? `; ${RESOLUTION_KEY_BEFORE_RENAME} is now graph_resolution, with the values ${RESOLUTION_STRATEGIES.join(" and ")}` : "";
}

/** A repo's stored policy with the resolution strategy's old key and values read as the new ones. */
function repoPolicyRenamed(policy: Record<string, unknown>): RepoPolicy {
  if (!Object.hasOwn(policy, RESOLUTION_KEY_BEFORE_RENAME)) return policy as RepoPolicy;
  const { [RESOLUTION_KEY_BEFORE_RENAME]: old, ...rest } = policy;
  return { ...rest, graph_resolution: rest.graph_resolution ?? resolutionRenamed(old) } as RepoPolicy;
}

/** The current value of every setting. */
export function readSettings(store: Store): Settings {
  const settings: Record<string, unknown> = {};
  for (const name of SETTING_NAMES) {
    const change = store.newestSettingChange(name, null, true) ?? (name === "graph_resolution" ? store.newestSettingChange(RESOLUTION_KEY_BEFORE_RENAME, null, true) : null);
    settings[name] = change === null ? null : JSON.parse(change.newValue!);
  }
  if (settings.issue_sync === "on") settings.issue_sync = "all";
  settings.graph_resolution = resolutionRenamed(settings.graph_resolution);
  if (settings.repos !== null) {
    const repos = settings.repos as Record<string, Record<string, unknown>>;
    settings.repos = Object.fromEntries(Object.entries(repos).map(([name, policy]) => [name, repoPolicyRenamed(policy)]));
  }
  return settings as Settings;
}

/**
 * Sets one setting, recording the change, from what and to what, by `actor`; `how` is the way the
 * Human chose a review mode. A value equal to the current one records nothing. Returns whether a
 * change was recorded.
 */
export function writeSetting<N extends SettingName>(store: Store, actor: Actor, name: N, value: unknown, how: ReviewModeChooser | null = null): boolean {
  let valid = validateSetting(name, value);
  if (name === "role_models") {
    valid = withoutStalePairs(store, valid as RoleModels) as SettingValues[N];
    const refusal = roleModelsRefusal(store, valid as RoleModels);
    if (refusal !== null) throw new SettingError(refusal);
  }
  const next = JSON.stringify(valid);
  const current = store.newestSettingChange(name, null, true)?.newValue ?? null;
  if (current === next) return false;
  store.recordSettingChange(actor, { key: name, oldValue: current, newValue: next, how });
  return true;
}

/**
 * The review mode work in a repo follows: the repo's own, else the workspace's (trustmybot/tmb#216).
 * `repo` null is the project folder of a single-repo project, which has only the project's mode.
 * Null while neither is chosen.
 */
export function reviewModeOf(settings: Settings, repo: string | null): ReviewMode | null {
  if (repo === null) return settings.review_mode;
  return settings.repos?.[repo]?.review_mode ?? settings.review_mode;
}

/**
 * The resolution strategy a repo's code graph makes its edges by (trustmybot/tmb#311): the repo's
 * own, else the workspace's, else type-based (DEFAULT_RESOLUTION_STRATEGY; trustmybot/tmb#337). `repo` null is the project folder of a single-repo project.
 */
export function resolutionStrategyOf(settings: Settings, repo: string | null): ResolutionStrategy {
  const own = repo === null ? undefined : settings.repos?.[repo]?.graph_resolution;
  return own ?? settings.graph_resolution ?? DEFAULT_RESOLUTION_STRATEGY;
}

/**
 * The folders every task worktree of a repo links from its main folder (trustmybot/tmb#286): the
 * project's own in a single-repo project, else the repo's. None while none is set.
 */
export function sharedFoldersOf(settings: Settings, repo: string | null): string[] {
  return repo === null ? (settings.shared_folders ?? []) : (settings.repos?.[repo]?.shared_folders ?? []);
}

/** How much of the remote's issues the syncer brings in: the Human's choice, else open. */
export function issueSyncOf(settings: Settings): IssueSync {
  return settings.issue_sync ?? DEFAULT_ISSUE_SYNC;
}

/** Whether the syncer runs: unless the Human turned it off. */
export function issueSyncOn(settings: Settings): boolean {
  return issueSyncOf(settings) !== "off";
}

/** The role the host's main agent takes in the project: its role in the record, else the planner. */
export function hostRole(store: Store, host: string): HostRole {
  const change = store.newestSettingChange("host_roles", null, true);
  const roles = change === null ? {} : (JSON.parse(change.newValue!) as HostRoles);
  return Object.hasOwn(roles, host) ? roles[host]! : DEFAULT_HOST_ROLE;
}

const LABELS: Record<SettingName, string> = {
  host: "host",
  host_roles: "host roles",
  base_branch: "base branch",
  review_mode: "review mode",
  checks: "checks",
  shared_folders: "shared folders",
  graph_resolution: "graph resolution",
  repos: "repos",
  issue_sync: "issue sync",
  role_models: "role models",
};

/** A role's model as one text: the model, then a colon and the effort when one is named. */
export function roleModelText(pair: RoleModel): string {
  return pair.effort === undefined ? pair.model : `${pair.model}:${pair.effort}`;
}

/**
 * One repo's policy in a line: its base branch, checks and review mode, or exempt. `workspaceMode`
 * is the workspace's, which a repo with no mode of its own follows.
 */
export function repoPolicyLine(name: string, policy: RepoPolicy, workspaceMode: ReviewMode | null = null): string {
  if (policy.git === false) return `${name} (not a repo)`;
  if (policy.exempt === true) return `${name} (exempt)`;
  const checks = policy.checks ?? [];
  const mode =
    policy.review_mode !== undefined ? `, review mode ${policy.review_mode} (its own)` : workspaceMode !== null ? `, review mode ${workspaceMode} (the workspace's)` : "";
  const strategy = policy.graph_resolution === undefined ? "" : `, graph resolution ${policy.graph_resolution}`;
  const shared = (policy.shared_folders ?? []).length === 0 ? "" : `, shared folders ${policy.shared_folders!.join(", ")}`;
  return `${name} on ${policy.base_branch}${checks.length === 0 ? "" : `, checks ${checks.map((check) => JSON.stringify(check)).join(", ")}`}${shared}${mode}${strategy}`;
}

/** One line per setting, as the command line shows them. */
export function settingLines(settings: Settings): string[] {
  // repos shows only in a workspace, where it is set; a single-repo project never has it.
  return SETTING_NAMES.map((name): string | null => {
    const value = settings[name];
    if (name === "repos") {
      if (value === null) return null;
      const entries = Object.entries(value as RepoPolicies);
      return `${LABELS[name]}: ${entries.length === 0 ? "(none found)" : entries.map(([repo, policy]) => repoPolicyLine(repo, policy, settings.review_mode)).join("; ")}`;
    }
    if (name === "host_roles" && value !== null) {
      const entries = Object.entries(value as HostRoles);
      return `${LABELS[name]}: ${entries.length === 0 ? "(none)" : entries.map(([host, role]) => `${host} ${role}`).join(", ")}`;
    }
    if (name === "issue_sync" && value === null) return `${LABELS[name]}: ${DEFAULT_ISSUE_SYNC} (not set)`;
    if (name === "role_models") {
      const entries = Object.entries((value ?? {}) as RoleModels);
      return `${LABELS[name]}: ${entries.length === 0 ? "each role on its own default" : entries.map(([role, pair]) => `${role} ${roleModelText(pair)}`).join(", ")}${value === null ? " (not set)" : ""}`;
    }
    const shown =
      value === null ? "(not set)" : Array.isArray(value) ? (value.length === 0 ? "(none)" : value.map((check) => JSON.stringify(check)).join(", ")) : value;
    return `${LABELS[name]}: ${shown}`;
  }).filter((line): line is string => line !== null);
}

// --- the review mode: the Human's choice -------------------------------------------------

/** The ways the Human chooses the review mode: at the end of `tmb init`, with `tmb onboard`, or by answering the planner. */
// "init" is kept for records written before init stopped asking (trustmybot/tmb#162).
export const REVIEW_MODE_CHOOSERS = ["init", "onboard", "planner"] as const;
export type ReviewModeChooser = (typeof REVIEW_MODE_CHOOSERS)[number];

/** One line on what each mode costs, as the questions show it. */
export const REVIEW_MODE_COSTS: Record<ReviewMode, string> = {
  agile: "one review of each feature branch as a whole; the fewer tokens",
  truest: "a review of every task before its push; more tokens, as every task is reviewed",
};

/** The mode tmb recommends when it asks, the documented default. */
export const RECOMMENDED_REVIEW_MODE: ReviewMode = "agile";

/**
 * Sets the review mode as the Human chose it, and records which way they chose: init, onboard or
 * the planner. A value equal to the current one records nothing. Returns whether it changed.
 */
export function chooseReviewMode(store: Store, actor: Actor, value: unknown, via: ReviewModeChooser): boolean {
  return store.transaction(() => writeSetting(store, actor, "review_mode", value, via));
}

/** The word that takes a repo's own review mode away, so it follows the workspace's again. */
export const WORKSPACE_REVIEW_MODE = "workspace";

/** The repos whose own review mode differs between two policies, by name. */
export function reviewModeChanges(before: RepoPolicies | null, after: RepoPolicies): string[] {
  return Object.keys(after).filter((name) => before?.[name]?.review_mode !== after[name]!.review_mode);
}

/**
 * Sets the repos setting, and records for each repo whose own review mode changed which way the
 * Human chose it, as chooseReviewMode does for the workspace's (trustmybot/tmb#216). A value equal
 * to the current one records nothing. Returns whether it changed.
 */
export function writeRepos(store: Store, actor: Actor, value: unknown, via: ReviewModeChooser): boolean {
  return store.transaction(() => {
    const before = readSettings(store).repos;
    if (!writeSetting(store, actor, "repos", value)) return false;
    const after = readSettings(store).repos!;
    for (const repo of reviewModeChanges(before, after)) {
      const old = before?.[repo]?.review_mode;
      const now = after[repo]!.review_mode;
      store.recordSettingChange(actor, {
        key: "review_mode",
        repo,
        oldValue: old === undefined ? null : JSON.stringify(old),
        newValue: now === undefined ? null : JSON.stringify(now),
        how: via,
      });
    }
    return true;
  });
}

/** Which way the review mode in force was chosen; null when it is not set, or was set before tmb recorded the way. */
export function reviewModeChosenVia(store: Store): ReviewModeChooser | null {
  const newest = store.newestSettingChange("review_mode");
  return (newest?.how ?? null) as ReviewModeChooser | null;
}

/** The refusal of a task start while no review mode is chosen; it names `tmb onboard`. */
export function noReviewMode(): string {
  const name = runningName();
  return (
    "no review mode is chosen, and it is the Human's choice, as it decides how many tokens the project uses. " +
    "Ask the Human with the questions onboard_questions gives, and store their answers with onboard_answer; " +
    `with no one to ask, the Human runs \`${name} onboard\` first (\`${name} onboard --review-mode <mode>\` sets it once they type yes on their terminal)`
  );
}

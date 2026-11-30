// The project's configuration lives in the record: each change to a setting is one
// setting_changes row, and a setting's current value is its newest row (trustmybot/tmb#408).
import { DEFAULT_RESOLUTION_STRATEGY, type ResolutionStrategy } from "../graph/index.ts";
import type { Actor, Store } from "../record/index.ts";
import { RESOLUTION_KEY_BEFORE_RENAME, repoPolicyRenamed, resolutionRenamed } from "./setting-renames.ts";
import { DEFAULT_HOST_ROLE, DEFAULT_ISSUE_SYNC, type HostRole, type HostRoles, type IssueSync, type ReviewMode, type ReviewModeChooser, type RoleModels, SETTING_NAMES, type Settings, type SettingValues, type SettingName } from "./setting-types.ts";
import { roleModelsRefusal, SettingError, validateSetting, withoutStalePairs } from "./setting-validation.ts";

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

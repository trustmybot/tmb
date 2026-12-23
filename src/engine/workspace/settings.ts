// The project's configuration: the config file holds each setting's value in force, and each write
// through tmb also records one setting_changes row, as history no reader takes a value from
// (CONFIG.md, "Project settings live in a config file"; trustmybot/tmb#305).
import { existsSync } from "node:fs";
import { DEFAULT_RESOLUTION_STRATEGY, type ResolutionStrategy } from "../graph/index.ts";
import type { Actor, Store } from "../record/index.ts";
import { THEME_SETTING_NAMES, THEME_SETTINGS, type ThemeValues } from "../../theme-settings.ts";
import { configFilePath, configFileText, normalisedSettings, readConfigFile, restoreConfigFile, writeConfigFile } from "./config-file.ts";
import { ISSUE_SYNC_BEFORE_TABLE, LEGACY_HOST_KEY, RESOLUTION_KEY_BEFORE_RENAME } from "./setting-renames.ts";
import { DEFAULT_HOST_ROLE, DEFAULT_PR_MERGER, type PrMerger, type PrTests, type HostRole, type IssueSync, type HostRoleModels, type IssueFields, type FromRemote, type IssueTypes, REQUIRED_KEYS, type RequiredInForce, SETTING_NAMES, type Settings, type SettingValues, type SettingName, SYNC_DEFAULTS, type SyncInForce } from "./setting-types.ts";
import { roleModelsRefusal, SettingError, validateRepoPolicies, validateSetting, validateSyncAccount, withoutStalePairs } from "./setting-validation.ts";

/** Each setting's value in its newest row, as the record held them before the config file. */
function settingsFromRows(store: Store): Settings {
  const stored: Record<string, unknown> = {};
  for (const name of [...SETTING_NAMES, LEGACY_HOST_KEY, RESOLUTION_KEY_BEFORE_RENAME, ISSUE_SYNC_BEFORE_TABLE]) {
    const change = store.newestSettingChange(name, null, true);
    if (change !== null) stored[name] = JSON.parse(change.newValue!);
  }
  return normalisedSettings(stored);
}

/**
 * The value in force of every setting, from the config file beside the store's record. Once tmb
 * wrote the file, it is the only source: a file deleted since reads as defaults. A record that never
 * had the file reads its newest setting rows, until its first write migrates them into the file. A
 * read never writes the file, but one that finds the file before the record marks it as written
 * marks it, so the file deleted before the next write reads as defaults, not as the old rows. Throws
 * SettingError when the file does not parse.
 */
export function readSettings(store: Store): Settings {
  const folder = store.folder;
  const fileExists = existsSync(configFilePath(folder));
  const written = store.configFileWritten();
  if (fileExists && !written) markConfigFileWrittenIfAble(store);
  if (fileExists || written) return readConfigFile(folder);
  return settingsFromRows(store);
}

/**
 * Marks the config file as written; a record that cannot take the write now, as one busy or
 * read-only, keeps it unmarked, for a later read or write to mark, rather than fail the read.
 */
function markConfigFileWrittenIfAble(store: Store): void {
  try {
    store.markConfigFileWritten();
  } catch {
    // The marker is only a guard for a later deletion of the file; the read does not need it.
  }
}

/**
 * Sets one setting: writes it to the config file and records the change, from what and to what, by
 * `actor`, as history. A value equal to the one in
 * force writes and records nothing. Returns whether it changed. The read it writes from is made in
 * the same transaction, which takes the record's write lock first, so a write by another process
 * between the two cannot be lost.
 */
export function writeSetting<N extends SettingName>(store: Store, actor: Actor, name: N, value: unknown): boolean {
  // A repo's labels list is checked against the one in force, so it waits for the read below.
  const checked = name === "repos" ? null : validateSetting(name, value);
  // The row first, so a file that cannot be written undoes it; a transaction around this one that
  // rolls back puts the file back as it was.
  return store.transaction(() => {
    const settings = readSettings(store);
    // A repo's list already in the file that breaks the rules is carried as it is by a write that does not change it.
    let valid = (checked ?? validateRepoPolicies(value, (repo, labels) => Bun.deepEquals(settings.repos?.[repo]?.labels, labels, true))) as SettingValues[N];
    if (name === "role_models") {
      valid = withoutStalePairs(store, settings.role_models, valid as HostRoleModels) as SettingValues[N];
      const refusal = roleModelsRefusal(store, valid as HostRoleModels);
      if (refusal !== null) throw new SettingError(refusal);
    }
    if (name === "sync") validateSyncAccount(valid as SettingValues["sync"], settings.account);
    const current = settings[name];
    if (current !== null && Bun.deepEquals(current, valid, true)) return false;
    store.recordSettingChange(actor, { key: name, oldValue: current === null ? null : JSON.stringify(current), newValue: JSON.stringify(valid) });
    const before = configFileText(store.folder);
    writeConfigFile(store.folder, { ...settings, [name]: valid });
    store.onRollback(() => restoreConfigFile(store.folder, before));
    store.markConfigFileWritten();
    return true;
  });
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

/**
 * The full test suite compared for a repo's feature branch when a pass or a waiver is recorded: the repo's own pr_tests,
 * else the workspace's, else null, when no tests run. `repo` null is the project folder of a single-repo project.
 */
export function prTestsOf(settings: Settings, repo: string | null): PrTests | null {
  const own = repo === null ? undefined : settings.repos?.[repo]?.pr_tests;
  return own ?? settings.pr_tests ?? null;
}

/** The issue types of a repo: its own, else the default's, else null. `repo` null is the project folder of a single-repo project. */
export function typesOf(settings: Settings, repo: string | null): IssueTypes | FromRemote | null {
  const own = repo === null ? undefined : settings.repos?.[repo]?.types;
  return own ?? settings.types ?? null;
}

/** The issue fields of a repo: its own, else the default's, else null. */
export function fieldsOf(settings: Settings, repo: string | null): IssueFields | FromRemote | null {
  const own = repo === null ? undefined : settings.repos?.[repo]?.fields;
  return own ?? settings.fields ?? null;
}

/** What a new issue and pull request of a repo must carry, read key by key: the repo's own, else the default's, else false. */
export function requiredOf(settings: Settings, repo: string | null): RequiredInForce {
  const own = repo === null ? undefined : settings.repos?.[repo]?.required;
  return Object.fromEntries(REQUIRED_KEYS.map((key) => [key, own?.[key] ?? settings.required?.[key] ?? false])) as RequiredInForce;
}

/**
 * The issue_remote a repo's issues come from (trustmybot/tmb#411): the repo's own, else the
 * workspace's, else null, meaning origin. `repo` null is the project folder of a single-repo project.
 */
export function issueRemoteOf(settings: Settings, repo: string | null): string | null {
  const own = repo === null ? undefined : settings.repos?.[repo]?.issue_remote;
  return own ?? settings.issue_remote ?? null;
}

/** What comes in from the remote, every kind with its keys filled in: the Human's choices, else the defaults. */
export function syncOf(settings: Settings): SyncInForce {
  const { sync } = settings;
  return {
    issues: { ...SYNC_DEFAULTS.issues, ...sync?.issues },
    pull_requests: { ...SYNC_DEFAULTS.pull_requests, ...sync?.pull_requests },
    labels: { ...SYNC_DEFAULTS.labels, ...sync?.labels },
    milestones: { ...SYNC_DEFAULTS.milestones, ...sync?.milestones },
  };
}

/** Whether the syncer runs: unless both issues and pull requests are disabled. */
export function syncerRuns(settings: Settings): boolean {
  const sync = syncOf(settings);
  return sync.issues.enabled || sync.pull_requests.enabled;
}

/** The card's answer the `sync` setting matches: null when it is unset or matches none. */
export function issueSyncAnswerOf(settings: Settings): IssueSync | null {
  if (settings.sync === null) return null;
  if (!syncerRuns(settings)) return "off";
  const { enabled, state } = syncOf(settings).issues;
  return enabled && state !== "closed" ? state : null;
}

/** Whether `after` takes something `before` did not: a kind enabled, a state that takes more, a filter loosened or emptied. */
function takesMore(before: SyncInForce, after: SyncInForce): boolean {
  // Labels are not here: the label list is read on its own, and nothing is skipped while it is off.
  if ((["issues", "pull_requests", "milestones"] as const).some((kind) => after[kind].enabled && !before[kind].enabled)) return true;
  return (["issues", "pull_requests"] as const).some((kind) => {
    const was = before[kind];
    const is = after[kind];
    if (is.state !== was.state && was.state !== "all") return true;
    return was.filter.length > 0 && (is.filter.length === 0 || is.filter.some((value) => !was.filter.includes(value)));
  });
}

/**
 * When what comes in from the remote last widened: the `sync` setting took more (takesMore), or the
 * account changed while a filter is set. Null when the history holds no widening.
 */
export function syncWidenedAt(store: Store): string | null {
  const settings = readSettings(store);
  const widened: string[] = [];
  const changes = [ISSUE_SYNC_BEFORE_TABLE, "sync"].flatMap((key) => store.listSettingChanges(key).map((change) => ({ key, change })));
  let inForce = syncOf({ ...settings, sync: null });
  for (const { key, change } of changes.sort((a, b) => a.change.createdAt.localeCompare(b.change.createdAt))) {
    const parsed = (stored: string): SyncInForce => syncOf(normalisedSettings({ [key]: JSON.parse(stored) }));
    const before = change.oldValue === null ? inForce : parsed(change.oldValue);
    inForce = change.newValue === null ? syncOf({ ...settings, sync: null }) : parsed(change.newValue);
    if (takesMore(before, inForce)) widened.push(change.createdAt);
  }
  const sync = syncOf(settings);
  if (sync.issues.filter.length > 0 || sync.pull_requests.filter.length > 0) {
    for (const change of store.listSettingChanges("account")) {
      if (change.oldValue?.toLowerCase() !== change.newValue?.toLowerCase()) widened.push(change.createdAt);
    }
  }
  return widened.sort().at(-1) ?? null;
}

/** Who merges a feature branch's pull request: the setting, else the Human (trustmybot/tmb#570). */
export function prMergerOf(settings: Settings): PrMerger {
  return settings.pr_merger ?? DEFAULT_PR_MERGER;
}

/** The dashboard's Theme settings in force: each the project's value, else its default. */
export function themeOf(settings: Settings): ThemeValues {
  const defaults = Object.fromEntries(THEME_SETTING_NAMES.map((name) => [name, THEME_SETTINGS[name].fallback])) as ThemeValues;
  return { ...defaults, ...settings.dashboard };
}

/** The role the host's main agent takes in the project: its role in the settings, else the planner. */
export function hostRole(store: Store, host: string): HostRole {
  const roles = readSettings(store).host_roles ?? {};
  return Object.hasOwn(roles, host) ? roles[host]! : DEFAULT_HOST_ROLE;
}

/**
 * The ids of the hosts set up in the project: the keys of host_roles, which reads a retired `host`
 * value in as a set-up host (see LEGACY_HOST_KEY), with that legacy host first. Empty while none is.
 */
export function hostsSetUp(settings: Settings): string[] {
  return Object.keys(settings.host_roles ?? {});
}

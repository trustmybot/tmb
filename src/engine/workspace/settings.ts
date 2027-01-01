// The project's configuration: the config file holds each setting's value in force, and each write
// through tmb also records one setting_changes row, as history only. The dashboard's pins are the one
// exception: they are in no config file, and their newest setting change holds them in force
// (CONFIG.md, "Project settings live in a config file"; TRAJECTORY.md; trustmybot/tmb#305).
import { DEFAULT_RESOLUTION_STRATEGY, type ResolutionStrategy } from "../graph/index.ts";
import type { Actor, Billing, Store } from "../record/index.ts";
import { THEME_SETTING_NAMES, THEME_SETTINGS, type ThemeValues } from "../../theme-settings.ts";
import { configFileLacksLines, configFileText, defaultSettings, normalisedSettings, restoreConfigFile, settingsOfConfigText, writeConfigFile, readConfigRoleModels } from "./config-file.ts";
import { ISSUE_SYNC_BEFORE_TABLE, LEGACY_HOST_KEY, RESOLUTION_KEY_BEFORE_RENAME } from "./setting-renames.ts";
import { type Account, DEFAULT_ATTRIBUTION, DEFAULT_BOTOB, DEFAULT_HOST_ROLE, type PrTests, type HostRole, type IssueFields, type FromRemote, type IssueTypes, REQUIRED_KEYS, type RequiredInForce, SETTING_NAMES, type Settings, type SettingName, SYNC_DEFAULTS, SYNC_KINDS, type SyncInForce, type HostRoleModels } from "./setting-types.ts";
import { presetValues, settledSync, syncOverridden } from "./sync-preset.ts";
import { isBranchName } from "./base-branch.ts";
import { hostBillingsRefusal, keyShapeRefusal, NOT_REPEATED, roleHostsRefusal, roleModelsRefusal, SettingError, validateRepoPolicies, validateRepoSyncs, validateSetting, validateSyncAccount, withoutStaleHosts, withoutStalePairs } from "./setting-validation.ts";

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
  return readSettingsWithSource(store).settings;
}

/** The settings as readSettings gives them, and whether the config file was there, from one read of it. */
export function readSettingsWithSource(store: Store): { settings: Settings; configFileFound: boolean } {
  const text = configFileText(store.folder);
  const written = store.configFileWritten();
  if (text === null) return { settings: written ? defaultSettings() : settingsFromRows(store), configFileFound: false };
  if (!written) markConfigFileWrittenIfAble(store);
  return { settings: settingsOfConfigText(store.folder, text), configFileFound: true };
}

/** The role models for an ordinary native start, even when other settings cannot be read. */
export function readNativeRoleModels(store: Store): HostRoleModels | null {
  const fileExists = configFileText(store.folder) !== null;
  const written = store.configFileWritten();
  if (fileExists && !written) markConfigFileWrittenIfAble(store);
  if (fileExists || written) return readConfigRoleModels(store.folder);
  const models = store.newestSettingChange("role_models", null, true);
  if (models === null) return null;
  const { role_models } = normalisedSettings({ role_models: JSON.parse(models.newValue!) });
  return role_models === null ? null : validateSetting("role_models", role_models);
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
export function writeSetting(store: Store, actor: Actor, name: SettingName, value: unknown): boolean {
  return writeSettings(store, actor, { [name]: value }).length > 0;
}

/** Refuses a base branch that `next` sets to a name git does not allow. One stored before is left as it is, so another write still goes through. */
function requireBranchNames(settings: Settings, next: Settings): void {
  const refuseUnlessName = (name: string | null | undefined, stored: string | null | undefined, whose: string, at: string[]) => {
    if (name == null || name === stored || isBranchName(name)) return;
    throw new SettingError(`${whose} must be one name that git allows for a branch, such as main or release/1.0; ${NOT_REPEATED}`, at);
  };
  refuseUnlessName(next.base_branch, settings.base_branch, "the base branch", ["base_branch"]);
  for (const [repo, policy] of Object.entries(next.repos ?? {})) refuseUnlessName(policy.base_branch, settings.repos?.[repo]?.base_branch, `the repo ${repo}'s base branch`, ["repos", repo, "base_branch"]);
}

/**
 * Sets several settings at once, each as writeSetting does, by one write of the file. Those checked with one another,
 * `account`, `sync` and a repo's own, are judged by what the call leaves behind, whatever the order. Returns the names of
 * those that changed; throws SettingError, with nothing stored, when one is refused.
 */
export function writeSettings(store: Store, actor: Actor, values: Partial<Record<SettingName, unknown>>): SettingName[] {
  const names = Object.keys(values) as SettingName[];
  const keyed = keyShapeRefusal(values);
  if (keyed !== null) throw keyed;
  // A repo's labels list is checked against the one in force, so it waits for the read below.
  const checked = new Map(names.filter((name) => name !== "repos").map((name) => [name, validateSetting(name, values[name])]));
  // The rows first, so a file that cannot be written undoes them; a transaction around this one that
  // rolls back puts the file back as it was.
  return store.transaction(() => {
    const settings = readSettings(store);
    // A repo's list already in the file that breaks the rules is carried as it is by a write that does not change it.
    const inFile = (repo: string, labels: unknown) => Bun.deepEquals(settings.repos?.[repo]?.labels, labels, true);
    const next = { ...settings, ...Object.fromEntries(names.map((name) => [name, name === "repos" ? validateRepoPolicies(values.repos, inFile) : checked.get(name)])) } as Settings;
    requireBranchNames(settings, next);
    if (names.includes("role_models")) {
      next.role_models = withoutStalePairs(store, settings.role_models, next.role_models!);
      const refusal = roleModelsRefusal(store, next.role_models);
      if (refusal !== null) throw new SettingError(refusal);
    }
    if (names.includes("role_hosts")) {
      next.role_hosts = withoutStaleHosts(store, settings.role_hosts, next.role_hosts!);
      const refusal = roleHostsRefusal(store, next.role_hosts, hostsSetUp(next));
      if (refusal !== null) throw new SettingError(refusal);
    }
    if (names.includes("host_billing")) {
      const refusal = hostBillingsRefusal(next.host_billing!, settings.host_billing, hostsSetUp(next));
      if (refusal !== null) throw new SettingError(refusal);
    }
    if (names.includes("sync")) {
      validateSyncAccount(next.sync!, next.account);
      next.sync = settledSync(next.sync!);
    }
    const changed = names.filter((name) => settings[name] === null || !Bun.deepEquals(settings[name], next[name], true));
    if (changed.length > 0) replaceSettings(store, actor, settings, next, changed);
    return changed;
  });
}

/**
 * Removes one setting from the config file, so its default is in force again, and records the change
 * by `actor`, as history, with no new value. Returns whether it was set.
 */
export function unsetSetting(store: Store, actor: Actor, name: SettingName): boolean {
  return store.transaction(() => {
    const settings = readSettings(store);
    if (settings[name] === null) return false;
    replaceSettings(store, actor, settings, { ...settings, [name]: null }, [name]);
    return true;
  });
}

/** Records the change of each setting `changed` names from `settings` to `next` and writes the file with them; null leaves a setting out. Throws SettingError, with nothing stored, when one holds a key or they break what is in force for a repo with a sync of its own. */
function replaceSettings(store: Store, actor: Actor, settings: Settings, next: Settings, changed: readonly SettingName[]): void {
  // A record from before the config file may hold a key in an old row, which this write would copy into the file.
  const keyed = keyShapeRefusal(next);
  if (keyed !== null) throw keyed;
  validateRepoSyncs(next);
  const stored = (of: unknown) => (of === null ? null : JSON.stringify(of));
  for (const name of changed) store.recordSettingChange(actor, { key: name, oldValue: stored(settings[name]), newValue: stored(next[name]) });
  replaceConfigFile(store, next);
}

/** Writes the file with `settings`, put back as it was when the transaction around it rolls back. */
function replaceConfigFile(store: Store, settings: Settings): void {
  const before = configFileText(store.folder);
  writeConfigFile(store.folder, settings);
  store.onRollback(() => restoreConfigFile(store.folder, before));
  store.markConfigFileWritten();
}

/**
 * Writes the config file again when it lacks the line of a setting left unset, as one an earlier tmb
 * wrote does. No value anyone set changes, so it records nothing. Returns whether it wrote.
 */
export function completeConfigFile(store: Store): boolean {
  return store.transaction(() => {
    const settings = readSettings(store);
    if (!configFileLacksLines(store.folder, settings)) return false;
    const keyed = keyShapeRefusal(settings);
    if (keyed !== null) throw keyed;
    replaceConfigFile(store, settings);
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
 * The tests compared for a repo's feature branch when a review opens, and when a pass or a waiver is recorded: the repo's own pr_tests, whole,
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

/**
 * The settings in force for a repo: the workspace's, with the repo's own `account`, `attribution` and
 * `pr_merger` in place of them and its `sync` over the workspace's key by key. A reader passes the
 * answer to syncOf, loginsOf, attributionOn and the rest. A repo tmb does no work in, exempt or not in
 * `repos`, follows the workspace's. `repo` null is the project folder of a single-repo project.
 */
export function settingsOf(settings: Settings, repo: string | null): Settings {
  const own = repo === null ? undefined : settings.repos?.[repo];
  if (own === undefined || own.exempt === true) return settings;
  return {
    ...settings,
    account: own.account ?? settings.account,
    attribution: own.attribution ?? settings.attribution,
    pr_merger: own.pr_merger ?? settings.pr_merger,
    sync: own.sync === undefined ? settings.sync : syncOverridden(settings.sync, own.sync),
  };
}

/**
 * What comes in from the remote, every kind with its keys filled in: the Human's choices, else the
 * defaults. The one place a preset becomes the kinds and filters in force. The answer names no
 * preset, so what a poll keeps of it reads back as the same values, `named_only` included, whatever a later tmb makes of the preset.
 */
export function syncOf(settings: Pick<Settings, "sync">): SyncInForce {
  const sync = settings.sync === null ? null : settledSync(settings.sync);
  const mentions_from = sync?.mentions_from ?? SYNC_DEFAULTS.mentions_from;
  if (sync?.enabled === false) {
    return { mentions_from, ...Object.fromEntries(SYNC_KINDS.map((kind) => [kind, { ...SYNC_DEFAULTS[kind], enabled: false }])) } as SyncInForce;
  }
  // A named preset has no covered key beside it once settled, so a table below adds only separate ones.
  const preset = sync?.preset;
  // Issues are on under `ignore`, so what is held keeps following the remote, and none comes in by itself.
  const namedOnly = preset === "ignore" ? { enabled: true, named_only: true as const } : {};
  return {
    mentions_from,
    issues: { ...SYNC_DEFAULTS.issues, ...presetValues(preset, "issues"), ...namedOnly, ...sync?.issues },
    pull_requests: { ...SYNC_DEFAULTS.pull_requests, ...presetValues(preset, "pull_requests"), ...sync?.pull_requests },
    labels: { ...SYNC_DEFAULTS.labels, ...presetValues(preset, "labels"), ...sync?.labels },
    milestones: { ...SYNC_DEFAULTS.milestones, ...presetValues(preset, "milestones"), ...sync?.milestones },
    releases: { ...SYNC_DEFAULTS.releases, ...sync?.releases },
  };
}

/** Whether the syncer runs: unless sync is off or every kind is disabled. */
export function syncerRuns(settings: Settings): boolean {
  const sync = syncOf(settings);
  return SYNC_KINDS.some((kind) => sync[kind].enabled);
}

/** Whether `after` takes an issue or a pull request `before` did not: a kind enabled, a state that takes more, a filter loosened or emptied, issues taken by themselves after those named alone, mentions from anyone after members alone. */
export function syncTakesMore(before: SyncInForce, after: SyncInForce): boolean {
  return (["issues", "pull_requests"] as const).some((kind) => {
    const was = before[kind];
    const is = after[kind];
    if (!is.enabled) return false;
    if (!was.enabled) return true;
    if (kind === "issues" && after.issues.named_only === true) return false;
    if (kind === "issues" && before.issues.named_only === true) return true;
    if (is.state !== was.state && was.state !== "all") return true;
    if (before.mentions_from === "members" && after.mentions_from === "anyone" && (["mentioned", "team-mentioned"] as const).some((value) => is.filter.includes(value) && was.filter.includes(value))) return true;
    return was.filter.length > 0 && (is.filter.length === 0 || is.filter.some((value) => !was.filter.includes(value)));
  });
}

/** The logins the `account` setting names, in lower case, as GitHub's logins compare ignoring case; null when it is not set. One login alone may come as a text, as a poll of an older tmb kept it. */
export function loginsOf(account: Account | string | null): ReadonlySet<string> | null {
  return account === null ? null : new Set([account].flat().map((login) => login.toLowerCase()));
}

/** Whether posts on the remote end with an attribution line: the setting, else true. */
export function attributionOn(settings: Settings): boolean {
  return settings.attribution ?? DEFAULT_ATTRIBUTION;
}

/** Whether BoToB is enabled for the project: the setting, else true. */
export function botobOn(settings: Settings): boolean {
  return settings.botob?.enabled ?? DEFAULT_BOTOB.enabled;
}

/** Whether BoToB is enabled for the store's project. Off while the config file is missing, as it cannot show whether the user had turned BoToB off. */
export function botobOnIn(store: Store): boolean {
  const { settings, configFileFound } = readSettingsWithSource(store);
  return configFileFound && botobOn(settings);
}

/** Whether the syncer may wake this project's planners through BoToB for GitHub comments that `wake_from` allows. Off unless `deliver_requests = true`, and always off with BoToB disabled. */
export function botobWakesPlanners(settings: Settings): boolean {
  return botobOn(settings) && (settings.botob?.deliver_requests ?? DEFAULT_BOTOB.deliver_requests);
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

/** The hosts set up in the project that the Human was not asked about yet: how each is billed has no answer, and Not sure is one (trustmybot/tmb#838). */
export function hostsWithNoBilling(settings: Settings): string[] {
  return hostsSetUp(settings).filter((host) => settings.host_billing?.[host] === undefined);
}

/**
 * How a run or a session that starts on `host` now is billed, as the Human answered; null for unknown. What the
 * host's own session file says later replaces it. It asks nothing else, such as a login or the environment (trustmybot/tmb#838). Settings tmb cannot read give null, as they must not stop a start.
 */
export function billingOf(store: Store, host: string): Billing | null {
  try {
    const billings = readSettings(store).host_billing ?? {};
    const billing = Object.hasOwn(billings, host) ? billings[host]! : "unknown";
    return billing === "unknown" ? null : billing;
  } catch {
    return null;
  }
}

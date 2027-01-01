// Shows the settings as text, one line per setting, as the command line prints them.
import { listRepos } from "./kept-lists.ts";
import { labelListInForce, type LabelListInForce } from "./label-list.ts";
import type { ListsInForce } from "./lists-in-force.ts";
import { CONFIG_FILE_NAME } from "./project.ts";
import { rangeText } from "./role-model-preferences.ts";
import { roleModelText } from "./role-model-text.ts";
import { type Account, type DashboardSettings, DEFAULT_ATTRIBUTION, DEFAULT_PR_MERGER, FROM_REMOTE, type FromRemote, DEFAULT_TMB_FILES, type HostBillings, type HostRoles, type RoleHosts, type IssueFields, type IssueTypes, type LabelList, PR_TESTS_PARTS, type PrTests, REQUIRED_KEYS, type RequiredMetadata, type RepoPolicies, type RepoPolicy, type HostRoleModels, type RoleModel, SETTING_NAMES, type SettingName, type Settings, SYNC_KINDS, type SyncSettings } from "./setting-types.ts";
import { botobWakesPlanners, botobOn, syncOf } from "./settings.ts";

const LABELS: Record<SettingName, string> = {
  host_roles: "host roles",
  role_hosts: "role hosts",
  base_branch: "base branch",
  checks: "checks",
  shared_folders: "shared folders",
  graph_resolution: "graph resolution",
  repos: "repos",
  sync: "sync",
  role_models: "role models",
  labels: "labels",
  account: "account",
  wake_from: "wake from",
  attribution: "attribution",
  issue_remote: "issue remote",
  pr_merger: "pull request merger",
  pr_tests: "pull request tests",
  tmb_files: "tmb files",
  types: "issue types",
  fields: "issue fields",
  required: "required on issues and pull requests",
  dashboard: "dashboard",
  host_billing: "host billing",
  botob: "botob",
};

const FOLLOWS = "follows the remote";

function typesText(types: IssueTypes | FromRemote): string {
  if (types === FROM_REMOTE) return FOLLOWS;
  return Object.entries(types).map(([name, meaning]) => `${name} (${meaning})`).join(", ") || "(none)";
}

function fieldsText(fields: IssueFields | FromRemote): string {
  if (fields === FROM_REMOTE) return FOLLOWS;
  return Object.entries(fields).map(([name, values]) => `${name}: ${values.length === 0 ? "any value" : values.join(", ")}`).join("; ") || "(none)";
}

function requiredText(required: RequiredMetadata): string {
  const set = REQUIRED_KEYS.flatMap((key) => {
    const value = required[key];
    if (value === undefined) return [];
    return [`${key} ${value === true ? "yes" : value === false ? "no" : value.join(", ")}`];
  });
  return set.join("; ") || "(none)";
}

/** A label list in force in a line, saying so when it stands in for a set list that fails the rules. */
function listInForceText({ list, default: isDefault, problem, remote }: LabelListInForce): string {
  if (remote === "read") return `${FOLLOWS}: ${labelListText(list)}`;
  if (remote === "unread") return `${FOLLOWS}, not read yet, so tmb's default: ${labelListText(list)}`;
  const why = problem !== null ? " (tmb's default: the list set fails the rules)" : isDefault ? " (tmb's default, not set)" : "";
  return `${labelListText(list)}${why}`;
}

/** What a `push` that names posts means, said after it; nothing for one of `fields` alone. */
const postsText = (push: readonly string[] | undefined): string =>
  push?.some((kind) => kind !== "fields") ? "; what it names is posted under the account gh is signed in as, agents' words included, and a public repo shows it to anyone at once" : "";

/** The keys a repo's own sync sets, by their names in the file: the rest follows the workspace's. */
function syncSetText(sync: SyncSettings): string {
  const keys = Object.entries(sync).flatMap(([name, value]): [string, unknown][] => (typeof value === "object" ? Object.entries(value).map(([key, inner]) => [`${name}.${key}`, inner]) : [[name, value]]));
  return keys.map(([key, value]) => `${key} ${Array.isArray(value) ? `[${value.join(", ")}]` : value}${key === "issues.push" ? postsText(value as string[]) : ""}`).join(", ") || "(nothing set)";
}

/** The tests of a review in a line: each command, report and retry, a part's after its name. */
function prTestsText(tests: PrTests): string {
  const suites = [{ name: "", suite: tests }, ...PR_TESTS_PARTS.map((part) => ({ name: `${part} `, suite: tests[part] }))];
  return suites.flatMap(({ name, suite }) => (suite?.command === undefined ? [] : [`${name}${JSON.stringify(suite.command)}, report ${suite.report}${suite.retry === undefined ? "" : `, retry ${JSON.stringify(suite.retry)}`}`])).join(", ");
}

/** One repo's policy in a line: its base branch and checks, or exempt. */
export function repoPolicyLine(name: string, policy: RepoPolicy): string {
  if (policy.git === false) return `${name} (not a repo)`;
  if (policy.exempt === true) return `${name} (exempt)`;
  const checks = policy.checks ?? [];
  const strategy = policy.graph_resolution === undefined ? "" : `, graph resolution ${policy.graph_resolution}`;
  const issues = policy.issue_remote === undefined ? "" : `, issues from ${policy.issue_remote}`;
  const shared = (policy.shared_folders ?? []).length === 0 ? "" : `, shared folders ${policy.shared_folders!.join(", ")}`;
  const prTests = policy.pr_tests === undefined ? "" : `, pull request tests ${prTestsText(policy.pr_tests)}`;
  const labels = policy.labels === undefined ? "" : `, labels ${policy.labels === FROM_REMOTE ? FOLLOWS : listInForceText(labelListInForce({ labels: policy.labels } as Settings))}`;
  const types = policy.types === undefined ? "" : `, issue types ${typesText(policy.types)}`;
  const fields = policy.fields === undefined ? "" : `, issue fields ${fieldsText(policy.fields)}`;
  const required = policy.required === undefined ? "" : `, required ${requiredText(policy.required)}`;
  const account = policy.account === undefined ? "" : `, account ${policy.account.join(", ")}`;
  const attribution = policy.attribution === undefined ? "" : `, attribution ${policy.attribution}`;
  const merger = policy.pr_merger === undefined ? "" : `, pull request merger ${policy.pr_merger}`;
  const sync = policy.sync === undefined ? "" : `, sync ${syncSetText(policy.sync)}`;
  return `${name} on ${policy.base_branch}${checks.length === 0 ? "" : `, checks ${checks.map((check) => JSON.stringify(check)).join(", ")}`}${shared}${strategy}${issues}${prTests}${labels}${types}${fields}${required}${account}${attribution}${merger}${sync}`;
}

/** A label list in a line: each group with its limit and labels, then the labels with no group and the mapping when there are any. */
export function labelListText(list: LabelList): string {
  const groups = Object.entries(list.groups).map(([name, group]) => {
    const labels = Object.keys(group.labels);
    return `${name}${group.at_most === undefined ? "" : ` (at most ${group.at_most})`}: ${labels.length === 0 ? "(none)" : labels.join(", ")}`;
  });
  const mapping = Object.entries(list.mapping ?? {}).map(([own, target]) => `${own} as ${target}`);
  const other = Object.keys(list.other ?? {});
  return [...groups, ...(other.length === 0 ? [] : [`no group: ${other.join(", ")}`]), ...(mapping.length === 0 ? [] : [`mapping ${mapping.join(", ")}`])].join("; ");
}

/** A list that follows the remote, with what was read of it: in a workspace, the repos with nothing read. */
function followedText(name: "labels" | "types" | "fields", settings: Settings, listsOf?: (repo: string | null) => ListsInForce): string {
  if (listsOf === undefined) return FOLLOWS;
  if (settings.repos !== null) {
    const unread = listRepos(settings).filter((repo) => listsOf(repo).unread.includes(name));
    return `${FOLLOWS}, each repo its own${unread.length === 0 ? "" : `, not read yet for ${unread.join(", ")}`}`;
  }
  const lists = listsOf(null);
  if (name === "labels") return listInForceText(lists.labels);
  const read = lists[name];
  if (read === null) return `${FOLLOWS}, not read yet`;
  return `${FOLLOWS}: ${name === "types" ? typesText(read as IssueTypes) : fieldsText(read as IssueFields)}`;
}

/** Whether sync is on, the preset and whose mentions count, when set, then each kind in force in a line: off, else the state it takes and its filter, or that only named issues come in; then what is pushed, which holds while the kind is off too. */
function syncText(sync: SyncSettings | null): string {
  const inForce = syncOf({ sync });
  const own = [...(sync?.enabled === undefined ? [] : [`enabled ${sync.enabled}`]), ...(sync?.preset === undefined ? [] : [`preset ${sync.preset}`]), ...(sync?.mentions_from === undefined ? [] : [`mentions from ${sync.mentions_from}`])];
  const kinds = SYNC_KINDS.map((kind) => {
    const table: { enabled: boolean; state?: string; filter?: string[]; push?: string[]; named_only?: true } = inForce[kind];
    const filter = table.named_only === true ? " (only those tmb is asked to work on)" : table.filter === undefined || table.filter.length === 0 ? "" : ` (${table.filter.join(", ")})`;
    const push = table.push === undefined || table.push.length === 0 ? "" : ` (push: ${table.push.join(", ")}${postsText(table.push)})`;
    return `${kind.replace("_", " ")} ${table.enabled ? `${table.state ?? "on"}${filter}` : "off"}${push}`;
  });
  return [...own, ...kinds].join(", ");
}

/** A role's preferred pair, then the two ends of its range, when it has one. */
function roleModelLine(pair: RoleModel): string {
  return `${roleModelText(pair)}${pair.range === undefined ? "" : ` (range ${rangeText(pair.range)})`}`;
}

/** One line per setting, as the command line shows them. `configFileFound` false shows BoToB as off, as botobOnIn reads it. */
export function settingLines(settings: Settings, listsOf?: (repo: string | null) => ListsInForce, configFileFound = true): string[] {
  // repos shows only in a workspace, where it is set; a single-repo project never has it.
  return SETTING_NAMES.map((name): string | null => {
    const value = settings[name];
    if ((name === "labels" || name === "types" || name === "fields") && value === FROM_REMOTE) return `${LABELS[name]}: ${followedText(name, settings, listsOf)}`;
    if (name === "repos") {
      if (value === null) return null;
      const entries = Object.entries(value as RepoPolicies);
      return `${LABELS[name]}: ${entries.length === 0 ? "(none found)" : entries.map(([repo, policy]) => {
        const unread = policy.git === false || policy.exempt === true ? [] : (listsOf?.(repo).unread ?? []);
        const note = unread.length === 0 ? "" : `, ${unread.join(", ")} not read from the remote yet, so tmb's default labels and no types or fields`;
        return `${repoPolicyLine(repo, policy)}${note}`;
      }).join("; ")}`;
    }
    if (name === "host_roles" && value !== null) {
      const entries = Object.entries(value as HostRoles);
      return `${LABELS[name]}: ${entries.length === 0 ? "(none)" : entries.map(([host, role]) => `${host} ${role}`).join(", ")}`;
    }
    if (name === "host_billing") {
      const entries = Object.entries((value ?? {}) as HostBillings);
      return `${LABELS[name]}: ${entries.length === 0 ? "unknown for each host" : entries.map(([host, billing]) => `${host} ${billing}`).join(", ")}${value === null ? " (not set)" : ""}`;
    }
    if (name === "role_hosts") {
      const entries = Object.entries((value ?? {}) as RoleHosts);
      return `${LABELS[name]}: ${entries.length === 0 ? "each role a subagent of the planner's own host" : entries.map(([role, host]) => `${role} ${host}`).join(", ")}${value === null ? " (not set)" : ""}`;
    }
    if (name === "botob" && !configFileFound) return `${LABELS[name]}: off (${CONFIG_FILE_NAME} is missing)`;
    if (name === "botob") return `${LABELS[name]}: ${botobOn(settings) ? "on" : "off"}${botobWakesPlanners(settings) ? ", the syncer wakes planners through BoToB for GitHub comments that wake_from allows" : ""}${value === null ? " (not set)" : ""}`;
    if (name === "sync") return `${LABELS[name]}: ${syncText(value as SyncSettings | null)}${value === null ? " (not set)" : ""}`;
    if (name === "account" && value === null) return `${LABELS[name]}: (not set; every issue is the user's)`;
    if (name === "account") return `${LABELS[name]}: ${(value as Account).join(", ")}`;
    if (name === "wake_from") return `${LABELS[name]}: ${((value ?? []) as string[]).join(", ") || "nobody"}${value === null ? " (not set)" : ""}`;
    if (name === "attribution" && value === null) return `${LABELS[name]}: ${DEFAULT_ATTRIBUTION} (not set)`;
    if (name === "issue_remote" && value === null) return `${LABELS[name]}: origin (not set)`;
    if (name === "pr_merger" && value === null) return `${LABELS[name]}: ${DEFAULT_PR_MERGER} (not set)`;
    if (name === "tmb_files" && value === null) return `${LABELS[name]}: ${DEFAULT_TMB_FILES} (not set)`;
    if (name === "pr_tests") {
      const tests = value as PrTests | null;
      return `${LABELS[name]}: ${tests === null ? "(not set; a review's opening, a pass or a waiver runs no tests)" : prTestsText(tests)}`;
    }
    if (name === "labels") return `${LABELS[name]}: ${listInForceText(labelListInForce(settings))}`;
    // These three have a line only when set: unset, tmb checks nothing.
    if (name === "types") return value === null ? null : `${LABELS[name]}: ${typesText(value as IssueTypes)}`;
    if (name === "fields") return value === null ? null : `${LABELS[name]}: ${fieldsText(value as IssueFields)}`;
    if (name === "required") return value === null ? null : `${LABELS[name]}: ${requiredText(value as RequiredMetadata)}`;
    if (name === "role_models") {
      const hosts = Object.entries((value ?? {}) as HostRoleModels).filter(([, roles]) => Object.keys(roles).length > 0);
      const shown = hosts.map(([host, roles]) => `${host}: ${Object.entries(roles).map(([role, pair]) => `${role} ${roleModelLine(pair)}`).join(", ")}`).join("; ");
      return `${LABELS[name]}: ${hosts.length === 0 ? "each role on its own default" : shown}${value === null ? " (not set)" : ""}`;
    }
    if (name === "dashboard") {
      const set = Object.entries((value ?? {}) as DashboardSettings).map(([theme, chosen]) => `${theme} ${chosen}`);
      return `${LABELS[name]}: ${set.length === 0 ? "each Theme setting on its default" : set.join(", ")}${value === null ? " (not set)" : ""}`;
    }
    const shown =
      value === null ? "(not set)" : Array.isArray(value) ? (value.length === 0 ? "(none)" : value.map((check) => JSON.stringify(check)).join(", ")) : value;
    return `${LABELS[name]}: ${shown}`;
  }).filter((line): line is string => line !== null);
}

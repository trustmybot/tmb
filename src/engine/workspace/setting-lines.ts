// Shows the settings as text, one line per setting, as the command line prints them.
import { labelListInForce } from "./label-list.ts";
import { WORKFLOW_PRESETS } from "./workflow-presets.ts";
import { type BranchingStrategy, type DashboardSettings, DEFAULT_ISSUE_SYNC, DEFAULT_PR_MERGER, type HostRoles, type LabelList, type PrTests, type RepoPolicies, type RepoPolicy, type HostRoleModels, type RoleModel, SETTING_NAMES, type SettingName, type Settings } from "./setting-types.ts";

const LABELS: Record<SettingName, string> = {
  host_roles: "host roles",
  base_branch: "base branch",
  branching_strategy: "branching strategy",
  checks: "checks",
  shared_folders: "shared folders",
  graph_resolution: "graph resolution",
  repos: "repos",
  issue_sync: "issue sync",
  role_models: "role models",
  labels: "labels",
  account: "account",
  issue_remote: "issue remote",
  pr_merger: "pull request merger",
  pr_tests: "pull request tests",
  dashboard: "dashboard",
};

/** A role's model as one text: the model, then a colon and the effort when one is named. */
export function roleModelText(pair: RoleModel): string {
  return pair.effort === undefined ? pair.model : `${pair.model}:${pair.effort}`;
}

/** A branching strategy as a line shows it: the preset's name, then its id. */
function strategyText(strategy: BranchingStrategy): string {
  return `${WORKFLOW_PRESETS[strategy].name} (${strategy})`;
}

/**
 * One repo's policy in a line: its base branch, checks and branching strategy, or exempt.
 * `workspaceStrategy` is the workspace's, which a repo with none of its own follows.
 */
export function repoPolicyLine(name: string, policy: RepoPolicy, workspaceStrategy: BranchingStrategy | null = null): string {
  if (policy.git === false) return `${name} (not a repo)`;
  if (policy.exempt === true) return `${name} (exempt)`;
  const checks = policy.checks ?? [];
  const mode =
    policy.branching_strategy !== undefined
      ? `, branching strategy ${strategyText(policy.branching_strategy)}, its own`
      : workspaceStrategy !== null
        ? `, branching strategy ${strategyText(workspaceStrategy)}, the workspace's`
        : "";
  const strategy = policy.graph_resolution === undefined ? "" : `, graph resolution ${policy.graph_resolution}`;
  const issues = policy.issue_remote === undefined ? "" : `, issues from ${policy.issue_remote}`;
  const shared = (policy.shared_folders ?? []).length === 0 ? "" : `, shared folders ${policy.shared_folders!.join(", ")}`;
  const prTests = policy.pr_tests === undefined ? "" : `, pull request tests ${JSON.stringify(policy.pr_tests.command)}, report ${policy.pr_tests.report}`;
  return `${name} on ${policy.base_branch}${checks.length === 0 ? "" : `, checks ${checks.map((check) => JSON.stringify(check)).join(", ")}`}${shared}${mode}${strategy}${issues}${prTests}`;
}

/** A label list in a line: each group with its limit and labels, then the mapping when there is one. */
export function labelListText(list: LabelList): string {
  const groups = Object.entries(list.groups).map(([name, group]) => {
    const labels = Object.keys(group.labels);
    return `${name}${group.at_most === undefined ? "" : ` (at most ${group.at_most})`}: ${labels.length === 0 ? "(none)" : labels.join(", ")}`;
  });
  const mapping = Object.entries(list.mapping ?? {}).map(([own, target]) => `${own} as ${target}`);
  return [...groups, ...(mapping.length === 0 ? [] : [`mapping ${mapping.join(", ")}`])].join("; ");
}

/** One line per setting, as the command line shows them. */
export function settingLines(settings: Settings): string[] {
  // repos shows only in a workspace, where it is set; a single-repo project never has it.
  return SETTING_NAMES.map((name): string | null => {
    const value = settings[name];
    if (name === "repos") {
      if (value === null) return null;
      const entries = Object.entries(value as RepoPolicies);
      return `${LABELS[name]}: ${entries.length === 0 ? "(none found)" : entries.map(([repo, policy]) => repoPolicyLine(repo, policy, settings.branching_strategy)).join("; ")}`;
    }
    if (name === "host_roles" && value !== null) {
      const entries = Object.entries(value as HostRoles);
      return `${LABELS[name]}: ${entries.length === 0 ? "(none)" : entries.map(([host, role]) => `${host} ${role}`).join(", ")}`;
    }
    if (name === "branching_strategy" && value !== null) return `${LABELS[name]}: ${strategyText(value as BranchingStrategy)}`;
    if (name === "issue_sync" && value === null) return `${LABELS[name]}: ${DEFAULT_ISSUE_SYNC} (not set)`;
    if (name === "account" && value === null) return `${LABELS[name]}: (not set; every issue is the user's)`;
    if (name === "issue_remote" && value === null) return `${LABELS[name]}: origin (not set)`;
    if (name === "pr_merger" && value === null) return `${LABELS[name]}: ${DEFAULT_PR_MERGER} (not set)`;
    if (name === "pr_tests") {
      const tests = value as PrTests | null;
      return `${LABELS[name]}: ${tests === null ? "(not set; feature_pr runs no tests)" : `${JSON.stringify(tests.command)}, report ${tests.report}`}`;
    }
    if (name === "labels") {
      const inForce = labelListInForce(settings);
      const why = inForce.problem !== null ? " (tmb's default: the list set fails the rules)" : inForce.default ? " (tmb's default, not set)" : "";
      return `${LABELS[name]}: ${labelListText(inForce.list)}${why}`;
    }
    if (name === "role_models") {
      const hosts = Object.entries((value ?? {}) as HostRoleModels).filter(([, roles]) => Object.keys(roles).length > 0);
      const shown = hosts.map(([host, roles]) => `${host}: ${Object.entries(roles).map(([role, pair]) => `${role} ${roleModelText(pair)}`).join(", ")}`).join("; ");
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

// The settings' names and the type of each one's value, with the choices a value may take and
// the defaults a setting left unset reads as.
import type { ResolutionStrategy } from "../graph/index.ts";
import { BILLINGS, type Role } from "../record/index.ts";
import type { ThemeValues } from "../../theme-settings.ts";

export const SETTING_NAMES = ["host_roles", "role_hosts", "base_branch", "checks", "shared_folders", "graph_resolution", "repos", "sync", "role_models", "labels", "account", "wake_from", "attribution", "issue_remote", "pr_merger", "pr_tests", "tmb_files", "types", "fields", "required", "dashboard", "host_billing", "botob"] as const;
export type SettingName = (typeof SETTING_NAMES)[number];

/**
 * The settings a repo follows when it sets none of its own: the config file holds them under
 * `[repo_defaults]` (CONFIG.md, "Repo defaults"). The Settings type keeps their plain names.
 */
export const REPO_DEFAULTS_KEY = "repo_defaults";
export const REPO_DEFAULT_NAMES = ["graph_resolution", "issue_remote", "pr_tests", "labels", "types", "fields", "required"] as const satisfies readonly SettingName[];

/** The kinds the `sync` setting has a table for, in the file's order. */
export const SYNC_KINDS = ["issues", "pull_requests", "labels", "milestones", "releases"] as const;
export type SyncKind = (typeof SYNC_KINDS)[number];
const SYNC_STATES = ["open", "closed", "all"] as const;
/** Each kind's keys besides `enabled`, in the order the file and the refusals name them, with the values each takes; a key in SYNC_LIST_KEYS takes a list of them. */
export const SYNC_VALUES = {
  issues: { filter: ["assigned", "authored", "commented", "mentioned", "team-mentioned"], state: SYNC_STATES, direction: ["pull", "bidirectional"], push: ["fields", "issues", "notes", "decisions"] },
  pull_requests: { filter: ["assigned", "authored", "commented", "mentioned", "review-requested", "team-mentioned"], state: SYNC_STATES, direction: ["pull"] },
  labels: { direction: ["pull"] },
  milestones: { direction: ["pull"] },
  releases: { direction: ["pull"] },
} as const satisfies Record<SyncKind, Readonly<Record<string, readonly string[]>>>;
/** The keys that take a list. An empty `filter` leaves nothing out; an empty `push` sends nothing more. */
const SYNC_LIST_KEYS: readonly string[] = ["filter", "push"];
export function isSyncList(key: string): boolean {
  return SYNC_LIST_KEYS.includes(key);
}

/** How much of the remote comes in, named as GitHub names a repository's watch options (trustmybot/tmb#1040); sync-preset.ts says what each covers. */
export const SYNC_PRESETS = ["all-activity", "participating", "ignore", "custom"] as const;
export type SyncPreset = (typeof SYNC_PRESETS)[number];
/** What a project with no preset and nothing narrowed reads as. */
export const DEFAULT_SYNC_PRESET: SyncPreset = "all-activity";
/** Whose mention of the account, or of a team it is in, brings an item in: anyone's, or only one by the account, an owner, a member or a collaborator. */
export const MENTIONS_FROM = ["anyone", "members"] as const;
export type MentionsFrom = (typeof MENTIONS_FROM)[number];
/** The `sync` setting's own keys, beside the kinds' tables, with the values each takes. */
export const SYNC_OWN_VALUES = { enabled: [true, false], preset: SYNC_PRESETS, mentions_from: MENTIONS_FROM } as const;

export type SyncState = (typeof SYNC_STATES)[number];
export type SyncFilter = (typeof SYNC_VALUES)["pull_requests"]["filter"][number];
/** One kind's table with every key filled in; labels, milestones and releases have no state or filter. */
export type SyncKindInForce = { enabled: boolean; direction: "pull" };
export type SyncItemsInForce = SyncKindInForce & { state: SyncState; filter: SyncFilter[] };
/** `bidirectional` lets `push` name what more is written to the remote; by itself it sends nothing more than `pull`. */
export type IssueSyncDirection = (typeof SYNC_VALUES)["issues"]["direction"][number];
/** What `push` sends under `bidirectional`: `fields` is the Human's change to a mirrored issue's labels, type, assignees or priority; `issues`, `notes` and `decisions` post what is written locally, under the account gh is signed in as. */
export type IssueSyncPush = (typeof SYNC_VALUES)["issues"]["push"][number];
/** `named_only`: no issue comes in by itself, only one a tool names and the open parents and blockers of a held one, as under `ignore`; no key of the file says it. */
export type SyncIssuesInForce = Omit<SyncItemsInForce, "direction"> & { direction: IssueSyncDirection; push: IssueSyncPush[]; named_only?: true };
export type SyncInForce = { mentions_from: MentionsFrom; issues: SyncIssuesInForce; pull_requests: SyncItemsInForce; labels: SyncKindInForce; milestones: SyncKindInForce; releases: SyncKindInForce };
/** What a key left out reads as. */
export const SYNC_DEFAULTS: SyncInForce = {
  mentions_from: "anyone",
  issues: { enabled: true, direction: "pull", push: [], state: "open", filter: [] },
  pull_requests: { enabled: true, direction: "pull", state: "all", filter: [] },
  labels: { enabled: true, direction: "pull" },
  milestones: { enabled: true, direction: "pull" },
  releases: { enabled: false, direction: "pull" },
};
/** The `sync` setting as set: whether anything comes in at all, the preset, whose mentions count, and any kind and any of its keys; each may be left out. */
export type SyncSettings = { enabled?: boolean; preset?: SyncPreset; mentions_from?: MentionsFrom } & { [K in SyncKind]?: Partial<Omit<SyncInForce[K], "named_only">> };

/** Whether posts on the remote end with a line saying whose decision they carry; unset, they do. */
export const DEFAULT_ATTRIBUTION = true;

/**
 * Who merges a feature branch's pull request (trustmybot/tmb#570): the Human, by hand on GitHub, or
 * the planner, once every check passed, at the reviewed
 * commit: a rule the planner reads. Unset is the Human.
 */
export const PR_MERGERS = ["human", "planner"] as const;
export type PrMerger = (typeof PR_MERGERS)[number];
export const DEFAULT_PR_MERGER: PrMerger = "human";

/**
 * Whether the agent and skill files tmb writes into the project stay out of git (`private`, what
 * unset means) or show to git so the Human can commit them (`shared`). The record folder and the
 * config and hooks files tmb made stay out of git under both: they hold paths of one machine.
 */
export const TMB_FILES_VALUES = ["private", "shared"] as const;
export type TmbFiles = (typeof TMB_FILES_VALUES)[number];
export const DEFAULT_TMB_FILES: TmbFiles = "private";

/**
 * Tests compared between a feature branch's tip and its base: `command` runs them and writes a JUnit XML report at `report`,
 * a path relative to the checkout. `{base}` and `{tip}` in `command` stand for the two commits compared. `retry` runs only the
 * test files put in place of its `{files}`, naming the commits as `command` may, and writes the same report.
 */
export type TestSuite = { command: string; report: string; retry?: string };
/** Where a `retry` command takes the test files. The shell's own `${files}` is none. */
export const FILES_IN_RETRY = /(?<!\$)\{files\}/;
/** The parts of `pr_tests` a stricter review strategy adds, each to those before it. */
export const PR_TESTS_PARTS = ["deep", "panel"] as const;
export type PrTestsPart = (typeof PR_TESTS_PARTS)[number];
/**
 * The project's tests of a review, run when it opens, and when a pass or a waiver is recorded with no result kept: its own command
 * and report under every strategy, and a part a deep or a panel review adds. One without its own holds a part.
 */
export type PrTests = Partial<TestSuite> & Partial<Record<PrTestsPart, TestSuite>>;

/** A GitHub login: letters, digits and hyphens, up to 39, not starting with a hyphen (trustmybot/tmb#411). */
export const ACCOUNT_PATTERN = "^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$";
/** The user's logins on the remote, one or more; a single text given or read is a list of one. */
export type Account = string[];
/** One part of an issue remote: a git remote's name, or the owner or the name of an owner/name. */
export const REMOTE_PART_PATTERN = "^[A-Za-z0-9._-]+$";
/** Where issues come from: a git remote's name, such as upstream, or an owner/name (trustmybot/tmb#411). */
export const ISSUE_REMOTE_PATTERN = "^[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)?$";

/** The roles a host's main agent can take: it plans, or it only reviews. A worker is always a subagent. */
export const HOST_ROLES = ["planner", "reviewer"] as const satisfies readonly Role[];
export type HostRole = (typeof HOST_ROLES)[number];
/** The role each host set up in the project takes, by host id. */
export type HostRoles = Record<string, HostRole>;
/** How a host is billed, as the Human answers it: `unknown` is an answer too, and a host left out was not asked yet (trustmybot/tmb#838). */
export const HOST_BILLINGS = [...BILLINGS, "unknown"] as const;
export type HostBilling = (typeof HOST_BILLINGS)[number];
/** How each host set up in the project is billed, by host id. It holds no key. */
export type HostBillings = Record<string, HostBilling>;
/** A host with no role in the record is the planner, as every host was before roles per host. */
export const DEFAULT_HOST_ROLE: HostRole = "planner";

/**
 * One folder's policy in a workspace: for a repo, the branch its pull requests merge into and the
 * checks its tasks run, or exempt, when tmb wires nothing in it; git false for a folder that is no
 * repo, recorded and left alone (trustmybot/tmb#163). Its shared folders
 * are linked from its main folder into every task worktree (trustmybot/tmb#286). Its own pr_tests
 * wins over the workspace's for its feature branches' pull requests. Its own labels, types, fields,
 * account, attribution and pr_merger each replace the default whole; its required and its sync win key by key.
 */
export type RepoPolicy = {
  base_branch?: string;
  checks?: string[];
  shared_folders?: string[];
  graph_resolution?: ResolutionStrategy;
  issue_remote?: string;
  pr_tests?: PrTests;
  labels?: LabelList | FromRemote;
  types?: IssueTypes | FromRemote;
  fields?: IssueFields | FromRemote;
  required?: RequiredMetadata;
  account?: Account;
  attribution?: boolean;
  pr_merger?: PrMerger;
  sync?: SyncSettings;
  exempt?: boolean;
  git?: false;
};
/** Each folder of a workspace by its path from the workspace folder, with forward slashes. */
export type RepoPolicies = Record<string, RepoPolicy>;
/** The policy fields that override a workspace setting outside `[repo_defaults]`; an exempt repo keeps them with no effect. */
export const REPO_OVERRIDE_NAMES = ["account", "attribution", "pr_merger", "sync"] as const satisfies readonly (SettingName & keyof RepoPolicy)[];
/** A repo policy's fields, in the order its refusals name them; the checks below keep it equal to RepoPolicy's keys. */
export const REPO_POLICY_FIELDS = ["base_branch", "checks", "shared_folders", "graph_resolution", "issue_remote", "pr_tests", "labels", "types", "fields", "required", ...REPO_OVERRIDE_NAMES, "exempt", "git"] as const satisfies readonly (keyof RepoPolicy)[];
// A RepoPolicy field missing from the list fails here: the excluded keys must be none.
const REPO_POLICY_FIELDS_COMPLETE: Exclude<keyof RepoPolicy, (typeof REPO_POLICY_FIELDS)[number]> extends never ? true : false = true;
void REPO_POLICY_FIELDS_COMPLETE;

/** A model name and optional effort, independent of the run's server and billing. */
export type RoleModelPair = { model: string; effort?: string };

/** The least and the most a role may run on, each a model family with an optional effort that bounds that family alone. */
export type RoleModelRange = readonly [minimum: RoleModelPair, maximum: RoleModelPair];

/**
 * The preferred model family and effort, optionally within a range that allows every model between its two ends.
 * A single preference can also hold an existing model ID, the session model, or a local model.
 * `billing` says that the user's own API key pays for the role's runs, each up to `max_usd` US dollars.
 */
export type RoleModel = RoleModelPair & {
  range?: RoleModelRange;
  server?: string;
  billing?: typeof API_BILLING;
  max_usd?: number;
};
/** The one billing a role takes of its own: the user's API key. */
export const API_BILLING = "api";
/**
 * One host's subagent roles' own models by the role's name, the session word for the session's
 * model and effort; a role left out runs on its header's pair, or on the host's counterpart of it,
 * and on the session's when its header names none.
 */
export type RoleModels = Record<string, RoleModel>;
/** The role models of every host, by the host's id: one table per host in the config file. */
export type HostRoleModels = Record<string, RoleModels>;
/**
 * The model a role stores to run on the session's model and effort, whatever the role's header names.
 * Stored in this case alone, whatever case it was typed in.
 */
export const SESSION_MODEL = "session";

/**
 * The id of the host that runs each role, by the role's name: the worker, the reviewer or a role the
 * project created. A role left out runs as the planner's own subagent (ADAPTERS.md, "A worker or reviewer on another host").
 */
export type RoleHosts = Record<string, string>;

/** What `labels`, `types` and `fields` say in place of a list: the one last read from the repo's issue remote (lists-in-force.ts). */
export const FROM_REMOTE = "remote";
export type FromRemote = typeof FROM_REMOTE;

/**
 * One group of the project's issue labels: how many of its labels one issue may carry, unlimited
 * when at_most is left out, and each label, written `<group>/<value>`, with its description.
 */
export type LabelGroup = { at_most?: number; labels: Record<string, string> };
/**
 * The project's issue labels (ISSUES.md, "The list is a setting"; trustmybot/tmb#417): the groups
 * by name; `other`, the project's own labels that are in no group, each name as on the remote with
 * its description and no limit; and an optional mapping from a label the project already has to a
 * label in the list.
 */
export type LabelList = { groups: Record<string, LabelGroup>; other?: Record<string, string>; mapping?: Record<string, string> };

/** The issue types by their name on GitHub, each with what it means. */
export type IssueTypes = Record<string, string>;
/** The issue fields by their name on GitHub, each with the values it allows; an empty list allows any. */
export type IssueFields = Record<string, string[]>;

/** What a new issue and pull request may be required to carry: each section of GitHub's sidebar, in its order. */
export const REQUIRED_KEYS = ["assignees", "labels", "type", "fields", "projects", "milestone", "relationships", "development"] as const;
export type RequiredKey = (typeof REQUIRED_KEYS)[number];
/** The required keys that may also name what is required: labels by group, fields by name. */
export const REQUIRED_NAME_LISTS = { labels: "label groups", fields: "fields" } as const satisfies Partial<Record<RequiredKey, string>>;
/** The value of every required key: false when unset anywhere. */
export type RequiredInForce = { [K in RequiredKey]: K extends keyof typeof REQUIRED_NAME_LISTS ? boolean | string[] : boolean };
/** The required keys as set, any of them left out. */
export type RequiredMetadata = Partial<RequiredInForce>;

/** The dashboard's Theme settings the project sets; one left out reads as its default (src/theme-settings.ts). */
export type DashboardSettings = Partial<ThemeValues>;

/** `enabled` allows trusted BoToB enrollment; `deliver_requests` lets the syncer wake this project's planners through BoToB for GitHub comments that `wake_from` allows. An omitted key reads as in DEFAULT_BOTOB. */
export type BotobSettings = { enabled?: boolean; deliver_requests?: boolean };
export const DEFAULT_BOTOB: Readonly<Required<BotobSettings>> = { enabled: true, deliver_requests: false };

export type SettingValues = {
  host_roles: HostRoles;
  /** The host that runs each role; a role left out is the planner's own subagent. */
  role_hosts: RoleHosts;
  base_branch: string;
  checks: string[];
  shared_folders: string[];
  graph_resolution: ResolutionStrategy;
  repos: RepoPolicies;
  /** What comes in from the remote: a preset, whose mentions count, and one table per kind; unset, the defaults. */
  sync: SyncSettings;
  role_models: HostRoleModels;
  labels: LabelList | FromRemote;
  /** Unset, every issue is the user's. */
  account: Account;
  /** The logins whose comments may start a turn in an idle planner session; unset or empty, nobody's. Only the user sets it, in the file. */
  wake_from: string[];
  /** Whether posts on the remote end with an attribution line; unset, true. */
  attribution: boolean;
  /** Where issues come from: a remote's name or an owner/name; unset, from origin. */
  issue_remote: string;
  /** Who merges a feature branch's pull request; unset, the Human. */
  pr_merger: PrMerger;
  /** The test suite a pass or a waiver runs on the tip and, when that run is not clean, the base; unset, none runs. */
  pr_tests: PrTests;
  /** Whether tmb's agent and skill files stay out of git or show to it; unset, private. */
  tmb_files: TmbFiles;
  /** The issue types; unset, tmb has no list and checks nothing. */
  types: IssueTypes | FromRemote;
  /** The issue fields; unset, tmb has no list and checks nothing. */
  fields: IssueFields | FromRemote;
  /** What a new issue and pull request must carry; unset, nothing. */
  required: RequiredMetadata;
  dashboard: DashboardSettings;
  /** How the user says each host is billed; a host left out has no answer. */
  host_billing: HostBillings;
  /** Unset, off. Only the user sets it, in the file. */
  botob: BotobSettings;
};
/** Each setting's current value, null while it has never been set. */
export type Settings = { [N in SettingName]: SettingValues[N] | null };

/** How the settings a new project has not set yet read to a person. */
export const SETTING_LABELS = { base_branch: "base branch", checks: "checks" } as const;

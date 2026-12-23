// The project's settings through the record's tools: the planner reads them, applies the ones
// it recommends when a session starts with them empty, and changes one when the Human asks.
// The branching strategy is set once to the preset the planner recommends; after that only the Human
// changes it, by asking the planner or editing .tmb/config.toml.
import type { Permission } from "../../gates/index.ts";
import { runningName } from "../../platform/index.ts";
import { detectBaseBranch } from "../../workspace/index.ts";
import { detectChecks } from "../../gates/index.ts";
import { inGitWorkTree, repoDirOf, scanRepos } from "../../workspace/index.ts";
import {
  ACCOUNT_PATTERN,
  BRANCHING_STRATEGIES,
  chooseBranchingStrategy,
  ISSUE_REMOTE_PATTERN,
  ISSUE_SYNC_MODES,
  type LabelList,
  FROM_REMOTE,
  followsRemote,
  type IssueFields,
  type IssueTypes,
  listRepos,
  listsInForce,
  unreadLists,
  PR_MERGERS,
  TMB_FILES_VALUES,
  type LabelListInForce,
  presetOf,
  readSettings,
  renamedHint,
  type DashboardSettings,
  type HostRoleModels,
  type RepoPolicies,
  branchingStrategyChanges,
  type Settings,
  AREA_GROUP,
  SettingError,
  validateRepoName,
  validateSetting,
  WORKSPACE_BRANCHING_STRATEGY,
  writeRepos,
  writeSetting,
} from "../../workspace/index.ts";
import { workingRepos } from "../../workspace/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { RESOLUTION_STRATEGIES } from "../../graph/index.ts";
import { THEME_SETTING_NAMES, THEME_SETTINGS } from "../../../theme-settings.ts";
import { type OperationContext } from "./common.ts";
import { IssueService } from "./operations.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";

/** The refusal when an unattended run would change a branching strategy already set: only the Human changes one. */
export const UNATTENDED_BRANCHING_STRATEGY =
  "the branching strategy is already set, and only the Human changes it: they ask the planner in a session they attend, or edit branching_strategy in .tmb/config.toml";

/** The settings a project needs before work starts; empty until the planner or the Human's .tmb/config.toml sets them. */
export const PROJECT_SETTINGS = ["base_branch", "branching_strategy", "checks"] as const;
export type ProjectSetting = (typeof PROJECT_SETTINGS)[number];

/**
 * The project settings no one has set yet. In a workspace each repo keeps its own base branch and
 * checks in repos, so only the branching strategy can be empty.
 */
export function emptySettings(settings: Settings): ProjectSetting[] {
  if (settings.repos !== null) {
    // A repo with a strategy of its own needs none from the workspace; the strategy is empty while a repo tmb works in follows none.
    const working = workingRepos(settings.repos);
    const unchosen = working.length === 0 ? settings.branching_strategy === null : working.some((name) => presetOf(settings, name) === null);
    return unchosen ? ["branching_strategy"] : [];
  }
  return PROJECT_SETTINGS.filter((name) => settings[name] === null);
}

/** What tmb finds in a repo: the base branch its own git points at and the checks its files suggest. */
export type DetectedRepo = { base_branch: string | null; checks: string[] };

/**
 * What tmb finds in the project, offered to the planner as a start for its recommendation. In a
 * workspace (a folder that is not a git work tree), each repo it holds, by name.
 */
export type Detected = { base_branch: string | null; branching_strategies: readonly string[]; checks: string[]; repos?: Record<string, DetectedRepo> };

export function detectedSettings(projectDir: string): Detected {
  const found = inGitWorkTree(projectDir) ? [] : scanRepos(projectDir);
  if (found.length > 0) {
    const repos: Record<string, DetectedRepo> = {};
    for (const name of found) {
      const dir = repoDirOf(projectDir, name);
      repos[name] = { base_branch: detectBaseBranch(dir), checks: detectChecks(dir) };
    }
    return { base_branch: null, branching_strategies: BRANCHING_STRATEGIES, checks: [], repos };
  }
  return { base_branch: detectBaseBranch(projectDir), branching_strategies: BRANCHING_STRATEGIES, checks: detectChecks(projectDir) };
}

// --- settings_get -------------------------------------------------------------------------

export const settingsGetSchema: InputSchema = { type: "object", properties: {}, required: [], additionalProperties: false };

/** Every label a list holds, in a group or in none. */
const labelNames = (list: LabelList): string[] => [...Object.values(list.groups).flatMap((group) => Object.keys(group.labels)), ...Object.keys(list.other ?? {})];

/** The settings as stored, the empty ones, what tmb detects, the label list in force, marked as tmb's default when unset, and the calling session's areas when it owns some. */
/** One distinct list in force, of one kind, with the repos that hold it. */
export type RepoLists = { repos: string[]; labels?: LabelListInForce; types?: IssueTypes; fields?: IssueFields };
/** `repo_lists`, in a workspace with a list that follows a remote: the followers' lists in force. */
export type SettingsView = { settings: Settings; empty: ProjectSetting[]; detected: Detected; labels: LabelListInForce; types?: IssueTypes | null; fields?: IssueFields | null; unread_lists?: string; repo_lists?: RepoLists[]; session_areas?: string[] };

// --- settings_set -------------------------------------------------------------------------

export const settingsSetSchema: InputSchema = {
  type: "object",
  properties: {
    session_areas: {
      type: "array",
      description: "Only on the Human's word: the labels of the areas this session owns; [] for none.",
      items: { type: "string", pattern: NOT_BLANK },
    },
    base_branch: { type: "string", description: "The branch pull requests merge into.", pattern: NOT_BLANK },
    branching_strategy: {
      type: "string",
      description:
        "Set it to the preset branching_strategy_scan recommends when none is set; change a set one only when the Human asks. feature-branch: a review per feature branch; github-flow and trunk-based: per task.",
      enum: BRANCHING_STRATEGIES,
    },
    checks: {
      type: "array",
      description: "Shell commands a task's close must pass; replaces the list.",
      items: { type: "string", pattern: NOT_BLANK },
    },
    shared_folders: {
      type: "array",
      description: "Dependency folders worktrees link from the main folder; replaces the list.",
      items: { type: "string", pattern: NOT_BLANK },
    },
    graph_resolution: {
      type: "string",
      description: "type-based (default): by the language's compiler where there is one; name-based: by tmb's rules.",
      enum: RESOLUTION_STRATEGIES,
    },
    issue_sync: {
      type: "string",
      description: "Only the Human's answer: which remote issues to take: open ones and their closes, all, or off.",
      enum: ISSUE_SYNC_MODES,
    },
    role_models: {
      type: "object",
      description: "Only the Human's answer: per host id, the full model ID and effort per subagent role. A host named here has its roles replaced; the other hosts keep theirs.",
      additionalProperties: {
        type: "object",
        additionalProperties: {
          type: "object",
          properties: { model: { type: "string", pattern: NOT_BLANK }, effort: { type: "string", pattern: NOT_BLANK } },
          required: ["model"],
          additionalProperties: false,
        },
      },
    },
    labels: {
      type: ["object", "string"],
      description:
        "Only on the Human's word; replaces the label list: \"remote\" to follow the issue remote's, or groups: {<group>: {at_most?: positive integer; labels: {\"<group>/<value>\": description}}}, lower case, no spaces; other?: {<label with no group>: description}; mapping?: {<existing label>: <listed label>}.",
      additionalProperties: { type: "object" },
    },
    account: {
      type: "string",
      description: "Only on the Human's word: the user's login on the remote, a GitHub login. Left unset, every issue is the user's.",
      pattern: ACCOUNT_PATTERN,
    },
    issue_remote: {
      type: "string",
      description: "Only on the Human's word: where issues come from, a git remote's name such as upstream, or an owner/name on origin's host. Left unset, issues come from origin.",
      pattern: ISSUE_REMOTE_PATTERN,
    },
    pr_merger: {
      type: "string",
      description: "Only on the Human's word: who merges a pull request, a feature branch's or a task's. human (default): the Human, on GitHub; planner: the planner, once every check passed, at the reviewed commit. A rule the planner reads.",
      enum: PR_MERGERS,
    },
    tmb_files: {
      type: "string",
      description: "Only on the Human's word: private (default): tmb's agent and skill files stay out of git; shared: git shows them, so the Human can commit them. .tmb/ and the config and hooks files tmb made stay out of git either way.",
      enum: TMB_FILES_VALUES,
    },
    pr_tests: {
      type: "object",
      description:
        "Only on the Human's word: {command, report}, the full test suite run on the feature tip and the base when a pass or a waiver is recorded, refusing a test that fails only on the tip. command writes a JUnit XML report at report, a path relative to the checkout.",
      additionalProperties: { type: "string", pattern: NOT_BLANK },
    },
    types: {
      type: ["object", "string"],
      description: "Only on the Human's word: {<GitHub issue type>: what it means}, or \"remote\".",
      additionalProperties: { type: "string", pattern: NOT_BLANK },
    },
    fields: {
      type: ["object", "string"],
      description: "Only on the Human's word: {<GitHub issue field>: [allowed values]}; [] allows any. Or \"remote\".",
      additionalProperties: { type: "array", items: { type: "string", pattern: NOT_BLANK } },
    },
    required: {
      type: "object",
      description: "Only on the Human's word: what a new issue and pull request must carry. assignees, labels, type, fields, projects, milestone, relationships, development: true or false; labels also a list of groups, fields of names.",
      additionalProperties: {},
    },
    dashboard: {
      type: "object",
      description: `Only on the Human's word: the dashboard's Theme settings; one left out keeps its value. ${THEME_SETTING_NAMES.map((name) => `${name}: ${THEME_SETTINGS[name].values.join(", ")}`).join("; ")}.`,
      additionalProperties: { type: "string", pattern: NOT_BLANK },
    },
    repos: {
      type: "object",
      description: "In a workspace: each named repo's settings, replacing its own; others keep theirs. exempt: true for a repo tmb does no work in.",
      additionalProperties: {
        type: "object",
        properties: {
          base_branch: { type: "string", pattern: NOT_BLANK },
          checks: { type: "array", items: { type: "string", pattern: NOT_BLANK } },
          shared_folders: { type: "array", items: { type: "string", pattern: NOT_BLANK } },
          branching_strategy: {
            type: "string",
            description: `As branching_strategy; ${WORKSPACE_BRANCHING_STRATEGY} makes the repo follow the workspace's.`,
            enum: [...BRANCHING_STRATEGIES, WORKSPACE_BRANCHING_STRATEGY],
          },
          graph_resolution: { type: "string", description: "Left out, it follows the workspace's.",enum: RESOLUTION_STRATEGIES },
          issue_remote: { type: "string", description: "As issue_remote, for this repo alone. Left out, it follows the workspace's.", pattern: ISSUE_REMOTE_PATTERN },
          pr_tests: {
            type: "object",
            description: "Only on the Human's word: as pr_tests, for this repo's feature branches alone; it wins over the workspace's. Left out, it follows the workspace's.",
            additionalProperties: { type: "string", pattern: NOT_BLANK },
          },
          labels: { type: ["object", "string"], description: "As labels, for this repo.", additionalProperties: { type: "object" } },
          types: { type: ["object", "string"], description: "As types, for this repo.", additionalProperties: { type: "string", pattern: NOT_BLANK } },
          fields: { type: ["object", "string"], description: "As fields, for this repo.", additionalProperties: { type: "array", items: { type: "string", pattern: NOT_BLANK } } },
          required: { type: "object", description: "As required, for this repo, key by key.", additionalProperties: {} },
          exempt: { type: "boolean" },
        },
        required: [],
        additionalProperties: false,
      },
    },
  },
  required: [],
  additionalProperties: false,
};

type SetName = ProjectSetting | "shared_folders" | "graph_resolution" | "repos" | "issue_sync" | "role_models" | "labels" | "account" | "issue_remote" | "pr_merger" | "pr_tests" | "tmb_files" | "types" | "fields" | "required" | "session_areas" | "dashboard";
const SET_NAMES: readonly SetName[] = [...PROJECT_SETTINGS, "shared_folders", "graph_resolution", "repos", "issue_sync", "role_models", "labels", "account", "issue_remote", "pr_merger", "pr_tests", "tmb_files", "types", "fields", "required", "session_areas", "dashboard"];

/** A change's answer: no list in force, and of the settings' written lists only those it changed; `lists_left_out` says so. */
export type SettingsSetResult = Omit<SettingsView, "labels" | "types" | "fields" | "repo_lists"> & { lists_left_out?: string; changed: SetName[] };

const LISTS = ["labels", "types", "fields"] as const;

/** `after` without the written lists `before` already held, which a change's answer does not repeat. */
function withoutUnchangedLists(after: Settings, before: Settings): Settings {
  const strip = <T extends Partial<Pick<Settings, (typeof LISTS)[number]>>>(next: T, was: T | undefined): T =>
    Object.fromEntries(Object.entries(next).filter(([key, value]) => !(LISTS.includes(key as never) && typeof value === "object" && value !== null && Bun.deepEquals(value, was?.[key as keyof T], true)))) as T;
  const repos = after.repos === null ? null : Object.fromEntries(Object.entries(after.repos).map(([name, policy]) => [name, strip(policy, before.repos?.[name])]));
  return { ...strip(after, before), repos };
}

/** The table with the named keys' values replaced; a key not named keeps its own. A value that is no table is left for the setting's check to refuse. */
function mergedTable(current: HostRoleModels | DashboardSettings | null, value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  return { ...(current ?? {}), ...value };
}

/** The workspace's repos with the named ones' policies replaced; a repo must already be registered. */
function mergedRepos(current: RepoPolicies, value: unknown): RepoPolicies {
  // A repo's branching strategy left out stays as it is; the workspace word takes it away.
  const strategies = new Map<string, unknown>();
  const rest: Record<string, unknown> = {};
  let given: RepoPolicies;
  try {
    for (const [raw, policy] of Object.entries(value as Record<string, Record<string, unknown>>)) {
      const { branching_strategy: strategy, ...others } = policy;
      const name = validateRepoName(raw);
      strategies.set(name, strategy);
      rest[name] = strategy === undefined || strategy === WORKSPACE_BRANCHING_STRATEGY ? others : { ...others, branching_strategy: strategy };
    }
    given = validateSetting("repos", rest);
  } catch (error) {
    if (error instanceof SettingError) throw new HandlerError("invalid_input", error.message);
    throw error;
  }
  for (const name of Object.keys(given)) {
    if (current[name] === undefined) {
      throw new HandlerError("not_found", `no repo ${JSON.stringify(name)} in this workspace; its repos are ${Object.keys(current).join(", ") || "none"}, and \`${runningName()} init\` finds new ones`);
    }
  }
  for (const name of Object.keys(given)) {
    if (current[name]!.git === false) {
      throw new HandlerError("refused", `the folder ${name} is not a repo, so it takes no policy; once it is a repo, ${runningName()} init records it as one`);
    }
    const kept = current[name]!.branching_strategy;
    if (strategies.get(name) === undefined && kept !== undefined) given[name] = { ...given[name]!, branching_strategy: kept };
  }
  return { ...current, ...given };
}

/**
 * The permissions a settings_set call needs: the branching strategy, a project-wide one or a repo's, is its
 * own permission; every other setting is settings.set. A malformed call takes settings.set, and its
 * input is refused after.
 */
export function settingsSetPermissions(input: unknown): readonly Permission[] {
  if (typeof input !== "object" || input === null) return ["settings.set"];
  const permissions = new Set<Permission>();
  for (const [name, value] of Object.entries(input)) {
    if (value === undefined || name === "role") continue;
    if (name === "branching_strategy") permissions.add("settings.branching-strategy");
    else if (name === "repos" && typeof value === "object" && value !== null) {
      for (const policy of Object.values(value)) {
        const fields = typeof policy === "object" && policy !== null ? Object.keys(policy) : ["?"];
        for (const field of fields) permissions.add(field === "branching_strategy" ? "settings.branching-strategy" : "settings.set");
      }
    } else permissions.add("settings.set");
  }
  return permissions.size === 0 ? ["settings.set"] : [...permissions];
}

/** The project's settings for one caller: read them, and set the ones the planner may. */
export class SettingsService {
  constructor(
    private readonly store: Store,
    private readonly actor: Actor,
    private readonly context: OperationContext,
  ) {}

  get(input: unknown): SettingsView {
    validateInput("settings_get", settingsGetSchema, input);
    const settings = readSettings(this.store);
    const areas = this.sessionId() === null ? [] : (this.store.getSession(this.sessionId()!)?.areas ?? []);
    return {
      settings,
      empty: emptySettings(settings),
      detected: detectedSettings(this.context.projectDir),
      ...this.listsView(settings),
      ...(areas.length === 0 ? {} : { session_areas: areas }),
    };
  }

  /** The lists in force; `settings` holds the word `remote` where a list follows one. */
  private listsView(settings: Settings): Pick<SettingsView, "labels" | "types" | "fields" | "unread_lists" | "repo_lists"> {
    const { labels, types, fields } = listsInForce(this.store, settings);
    const following = listRepos(settings).filter((repo) => followsRemote(settings, repo));
    if (following.length === 0) return { labels };
    const unread = unreadLists(this.store, settings).map(({ repo, unread }) => `${repo ?? "this repo"} (${unread.join(", ")})`);
    return {
      labels,
      ...(settings.types === FROM_REMOTE ? { types } : {}),
      ...(settings.fields === FROM_REMOTE ? { fields } : {}),
      ...(unread.length === 0 ? {} : { unread_lists: `The remote's lists are not read yet for ${unread.join("; ")}, so tmb's default labels and no types or fields are in force there.` }),
      ...(settings.repos === null ? {} : { repo_lists: this.distinctLists(settings, following as string[]) }),
    };
  }

  /** Each list in force in `repos`, named once with all that hold it. */
  private distinctLists(settings: Settings, repos: readonly string[]): RepoLists[] {
    const distinct: RepoLists[] = [];
    for (const repo of repos) {
      const inForce = listsInForce(this.store, settings, repo);
      for (const kind of LISTS) {
        const list = inForce[kind];
        if (list === null) continue;
        const same = distinct.find((one) => Bun.deepEquals(one[kind], list));
        if (same === undefined) distinct.push({ repos: [repo], [kind]: list });
        else same.repos.push(repo);
      }
    }
    return distinct;
  }

  /** The record's id of the session the caller acts in; null when the call names none. */
  private sessionId(): string | null {
    return this.actor.kind === "agent" ? (this.actor.session ?? null) : null;
  }

  /** The calling session and the areas it is to own, or a refusal naming why it cannot. */
  private areaChange(value: unknown): { session: string; areas: string[] } {
    if (this.context.unattended === true) {
      throw new HandlerError("refused", "only the Human gives a session an area, and no one can answer in this run, so session_areas is not set; nothing was written");
    }
    const session = this.sessionId();
    if (session === null) {
      throw new HandlerError("refused", "session_areas belongs to the calling session, and this call names none: the host gave no session id; nothing was written");
    }
    const areas = [...new Set(value as string[])];
    if (areas.length === 0) return { session, areas };
    const known = this.knownLabels();
    const unknown = areas.filter((label) => !known.has(label));
    if (unknown.length > 0) {
      const reasons = unknown.map((label) => {
        const group = label.includes("/") ? label.slice(0, label.indexOf("/")) : AREA_GROUP;
        const inGroup = [...known].filter((name) => name.startsWith(`${group}/`));
        const offered = inGroup.length > 0 ? inGroup : [...known].filter((name) => name.startsWith(`${AREA_GROUP}/`));
        return `no label ${JSON.stringify(label)} is listed or on any issue; the known labels are ${offered.sort().join(", ")}`;
      });
      throw new HandlerError("invalid_input", `session_areas is refused and nothing was written: ${reasons.join("; ")}. Pass the one the Human means, asking them when unsure.`);
    }
    return { session, areas };
  }

  /** Every label a list in force holds, the project's and each repo's, and every label on an issue in the record. */
  private knownLabels(): Set<string> {
    const issues = new IssueService(this.store, this.actor, undefined, this.context.projectDir);
    const repos = [null, ...workingRepos(readSettings(this.store).repos ?? {})];
    return new Set([
      ...repos.flatMap((name) => labelNames(issues.labelList({ name }))),
      ...this.store.listIssues().flatMap((issue) => issue.labels),
    ]);
  }

  set(input: unknown): SettingsSetResult {
    if (typeof input === "object" && input !== null && !Array.isArray(input)) {
      const keys = Object.keys(input);
      const hint = renamedHint(keys);
      if (hint !== "") throw new HandlerError("invalid_input", `settings_set does not take ${keys.filter((key) => renamedHint([key]) !== "").join(" or ")}${hint}`);
    }
    const values = validateInput<Partial<Record<SetName, unknown>>>("settings_set", settingsSetSchema, input);
    const named = SET_NAMES.filter((name) => values[name] !== undefined);
    if (named.length === 0) throw new HandlerError("invalid_input", `settings_set needs at least one of ${SET_NAMES.join(", ")}`);
    const repos = readSettings(this.store).repos;
    if (repos === null && named.includes("repos")) {
      throw new HandlerError("refused", "this project is one repo, so it has no repos to set; set base_branch and checks instead");
    }
    if (repos !== null) {
      const projectWide = named.filter((name) => name === "base_branch" || name === "checks" || name === "shared_folders");
      if (projectWide.length > 0) {
        throw new HandlerError("refused", `this project is a workspace of several repos, each with its own base branch, checks and shared folders; set ${projectWide.join(" and ")} for a repo through repos`);
      }
    }
    // With no one to ask, the planner sets a branching strategy where none is set, so a task can start; a set one only the Human changes.
    const current = readSettings(this.store);
    if (this.context.unattended === true && named.includes("branching_strategy") && current.branching_strategy !== null && values.branching_strategy !== current.branching_strategy) {
      throw new HandlerError("refused", UNATTENDED_BRANCHING_STRATEGY);
    }
    const nextRepos = repos !== null && named.includes("repos") ? mergedRepos(repos, values.repos) : null;
    const changedSetRepos = repos === null || nextRepos === null ? [] : branchingStrategyChanges(repos, nextRepos).filter((name) => presetOf(current, name) !== null);
    if (this.context.unattended === true && changedSetRepos.length > 0) {
      throw new HandlerError(
        "refused",
        `the branching strategy of ${changedSetRepos.join(", ")} is already set, and only the Human changes it: they ask the planner in a session they attend, or edit repos."<repo>".branching_strategy in .tmb/config.toml`,
      );
    }
    const areaChange = named.includes("session_areas") ? this.areaChange(values.session_areas) : null;
    const changed: SetName[] = [];
    try {
      this.store.transaction(() => {
        for (const name of named) {
          // The record says the planner set the branching strategy: its recommendation, or the Human's words it passes on.
          const wrote =
            name === "session_areas"
              ? this.store.setSessionAreas(this.actor, areaChange!.session, areaChange!.areas)
              : name === "branching_strategy"
              ? chooseBranchingStrategy(this.store, this.actor, values[name], "planner")
              : name === "repos"
                ? writeRepos(this.store, this.actor, nextRepos, "planner")
                : name === "role_models" || name === "dashboard"
                  ? writeSetting(this.store, this.actor, name, mergedTable(readSettings(this.store)[name], values[name]))
                  : writeSetting(this.store, this.actor, name, values[name]);
          if (wrote) changed.push(name);
        }
      });
    } catch (error) {
      if (error instanceof SettingError) throw new HandlerError("invalid_input", error.message);
      throw error;
    }
    const { settings, labels: _, types: __, fields: ___, repo_lists: ____, ...rest } = this.get({});
    const kept = withoutUnchangedLists(settings, current);
    const note = Bun.deepEquals(kept, settings) ? {} : { lists_left_out: "Written lists this call did not change are left out; settings_get has them." };
    return { ...rest, settings: kept, ...note, changed };
  }
}

// The operations as the operation table and the command line call them.
export const settingsGet = (store: Store, actor: Actor, input: unknown, context: OperationContext): SettingsView => new SettingsService(store, actor, context).get(input);
export const settingsSet = (store: Store, actor: Actor, input: unknown, context: OperationContext): SettingsSetResult => new SettingsService(store, actor, context).set(input);

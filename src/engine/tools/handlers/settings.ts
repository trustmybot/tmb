// The project's settings through the record's tools: the planner reads them, applies the ones
// it recommends when a session starts with them empty, and changes one when the Human asks.
import { runningName, withoutKeys } from "../../platform/index.ts";
import { detectBaseBranch } from "../../workspace/index.ts";
import { type CheckSuggestion, detectChecks } from "../../gates/index.ts";
import { inGitWorkTree, repoDirOf, scanRepos } from "../../workspace/index.ts";
import {
  API_BILLING,
  OPENROUTER,
  ACCOUNT_PATTERN,
  ISSUE_REMOTE_PATTERN,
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
  changedSync,
  readSettings,
  BALANCER_CONFLICT,
  LEGACY_BALANCER_KEY,
  renamedHint,
  type DashboardSettings,
  type HostRoleModels,
  type RepoPolicies,
  type Settings,
  AREA_GROUP,
  keyShapeRefusal,
  NOT_REPEATED,
  REPOS_SHAPE,
  ROLE_MODEL_FAMILY_PATTERN,
  SettingError,
  type SettingName,
  validateSetting,
  writeSettings,
} from "../../workspace/index.ts";
import { workingRepos } from "../../workspace/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { RESOLUTION_STRATEGIES } from "../../graph/index.ts";
import { THEME_SETTING_NAMES, THEME_SETTINGS } from "../../../theme-settings.ts";
import { signedInLogins } from "../../session/index.ts";
import { type OperationContext } from "./common.ts";
import { IssueService } from "./operations.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";

/** The settings a project needs before work starts; empty until the planner or the Human's .tmb/config.toml sets them. */
export const PROJECT_SETTINGS = ["base_branch", "checks"] as const;
export type ProjectSetting = (typeof PROJECT_SETTINGS)[number];

/** The project settings no one has set yet. In a workspace each repo keeps its own base branch and checks in repos, so none is empty. */
export function emptySettings(settings: Settings): ProjectSetting[] {
  return settings.repos !== null ? [] : PROJECT_SETTINGS.filter((name) => settings[name] === null);
}

/**
 * What tmb finds in a repo: the base branch its own git points at and the checks its files, its CI and
 * its languages suggest. `check_details` says of each check where it comes from, whether the repo names
 * it and which tool is missing; `check_notes` what was not read or left out, absent when nothing was.
 */
export type DetectedRepo = { base_branch: string | null; checks: string[]; check_details: CheckSuggestion[]; check_notes?: string[] };

/**
 * What tmb finds in the project, offered to the planner as a start for its recommendation. In a
 * workspace (a folder that is not a git work tree), each repo it holds, by name.
 */
export type Detected = DetectedRepo & { repos?: Record<string, DetectedRepo> };

function detectedRepo(dir: string): DetectedRepo {
  const { suggestions, notes } = detectChecks(dir);
  return { base_branch: detectBaseBranch(dir), checks: suggestions.map(({ command }) => command), check_details: suggestions, ...(notes.length === 0 ? {} : { check_notes: notes }) };
}

export function detectedSettings(projectDir: string): Detected {
  const found = inGitWorkTree(projectDir) ? [] : scanRepos(projectDir);
  if (found.length > 0) {
    return { base_branch: null, checks: [], check_details: [], repos: Object.fromEntries(found.map((name) => [name, detectedRepo(repoDirOf(projectDir, name))])) };
  }
  return detectedRepo(projectDir);
}

// --- settings_get -------------------------------------------------------------------------

export const settingsGetSchema: InputSchema = { type: "object", properties: {}, required: [], additionalProperties: false };

/** Every label a list holds, in a group or in none. */
const labelNames = (list: LabelList): string[] => [...Object.values(list.groups).flatMap((group) => Object.keys(group.labels)), ...Object.keys(list.other ?? {})];

/** The settings as stored, the empty ones, what tmb detects, the label list in force, marked as tmb's default when unset, and the calling session's areas when it owns some. */
/** One distinct list in force, of one kind, with the repos that hold it. */
export type RepoLists = { repos: string[]; labels?: LabelListInForce; types?: IssueTypes; fields?: IssueFields };
/** `detected.account`: the login the sync signs in as, null when no poll or backfill learnt it. `repo_lists`, in a workspace with a list that follows a remote: the followers' lists in force. */
export type SettingsView = { settings: Settings; empty: ProjectSetting[]; detected: Detected & { account: string | null }; labels: LabelListInForce; types?: IssueTypes | null; fields?: IssueFields | null; unread_lists?: string; repo_lists?: RepoLists[]; session_areas?: string[] };

// --- settings_set -------------------------------------------------------------------------

export const settingsSetSchema: InputSchema = {
  type: "object",
  properties: {
    session_areas: {
      type: "array",
      description: "Only on the user's word: the labels of the areas this session owns; [] for none.",
      items: { type: "string", pattern: NOT_BLANK },
    },
    base_branch: { type: "string", description: "The branch pull requests merge into.", pattern: NOT_BLANK },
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
    sync: {
      type: "object",
      description:
        "tmb's recommended value while unset, else only on the user's word: what comes in from the remote. enabled: false turns all of sync off and keeps the rest. preset: all-activity (default: everything), participating (what involves account, which it needs), ignore (the least: pull requests account or tmb opened, issues a tool names), custom; choosing one drops each kind's enabled and filter, and giving one of those makes it custom, the other values kept. mentions_from: anyone (default) or members, whose mentions bring an item in. Then a table per kind: issues, pull_requests, labels, milestones, releases (off by default). Keys: enabled, direction (pull; issues also bidirectional); issues also push (a list, empty by default, refused unless direction is bidirectional: fields writes the user's change to a remote issue's labels, type, assignees or priority to the remote; issues, notes and decisions post each one written in tmb from then on, agents' words included, and an issue not queued, such as an older one, only when the user edits it, with its whole text, under the account gh is signed in as; taking a kind out drops what waits of it; a public repo shows all of it to anyone at once, and an @name in it notifies that person); issues and pull_requests also state (open, closed, all; defaults open and all) and filter (a list of assigned, authored, commented, mentioned, team-mentioned; pull_requests also review-requested), which needs account, but for authored alone on pull_requests. A kind given replaces its own table; the others stay.",
      additionalProperties: { type: ["object", "string", "boolean"], additionalProperties: {} },
    },
    quota_balancer: {
      type: "object",
      description: "Only on the user's word. Replaces the Quota Balancer settings. Supply enabled (boolean) and optional limits keyed by subscription host ID, each with optional five_hour and weekly percentages used from 0 to 100.",
      additionalProperties: { type: ["boolean", "object"], additionalProperties: { type: "object", additionalProperties: { type: "number", minimum: 0, maximum: 100 } } },
    },
    role_hosts: {
      type: "object",
      description: "Only when the user asks: {<role>: <host id>}, the host that runs the worker, the reviewer or a created role, a host set up in the project; replaces the map. A role left out is your own subagent.",
      additionalProperties: { type: "string", pattern: NOT_BLANK },
    },
    role_models: {
      type: "object",
      description: "Only the user's answer: per host id and subagent role, the preferred model family (such as opus) and optional effort. A range of two pairs, the minimum and then the maximum, allows every model between them at any effort; an end's effort bounds that end's own model. The preferred pair lies within it, and it takes no server. A preference without a range can also hold a model ID, session or a local model with its server address. Billing api, with max_usd per run, pays from the user's own API key. Provider openrouter pays from their OpenRouter key instead, with model as OpenRouter's full ID, maker/model; served_by and quantization pin who serves it, on a host that can send them. A host named here has its roles replaced; the other hosts keep theirs.",
      additionalProperties: {
        type: "object",
        additionalProperties: {
          type: "object",
          properties: {
            model: { type: "string", pattern: NOT_BLANK },
            effort: { type: "string", pattern: NOT_BLANK },
            server: { type: "string", pattern: NOT_BLANK },
            billing: { type: "string", enum: [API_BILLING] },
            max_usd: { type: "number", exclusiveMinimum: 0 },
            provider: { type: "string", enum: [OPENROUTER] },
            served_by: { type: "string", pattern: NOT_BLANK },
            quantization: { type: "string", pattern: NOT_BLANK },
            range: {
              type: "array",
              minItems: 2,
              maxItems: 2,
              items: {
                type: "object",
                properties: {
                  model: { type: "string", pattern: ROLE_MODEL_FAMILY_PATTERN },
                  effort: { type: "string", pattern: NOT_BLANK },
                },
                required: ["model"],
                additionalProperties: false,
              },
            },
          },
          required: ["model"],
          additionalProperties: false,
        },
      },
    },
    labels: {
      type: ["object", "string"],
      description:
        "tmb's recommended value while unset, else only on the user's word; replaces the label list: \"remote\" to follow the issue remote's, or groups: {<group>: {at_most?: positive integer; labels: {\"<group>/<value>\": description}}}, lower case, no spaces; other?: {<label with no group>: description}; mapping?: {<existing label>: <listed label>}.",
      additionalProperties: { type: "object" },
    },
    account: {
      type: ["string", "array"],
      description: "tmb's recommended value while unset, else only on the user's word: the user's GitHub login on the remote, or a list of their logins. Left unset, every issue is the user's.",
      pattern: ACCOUNT_PATTERN,
      items: { type: "string", pattern: ACCOUNT_PATTERN },
      minItems: 1,
    },
    attribution: {
      type: "boolean",
      description: "Only on the user's word: true (default): posts on the remote end with a line saying whose decision they carry; false: no line.",
    },
    issue_remote: {
      type: "string",
      description: "Only on the user's word: where issues come from, a git remote's name such as upstream, or an owner/name on origin's host. Left unset, issues come from origin.",
      pattern: ISSUE_REMOTE_PATTERN,
    },
    pr_merger: {
      type: "string",
      description: "Only on the user's word: who merges a pull request, a feature branch's or a task's. human (default): the user, on GitHub; planner: the planner, once every check passed, at the reviewed commit. A rule the planner reads.",
      enum: PR_MERGERS,
    },
    tmb_files: {
      type: "string",
      description: "Only on the user's word: private (default): tmb's agent and skill files stay out of git; shared: git shows them, so the user can commit them. .tmb/ and the config and hooks files tmb made stay out of git either way.",
      enum: TMB_FILES_VALUES,
    },
    pr_tests: {
      type: "object",
      description:
        "Only on the user's word: {command, report, retry, deep, panel}, a review's tests, run on the feature tip when it opens, then on the base unless clean; one failing only on the tip refuses. command writes a JUnit XML report at report, relative to the checkout; {base} and {tip} in it become the two commits. retry, optional, is a command holding {files} that writes the same report: tmb runs the failed tests' files again with it, and the whole base run for what that cannot settle; set it only when CONFIG.md's three conditions hold. deep and panel, each its own {command, report, retry}, are what those reviews add; with one, the first three may be left out. Replaces the whole setting: pass each part that stays.",
      additionalProperties: { type: ["string", "object"], pattern: NOT_BLANK, additionalProperties: { type: "string", pattern: NOT_BLANK } },
    },
    types: {
      type: ["object", "string"],
      description: "tmb's recommended value while unset, else only on the user's word: {<GitHub issue type>: what it means}, or \"remote\".",
      additionalProperties: { type: "string", pattern: NOT_BLANK },
    },
    fields: {
      type: ["object", "string"],
      description: "tmb's recommended value while unset, else only on the user's word: {<GitHub issue field>: [allowed values]}; [] allows any. Or \"remote\".",
      additionalProperties: { type: "array", items: { type: "string", pattern: NOT_BLANK } },
    },
    required: {
      type: "object",
      description: "Only on the user's word: what a new issue and pull request must carry. assignees, labels, type, fields, projects, milestone, relationships, development: true or false; labels also a list of groups, fields of names.",
      additionalProperties: {},
    },
    dashboard: {
      type: "object",
      description: `Only on the user's word: the dashboard's Theme settings; one left out keeps its value. ${THEME_SETTING_NAMES.map((name) => `${name}: ${THEME_SETTINGS[name].values.join(", ")}`).join("; ")}.`,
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
          graph_resolution: { type: "string", description: "Left out, it follows the workspace's.",enum: RESOLUTION_STRATEGIES },
          issue_remote: { type: "string", description: "As issue_remote, for this repo alone. Left out, it follows the workspace's.", pattern: ISSUE_REMOTE_PATTERN },
          pr_tests: {
            type: "object",
            description: "Only on the user's word: as pr_tests, replaced whole too, for this repo's feature branches alone; it wins over the workspace's. Left out, it follows the workspace's.",
            additionalProperties: { type: ["string", "object"], pattern: NOT_BLANK, additionalProperties: { type: "string", pattern: NOT_BLANK } },
          },
          labels: { type: ["object", "string"], description: "As labels, for this repo.", additionalProperties: { type: "object" } },
          types: { type: ["object", "string"], description: "As types, for this repo.", additionalProperties: { type: "string", pattern: NOT_BLANK } },
          fields: { type: ["object", "string"], description: "As fields, for this repo.", additionalProperties: { type: "array", items: { type: "string", pattern: NOT_BLANK } } },
          required: { type: "object", description: "As required, for this repo, key by key.", additionalProperties: {} },
          account: { type: ["string", "array"], description: "As account, for this repo.", pattern: ACCOUNT_PATTERN, items: { type: "string", pattern: ACCOUNT_PATTERN }, minItems: 1 },
          attribution: { type: "boolean", description: "As attribution, for this repo." },
          pr_merger: { type: "string", description: "As pr_merger, for this repo.", enum: PR_MERGERS },
          sync: {
            type: "object",
            description: "As sync, for this repo, key by key over the workspace's: a preset leaves out the workspace's enabled and filter of each kind; one of those with no preset makes this repo custom; direction pull empties push.",
            additionalProperties: { type: ["object", "string", "boolean"], additionalProperties: {} },
          },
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

type SetName = ProjectSetting | "shared_folders" | "graph_resolution" | "repos" | "account" | "attribution" | "sync" | "role_hosts" | "quota_balancer" | "role_models" | "labels" | "issue_remote" | "pr_merger" | "pr_tests" | "tmb_files" | "types" | "fields" | "required" | "session_areas" | "dashboard";
const SET_NAMES: readonly SetName[] = [...PROJECT_SETTINGS, "shared_folders", "graph_resolution", "account", "attribution", "sync", "repos", "role_hosts", "quota_balancer", "role_models", "labels", "issue_remote", "pr_merger", "pr_tests", "tmb_files", "types", "fields", "required", "session_areas", "dashboard"];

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
  let given: RepoPolicies;
  try {
    given = validateSetting("repos", value);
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
  }
  return { ...current, ...given };
}

/** Runs `use`, taking any key out of its refusals: they name what was given, a field's or a repo's name included (trustmybot/tmb#1059). */
export function refusingWithoutKeys<T>(use: () => T): T {
  try {
    return use();
  } catch (error) {
    if (error instanceof HandlerError) throw new HandlerError(error.code, withoutKeys(error.message));
    throw error;
  }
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
    const areas = this.sessionId() === null ? [] : (this.store.sessions.getFacts(this.sessionId()!)?.areas ?? []);
    return {
      settings,
      empty: emptySettings(settings),
      detected: { ...detectedSettings(this.context.projectDir), account: signedInLogins(this.store, this.context.projectDir, settings)[0]?.login ?? null },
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
      throw new HandlerError("refused", "only the user gives a session an area, and no one can answer in this run, so session_areas is not set; nothing was written");
    }
    const session = this.sessionId();
    if (session === null) {
      throw new HandlerError("refused", "session_areas belongs to the calling session, and this call names none: the host gave no session id; nothing was written");
    }
    if (this.store.sessions.getFacts(session)?.conversationId == null) {
      throw new HandlerError("refused", "only a planner's session owns areas, and this one is a worker's or a reviewer's, or was opened in a task's or a review's worktree, so session_areas is not set; nothing was written");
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
      throw new HandlerError("invalid_input", `session_areas is refused and nothing was written: ${reasons.join("; ")}. Pass the one the user means, asking them when unsure.`);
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
    return refusingWithoutKeys(() => this.change(input));
  }

  private change(input: unknown): SettingsSetResult {
    // Before the input's shape is checked, so a key in any field, session_areas included, is refused in the same words.
    const keyed = keyShapeRefusal(input);
    if (keyed !== null) throw new HandlerError("invalid_input", keyed.message);
    if (typeof input === "object" && input !== null && !Array.isArray(input)) {
      const keys = Object.keys(input);
      if (keys.includes(LEGACY_BALANCER_KEY)) {
        if (keys.includes("quota_balancer")) throw new HandlerError("invalid_input", BALANCER_CONFLICT);
        const { [LEGACY_BALANCER_KEY]: quota_balancer, ...rest } = input as Record<string, unknown>;
        input = { ...rest, quota_balancer };
      }
      const hint = renamedHint(keys);
      if (hint !== "") throw new HandlerError("invalid_input", `settings_set does not take ${keys.filter((key) => renamedHint([key]) !== "").join(" or ")}${hint}`);
    }
    const values = validateInput<Partial<Record<SetName, unknown>>>("settings_set", settingsSetSchema, input, {
      repos: `${REPOS_SHAPE}; ${NOT_REPEATED}`,
    });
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
    const current = readSettings(this.store);
    const nextRepos = repos !== null && named.includes("repos") ? mergedRepos(repos, values.repos) : null;
    const areaChange = named.includes("session_areas") ? this.areaChange(values.session_areas) : null;
    let changed: SetName[] = [];
    try {
      this.store.transaction(() => {
        const inForce = readSettings(this.store);
        const given: Partial<Record<SettingName, unknown>> = {};
        for (const name of named) {
          if (name === "session_areas") continue;
          given[name] =
            name === "repos" ? nextRepos
            : name === "sync" ? changedSync(inForce.sync, validateSetting(name, values[name]))
            : name === "role_models" || name === "dashboard" ? mergedTable(inForce[name], values[name])
            : values[name];
        }
        // Written together, so settings checked with one another are judged by what the whole call leaves behind.
        const wrote: SetName[] = writeSettings(this.store, this.actor, given).filter((name) => name !== "host_roles" && name !== "wake_from");
        if (areaChange !== null && this.store.setSessionAreas(this.actor, areaChange.session, areaChange.areas)) wrote.push("session_areas");
        changed = named.filter((name) => wrote.includes(name));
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

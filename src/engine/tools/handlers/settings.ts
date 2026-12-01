// The project's settings through the record's tools: the planner reads them, applies the ones
// it recommends when a session starts with them empty, and changes one when the Human asks.
// The review mode is the exception: the planner sets it only to the Human's answer.
// The Human answers the planner's questions or edits .tmb/config.toml; both write the same settings.
import type { Action } from "../../gates/index.ts";
import { runningName } from "../../platform/index.ts";
import { detectBaseBranch } from "../../workspace/index.ts";
import { detectChecks } from "../../gates/index.ts";
import { inGitWorkTree, repoDirOf, scanRepos } from "../../workspace/index.ts";
import {
  AVAILABLE_REVIEW_MODES,
  chooseReviewMode,
  ISSUE_SYNC_MODES,
  labelListInForce,
  type LabelListInForce,
  readSettings,
  renamedHint,
  type RepoPolicies,
  reviewModeChanges,
  reviewModeOf,
  type Settings,
  SettingError,
  validateRepoName,
  validateSetting,
  WORKSPACE_REVIEW_MODE,
  writeRepos,
  writeSetting,
} from "../../workspace/index.ts";
import { workingRepos } from "../../workspace/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { RESOLUTION_STRATEGIES } from "../../graph/index.ts";
import { type OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";

/** The refusal when an unattended run would choose the review mode, which is the Human's alone. */
export const UNATTENDED_REVIEW_MODE =
  "the review mode is the Human's choice, and no one can answer in this run; the Human answers the planner's questions in a session they attend, or sets review_mode in .tmb/config.toml before the run";

/** The settings a project needs before work starts; empty until the planner or the Human's .tmb/config.toml sets them. */
export const PROJECT_SETTINGS = ["base_branch", "review_mode", "checks"] as const;
export type ProjectSetting = (typeof PROJECT_SETTINGS)[number];

/**
 * The project settings no one has set yet. In a workspace each repo keeps its own base branch and
 * checks in repos, so only the review mode can be empty.
 */
export function emptySettings(settings: Settings): ProjectSetting[] {
  if (settings.repos !== null) {
    // A repo with a mode of its own needs none from the workspace; the mode is empty while a repo tmb works in follows none.
    const working = workingRepos(settings.repos);
    const unchosen = working.length === 0 ? settings.review_mode === null : working.some((name) => reviewModeOf(settings, name) === null);
    return unchosen ? ["review_mode"] : [];
  }
  return PROJECT_SETTINGS.filter((name) => settings[name] === null);
}

/** What tmb finds in a repo: the base branch its own git points at and the checks its files suggest. */
export type DetectedRepo = { base_branch: string | null; checks: string[] };

/**
 * What tmb finds in the project, offered to the planner as a start for its recommendation. In a
 * workspace (a folder that is not a git work tree), each repo it holds, by name.
 */
export type Detected = { base_branch: string | null; review_modes: readonly string[]; checks: string[]; repos?: Record<string, DetectedRepo> };

export function detectedSettings(projectDir: string): Detected {
  const found = inGitWorkTree(projectDir) ? [] : scanRepos(projectDir);
  if (found.length > 0) {
    const repos: Record<string, DetectedRepo> = {};
    for (const name of found) {
      const dir = repoDirOf(projectDir, name);
      repos[name] = { base_branch: detectBaseBranch(dir), checks: detectChecks(dir) };
    }
    return { base_branch: null, review_modes: AVAILABLE_REVIEW_MODES, checks: [], repos };
  }
  return { base_branch: detectBaseBranch(projectDir), review_modes: AVAILABLE_REVIEW_MODES, checks: detectChecks(projectDir) };
}

// --- settings_get -------------------------------------------------------------------------

export const settingsGetSchema: InputSchema = { type: "object", properties: {}, required: [], additionalProperties: false };

/** The settings as stored, the empty ones, what tmb detects, and the label list in force, marked as tmb's default when unset. */
export type SettingsView = { settings: Settings; empty: ProjectSetting[]; detected: Detected; labels: LabelListInForce };

// --- settings_set -------------------------------------------------------------------------

export const settingsSetSchema: InputSchema = {
  type: "object",
  properties: {
    base_branch: { type: "string", description: "The branch pull requests merge into.", pattern: NOT_BLANK },
    review_mode: {
      type: "string",
      description: "Only the mode the Human chose when you asked them; never one you picked. agile: one review per feature branch. truest: a review of every task before its push.",
      enum: AVAILABLE_REVIEW_MODES,
    },
    checks: {
      type: "array",
      description: "The shell commands that must pass before a task closes, replacing the list; an empty list means none.",
      items: { type: "string", pattern: NOT_BLANK },
    },
    shared_folders: {
      type: "array",
      description:
        "The folders, as paths inside the repo, that every task worktree links from the main folder instead of installing them: the repo's dependency folders, named from its own toolchain. Replaces the list; an empty list means none.",
      items: { type: "string", pattern: NOT_BLANK },
    },
    graph_resolution: {
      type: "string",
      description:
        "How the code graph resolves its edges: type-based, by the language's own compiler or indexer (the default; tmb carries the TypeScript compiler), or name-based, by tmb's own rules. A language with no compiler or indexer is resolved name-based, and the graph's answer says so. In a workspace, the workspace's; a repo's own in repos.",
      enum: RESOLUTION_STRATEGIES,
    },
    issue_sync: {
      type: "string",
      description:
        "How much of the remote's issues is brought into the record: open, the issues open on the remote and their later closes (the default); all, open and closed; or off, nothing from the remote. Only the Human's answer.",
      enum: ISSUE_SYNC_MODES,
    },
    role_models: {
      type: "object",
      description:
        "Only the Human's answer: the model and effort each subagent role runs on, by role (worker, reviewer or a role the project created), with the names the host uses. " +
        "Replaces the stored pairs; a role left out runs on the model and effort its role header names. settings_questions offers the host's choices.",
      additionalProperties: {
        type: "object",
        properties: { model: { type: "string", pattern: NOT_BLANK }, effort: { type: "string", pattern: NOT_BLANK } },
        required: ["model"],
        additionalProperties: false,
      },
    },
    labels: {
      type: "object",
      description:
        "Only on the Human's word: the project's issue labels, replacing the list. groups maps each group's name to {at_most?: a positive integer, left out for any number; labels: {\"<group>/<value>\": description}}; " +
        "names are lower case with no spaces, and every label has a description. mapping, optional, maps a label the project already has to a label in the list. Unset, tmb's default list is in force.",
      additionalProperties: { type: "object" },
    },
    repos: {
      type: "object",
      description:
        "Only in a workspace of several repos: each named repo's policy, replacing that repo's; repos not named keep theirs. " +
        "base_branch is the branch its pull requests merge into, checks the commands its tasks run before they close, shared_folders the folders its task worktrees link from its main folder, review_mode its own review mode when the Human chose one, graph_resolution how its code graph resolves its links, exempt true for a repo tmb does no work in.",
      additionalProperties: {
        type: "object",
        properties: {
          base_branch: { type: "string", pattern: NOT_BLANK },
          checks: { type: "array", items: { type: "string", pattern: NOT_BLANK } },
          shared_folders: { type: "array", items: { type: "string", pattern: NOT_BLANK } },
          review_mode: {
            type: "string",
            description:
              "Only the mode the Human chose for this repo when you asked them; never one you picked. " +
              `${WORKSPACE_REVIEW_MODE} takes the repo's own mode away, so it follows the workspace's review_mode. Left out, the repo keeps the mode it has.`,
            enum: [...AVAILABLE_REVIEW_MODES, WORKSPACE_REVIEW_MODE],
          },
          graph_resolution: { type: "string", description: "How the repo's code graph resolves its edges; left out, it follows the workspace's graph_resolution.", enum: RESOLUTION_STRATEGIES },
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

type SetName = ProjectSetting | "shared_folders" | "graph_resolution" | "repos" | "issue_sync" | "role_models" | "labels";
const SET_NAMES: readonly SetName[] = [...PROJECT_SETTINGS, "shared_folders", "graph_resolution", "repos", "issue_sync", "role_models", "labels"];

export type SettingsSetResult = SettingsView & { changed: SetName[] };

/** The workspace's repos with the named ones' policies replaced; a repo must already be registered. */
function mergedRepos(current: RepoPolicies, value: unknown): RepoPolicies {
  // A repo's review mode is the Human's choice: left out, the repo keeps its own; the workspace word takes it away.
  const modes = new Map<string, unknown>();
  const rest: Record<string, unknown> = {};
  let given: RepoPolicies;
  try {
    for (const [raw, policy] of Object.entries(value as Record<string, Record<string, unknown>>)) {
      const { review_mode: mode, ...others } = policy;
      const name = validateRepoName(raw);
      modes.set(name, mode);
      rest[name] = mode === undefined || mode === WORKSPACE_REVIEW_MODE ? others : { ...others, review_mode: mode };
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
    const kept = current[name]!.review_mode;
    if (modes.get(name) === undefined && kept !== undefined) given[name] = { ...given[name]!, review_mode: kept };
  }
  return { ...current, ...given };
}

/**
 * The actions a settings_set call takes: the review mode, a project-wide one or a repo's, is its
 * own action; every other setting is settings.set. A malformed call takes settings.set, and its
 * input is refused after.
 */
export function settingsSetActions(input: unknown): readonly Action[] {
  if (typeof input !== "object" || input === null) return ["settings.set"];
  const actions = new Set<Action>();
  for (const [name, value] of Object.entries(input)) {
    if (value === undefined || name === "role") continue;
    if (name === "review_mode") actions.add("settings.review-mode");
    else if (name === "repos" && typeof value === "object" && value !== null) {
      for (const policy of Object.values(value)) {
        const fields = typeof policy === "object" && policy !== null ? Object.keys(policy) : ["?"];
        for (const field of fields) actions.add(field === "review_mode" ? "settings.review-mode" : "settings.set");
      }
    } else actions.add("settings.set");
  }
  return actions.size === 0 ? ["settings.set"] : [...actions];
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
    return { settings, empty: emptySettings(settings), detected: detectedSettings(this.context.projectDir), labels: labelListInForce(settings) };
  }

  set(input: unknown): SettingsSetResult {
    if (typeof input === "object" && input !== null && !Array.isArray(input)) {
      const hint = renamedHint(Object.keys(input));
      if (hint !== "") throw new HandlerError("invalid_input", `settings_set does not take graph_links${hint}`);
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
    // With no one to ask, no one chose: the planner never picks the review mode for the Human.
    if (this.context.unattended === true && named.includes("review_mode") && values.review_mode !== readSettings(this.store).review_mode) {
      throw new HandlerError(
        "refused",
        UNATTENDED_REVIEW_MODE,
      );
    }
    const nextRepos = repos !== null && named.includes("repos") ? mergedRepos(repos, values.repos) : null;
    if (this.context.unattended === true && nextRepos !== null && reviewModeChanges(repos, nextRepos).length > 0) {
      throw new HandlerError(
        "refused",
        `a repo's review mode is the Human's choice, and no one can answer in this run; the Human answers the planner's questions in a session they attend, or sets repos."<repo>".review_mode in .tmb/config.toml before the run`,
      );
    }
    const changed: SetName[] = [];
    try {
      this.store.transaction(() => {
        for (const name of named) {
          // The review mode is the Human's choice, which the planner passes on; the record says it came through the planner.
          const wrote =
            name === "review_mode"
              ? chooseReviewMode(this.store, this.actor, values[name], "planner")
              : name === "repos"
                ? writeRepos(this.store, this.actor, nextRepos, "planner")
                : writeSetting(this.store, this.actor, name, values[name]);
          if (wrote) changed.push(name);
        }
      });
    } catch (error) {
      if (error instanceof SettingError) throw new HandlerError("invalid_input", error.message);
      throw error;
    }
    return { ...this.get({}), changed };
  }
}

// The operations as the operation table and the command line call them.
export const settingsGet = (store: Store, actor: Actor, input: unknown, context: OperationContext): SettingsView => new SettingsService(store, actor, context).get(input);
export const settingsSet = (store: Store, actor: Actor, input: unknown, context: OperationContext): SettingsSetResult => new SettingsService(store, actor, context).set(input);

// What `tmb role start` runs: the role's own host, the prompt it opens with and the folder of its work, read from
// the record when it starts and not taken from whoever typed it (ADAPTERS.md, "A worker or reviewer on another host").
import { existsSync } from "node:fs";
import { effectivePermissions } from "../../gates/index.ts";
import { type HostCommand, interactiveCommandOf, isReviewerHost, type LocalSession, roleCommandOf, type RoleRun, SESSION_MODEL, subagentRolesOf } from "../../team/index.ts";
import { IN_PROGRESS, PLANNER_ROLE, REVIEWER, type Store, WORKER } from "../../record/index.ts";
import { hostNameOf, hostTakesServer, readSettings, SettingError, validateServerUrl } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";
import { PANEL_REVIEW, type ReviewStrategy } from "./common.ts";
import { endReplacedRuns, reviewFolderOn } from "./panel-review.ts";
import { reviewLine, featureNameInPrompt, takesReview } from "./review-brief.ts";
import { changesInForce } from "./roles.ts";
import { agentNameInPrompt, agentStartLine, localSessionPair, roleHostOf } from "./start-on.ts";
import { taskIdInPrompt, taskStartLine } from "./task-brief.ts";

/** A role to start: its name, what it is told, opening with its start line, and for the reviewer the review picked; `host`, when given, names the host for this start in place of `role_hosts`, and is required with a panel's review; `server`, `model` and `effort`, when given, run it on a local server for this start alone, winning over `role_models`. */
export type RoleStartRequest = { role: string; prompt: string; review?: ReviewStrategy | typeof PANEL_REVIEW; host?: string; server?: string; model?: string; effort?: string };
/** The local server and model a start runs on, when one is named by options or by `role_models`. */
export type LocalStart = { readonly server: string; readonly model: string; readonly effort?: string };
/** The host that runs the role, its own run of one prompt (or interactive session when `interactive` is true), the folder it runs in, and `local` when a local server serves its model. */
export type HostStartPlan = HostCommand & { host: string; folder: string; local?: LocalStart; interactive?: true };

const refused = (why: string): HandlerError => new HandlerError("refused", why);

/** The refusal of a prompt whose first line is not the role's start line: what it is, and the forms one takes. */
function notStartLine(role: string, prompt: string): HandlerError {
  const forms = `${taskStartLine("<id>")} for a worker, ${reviewLine("<name>")} for the reviewer, ${agentStartLine("<role>")} for a role the project created`;
  const own = role === WORKER ? `a worker starts with the line ${taskStartLine("<id>")}` : role === REVIEWER ? `the reviewer starts with the line ${reviewLine("<name>")}` : `the ${role} starts with the line ${agentStartLine(role)}`;
  return refused(`${own}, got ${JSON.stringify(prompt.split("\n", 1)[0])}. A start line is ${forms}; what a created role is to do follows it as further arguments`);
}

/** The folder of the work the prompt's start line names. Refuses a line that is not the role's, and work that takes no start now, which the started session could not claim. */
function folderOf(store: Store, projectDir: string, host: string, { role, prompt, review }: RoleStartRequest): string {
  if (role === WORKER) {
    const id = taskIdInPrompt(prompt);
    if (id === null || !prompt.startsWith(taskStartLine(""))) throw notStartLine(role, prompt);
    const task = store.getTask(id);
    if (task === null) throw refused(`no task ${id} is in this project's record`);
    if (task.state !== IN_PROGRESS || task.worktree === null) throw refused(`task ${id} is ${task.state}, so no worker starts on it; reopen it with task_start first`);
    if (!existsSync(task.worktree)) throw refused(`the worktree of task ${id}, ${task.worktree}, is gone; reopen the task with task_start, which makes it again`);
    return task.worktree;
  }
  if (role === REVIEWER) {
    const name = featureNameInPrompt(prompt);
    if (name === null || !prompt.startsWith(reviewLine(""))) throw notStartLine(role, prompt);
    const feature = store.findFeature(name);
    if (feature === null) throw refused(`no feature branch ${name} is in this project's record`);
    if (!takesReview(feature)) throw refused(`feature branch ${name} is ${feature.state}, so it takes no review`);
    const worktree = reviewFolderOn(store, projectDir, feature, host, review === PANEL_REVIEW);
    if (!existsSync(worktree)) throw refused(`feature branch ${name} has no review worktree yet; open its review first, with feature_brief and review, which makes it`);
    return worktree;
  }
  if (agentNameInPrompt(prompt) !== role) throw notStartLine(role, prompt);
  return projectDir;
}

function hostLabel(host: string): string {
  return hostNameOf(host) === host ? host : `${hostNameOf(host)} (${host})`;
}

/** Validates `--server`, `--model` and optional `--effort` options on `host`. */
function validateLocalOptions(host: string, server: string | undefined, model: string | undefined, effort: string | undefined): LocalStart {
  if (server === undefined || model === undefined) {
    throw refused(effort !== undefined ? "--effort needs --server <url> and --model <name>" : "--server <url> and --model <name> must be given together");
  }
  let validatedServer: string;
  try {
    validatedServer = validateServerUrl("--server", server);
  } catch (error) {
    if (error instanceof SettingError) throw refused(error.message);
    throw error;
  }
  const trimmedModel = model.trim();
  if (trimmedModel === "") throw refused("--model must be a non-empty model name");
  if (trimmedModel.toLowerCase() === SESSION_MODEL) throw refused(`--server cannot be used with the ${SESSION_MODEL} model`);
  const trimmedEffort = effort === undefined ? undefined : effort.trim();
  if (trimmedEffort === "") throw refused("--effort must be a non-empty effort");
  if (!hostTakesServer(host)) throw refused(`${hostLabel(host)} takes no local server`);
  return { server: validatedServer, model: trimmedModel, ...(trimmedEffort === undefined ? {} : { effort: trimmedEffort }) };
}

/** Resolves a local server pair from the start's options, else in a local planner session from the role's own `role_models` pair on that host when it names a server else `localSession`, else from `role_models`. Throws a refusal on invalid options or a host that takes no server. */
function localStartOf(host: string, role: string, request: RoleStartRequest, settings: ReturnType<typeof readSettings>, localSession?: LocalSession): LocalStart | undefined {
  const { server, model, effort } = request;
  if (server !== undefined || model !== undefined || effort !== undefined) {
    return validateLocalOptions(host, server, model, effort);
  }
  if (localSession !== undefined) {
    const pair = localSessionPair(settings.role_models, host, role, localSession);
    return validateLocalOptions(host, pair.server, pair.model, pair.effort);
  }
  const pair = settings.role_models?.[host]?.[role];
  if (pair?.server === undefined) return undefined;
  if (!hostTakesServer(host)) throw refused(`${hostLabel(host)} takes no local server`);
  return { server: pair.server, model: pair.model, ...(pair.effort === undefined ? {} : { effort: pair.effort }) };
}

/** How the planner starts interactively on a local model server. Throws a refusal naming what is missing or unsupported. */
function plannerStartPlan(store: Store, projectDir: string, request: RoleStartRequest): HostStartPlan {
  if (request.review !== undefined) throw refused(`only the reviewer takes a review, not the ${PLANNER_ROLE}`);
  if (request.host === undefined) throw refused(`the ${PLANNER_ROLE} needs --host <id>, --server <url> and --model <name>`);
  const { host } = request;
  roleHostOf(store, PLANNER_ROLE, host, "--host");
  if (isReviewerHost(store, host)) throw refused(`${hostLabel(host)} is set up as this project's reviewer, so it cannot start the ${PLANNER_ROLE}; start the ${PLANNER_ROLE} on another host`);
  if (!hostTakesServer(host)) throw refused(`${hostLabel(host)} takes no local server`);
  const interactive = interactiveCommandOf(host);
  if (interactive === null) throw refused(`${hostLabel(host)} cannot start an interactive local planner`);
  if (request.server === undefined && request.model === undefined && request.effort === undefined) {
    throw refused(`the ${PLANNER_ROLE} needs --server <url> and --model <name>`);
  }
  const local = validateLocalOptions(host, request.server, request.model, request.effort);
  const target: RoleRun = {
    name: PLANNER_ROLE,
    model: local.model,
    ...(local.effort === undefined ? {} : { effort: local.effort }),
    server: local.server,
    permissions: [...effectivePermissions(PLANNER_ROLE, changesInForce(store))],
  };
  return {
    host,
    ...interactive(target, request.prompt, projectDir, projectDir),
    folder: projectDir,
    local,
    interactive: true,
  };
}

/** How the role starts on the host the request names or role_hosts names. Throws a refusal naming what is missing. */
export function hostStartPlan(store: Store, projectDir: string, request: RoleStartRequest, localSession?: LocalSession): HostStartPlan {
  const { role, prompt, review } = request;
  if (role === PLANNER_ROLE) return plannerStartPlan(store, projectDir, request);
  if (review !== undefined && role !== REVIEWER) throw refused(`only the reviewer takes a review, not the ${role}`);
  const ofPanel = review === PANEL_REVIEW;
  if (ofPanel && request.host === undefined) throw refused(`--review ${PANEL_REVIEW} needs --host <id>, a host the panel names; feature_brief gives the whole command`);
  const settings = readSettings(store);
  const host = request.host ?? settings.role_hosts?.[role];
  if (host === undefined) throw refused(`role_hosts names no host for the ${role}, so it starts as the planner's own subagent; pass --host <id> to name one for this start`);
  roleHostOf(store, role, host, request.host !== undefined ? "--host" : undefined);
  const run = subagentRolesOf(store, host).find(({ name }) => name === role);
  if (run === undefined) throw refused(`this project has no role ${role}`);
  const local = localStartOf(host, role, request, settings, localSession);
  const folder = folderOf(store, projectDir, host, request);
  const { effort: _effort, ...withoutEffort } = run;
  const target: RoleRun =
    local === undefined
      ? run
      : { ...withoutEffort, model: local.model, ...(local.effort === undefined ? {} : { effort: local.effort }), server: local.server };
  return {
    host,
    ...roleCommandOf(host)!(target, review === undefined ? prompt : `${prompt}\n\nReview: ${review}.`, folder, projectDir),
    folder,
    ...(local === undefined ? {} : { local }),
  };
}

/** hostStartPlan for a start that is about to run: a reviewer's first ends the runs of its host it replaces in a panel review. */
export function beginHostStart(store: Store, projectDir: string, request: RoleStartRequest, localSession?: LocalSession): HostStartPlan {
  const plan = hostStartPlan(store, projectDir, request, localSession);
  if (request.role === REVIEWER) endReplacedRuns(store, projectDir, store.findFeature(featureNameInPrompt(request.prompt)!)!, plan.host);
  return plan;
}

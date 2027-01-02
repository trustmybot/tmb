// What `tmb role start` runs: the role's own host, the prompt it opens with and the folder of its work, read from
// the record when it starts and not taken from whoever typed it (ADAPTERS.md, "A worker or reviewer on another host").
import { existsSync } from "node:fs";
import { effectivePermissions, mayTake } from "../../gates/index.ts";
import { type CommandPair, commandPairOf, type HostCommand, interactiveCommandOf, isReviewerHost, type LocalSession, roleCommandOf, type RoleRun, SESSION_MODEL, startPair, subagentRolesOf } from "../../team/index.ts";
import { IN_PROGRESS, isConsultant, PLANNER_ROLE, REVIEWER, type RoleName, type StartOptions, type Store, WORKER } from "../../record/index.ts";
import { API_BILLING, OPENROUTER, type OpenRouterPin, openRouterModelRefusal, openRouterPinRefusal, effortInRange, effortsOf, familyOrderOf, hostNameOf, hostTakesApiKey, hostTakesServer, knownFamilyOf, readSettings, type RoleModel, SettingError, validateServerUrl, type ModelSource, modelRulesOf, variantEffortOf, withOwnEffort } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";
import { PANEL_REVIEW, type ReviewStrategy } from "./common.ts";
import { endReplacedRuns, reviewFolderOn } from "./panel-review.ts";
import { reviewLine, featureNameInPrompt, takesReview } from "./review-brief.ts";
import { changesInForce } from "./roles.ts";
import { agentNameInPrompt, agentStartLine, localSessionPair, roleHostOf } from "./start-on.ts";
import { taskIdInPrompt, taskStartLine } from "./task-brief.ts";

/** A role to start: its name, what it is told, opening with its start line, and for the reviewer the review picked; `host`, when given, names the host for this start in place of `role_hosts`, and is required with a panel's review; `model` and `effort`, when given, are its pair for this start alone, winning over `role_models`: on the local server `server` names, else the host's own; `billing` and `maxUsd`, when given, win over that pair's for this start alone, and so do `provider` and the pin it takes. */
export type RoleStartRequest = { role: string; prompt: string; review?: ReviewStrategy | typeof PANEL_REVIEW; host?: string; server?: string; model?: string; effort?: string; billing?: typeof API_BILLING; maxUsd?: number; provider?: typeof OPENROUTER } & OpenRouterPin;
/** The local server and model a start runs on, when one is named by options or by `role_models`. */
export type LocalStart = { readonly server: string; readonly model: string; readonly effort?: string };
/** The hosted model and effort one start was given in place of the role's own: the model as named, and the effort the host's command runs it at. */
export type AskedPair = { readonly model?: string; readonly effort?: string };
/** What a start on the user's own API key may spend, in US dollars, when neither the start nor its role's pair says. */
export const DEFAULT_MAX_USD = 5;
/** A start the user's own API key pays for, and the most it may spend; with `provider`, the key is the one for OpenRouter, which serves the model as pinned. */
export type ApiStart = { readonly maxUsd: number; readonly provider?: typeof OPENROUTER } & OpenRouterPin;
/** The host that runs the role, its own run of one prompt (or interactive session when `interactive` is true), the folder it runs in, `local` when a local server serves its model, `api` when the user's own API key pays for it, and `asked` when the start named a hosted model or effort, or has a pair of its own that no agent file holds. */
export type HostStartPlan = HostCommand & { host: string; folder: string; local?: LocalStart; asked?: AskedPair; api?: ApiStart; interactive?: true };
/** A plan with what its run keeps: `line`, what the session claims its run with, `options`, what a start that continues it needs, and `resumes`, the question this one goes on from. */
export type HostStart = HostStartPlan & { line: string; options: StartOptions & { readonly subscriptionAccount?: string }; resumes?: string };

const refused = (why: string): HandlerError => new HandlerError("refused", why);

/** Refuses a start made inside a session of `role` on `host` when that role does not start tasks: a role never starts its own reviewer. */
export function requireStartsRoles(store: Store, role: RoleName, host: string): void {
  if (mayTake({ kind: "agent", role, host }, "task.start", changesInForce(store)) && !isConsultant(store, role)) return;
  throw refused(`this command runs in a ${role}'s session, and starting a role takes the permission task.start, which the ${role} does not hold: the planner starts roles, so end with what you need started in your report`);
}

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

/** An option such as `--model` as given, with no space around it; undefined when the start names none. Throws a refusal for a blank one. */
function namedOption(option: string, what: string, value: string | undefined): string | undefined {
  const named = value?.trim();
  if (named === "") throw refused(`${option} must be a non-empty ${what}`);
  return named;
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
  const trimmedModel = namedOption("--model", "model name", model)!;
  if (trimmedModel.toLowerCase() === SESSION_MODEL) throw refused(`--server cannot be used with the ${SESSION_MODEL} model`);
  const trimmedEffort = namedOption("--effort", "effort", effort);
  if (!hostTakesServer(host)) throw refused(`${hostLabel(host)} takes no local server`);
  return { server: validatedServer, model: trimmedModel, ...(trimmedEffort === undefined ? {} : { effort: trimmedEffort }) };
}

/**
 * The local server and model a start runs on: the ones its options name, else the role's local `role_models` pair on that
 * host, or in a local planner session `localSession` when it has neither a local pair nor a range, which holds hosted models alone.
 * Throws a refusal on invalid options, a host that takes no server, or a hosted override of the planner's local pair.
 */
function localStartOf(host: string, role: string, { server, model, effort }: RoleStartRequest, settings: ReturnType<typeof readSettings>, localSession?: LocalSession): LocalStart | undefined {
  if (settings.role_models?.[host]?.[role]?.range !== undefined) return undefined;
  if (server !== undefined) return validateLocalOptions(host, server, model, effort);
  if (model !== undefined) {
    if (localSession === undefined) return undefined;
    throw refused(`--model ${JSON.stringify(model)} names a hosted model, and a role started in a local planner session runs on that session's server; pass --server <url> with it, or leave --model out`);
  }
  const pair = localSession === undefined ? settings.role_models?.[host]?.[role] : localSessionPair(settings.role_models, host, role, localSession);
  return pair?.server === undefined ? undefined : validateLocalOptions(host, pair.server, pair.model, effort ?? pair.effort);
}

/**
 * Refuses a `--model` that is the one a local server serves the role on any host, or serves the local planner session the start is
 * made in: no hosted run may take its name to a vendor. A name that the role's own pair on `host` gives a hosted model is that model's.
 */
function refuseLocalModel(role: string, host: string, { model }: RoleStartRequest, models: ReturnType<typeof readSettings>["role_models"], localSession?: LocalSession): void {
  const named = model?.trim().toLowerCase();
  if (named === undefined) return;
  if (localSession?.model.toLowerCase() === named) {
    throw refused(`--model ${JSON.stringify(model)} names this session's model on the local server ${localSession.server}, and this start runs on a hosted model; name another model, or leave --model out`);
  }
  const own = models?.[host]?.[role];
  if (own !== undefined && own.server === undefined && own.model.toLowerCase() === named) return;
  for (const [at, roles] of Object.entries(models ?? {})) {
    const pair = roles[role];
    if (pair?.server === undefined || pair.model.toLowerCase() !== named) continue;
    throw refused(`--model ${JSON.stringify(model)} names the ${role}'s model on the local server ${pair.server}, and this start runs on a hosted model; add --server ${pair.server}${at === host ? "" : ` and --host ${at}`}, or leave --model out`);
  }
}

/**
 * Refuses a start the API bills on `model`, the role's `stored` one, when the host's ordinary starts use another provider, the API's
 * catalog leaves it out and its family is not one of the host's own vendor. A model of the vendor's may be newer than what tmb reads, so the API answers for it.
 */
function refuseOffApi(host: string, role: string, stored: RoleModel, model: string, source: ModelSource): void {
  const { knownModels, modelProvider, modelCatalog } = modelRulesOf(host);
  const { billing: _billing, ...ordinary } = source;
  const provider = modelProvider?.(ordinary);
  const apiProvider = modelProvider?.(source);
  const vendorFamiliesOf = (id: string) => familyOrderOf(knownFamilyOf(id) ?? "");
  const families = vendorFamiliesOf(model);
  const isOwnVendors = families !== undefined && knownModels?.some((known) => vendorFamiliesOf(known) === families);
  if (provider === apiProvider || isOwnVendors || modelCatalog?.(source)?.models.some(({ id }) => id === model)) return;
  const step = stored.billing === undefined ? `leave out --billing ${API_BILLING}` : "change the role's model or billing in role_models";
  throw refused(`the ${role}'s model "${stored.model}" is on the provider "${provider}", and as far as tmb can tell "${apiProvider}", which ${hostNameOf(host)}'s API billing uses, does not serve it; name another model with --model, or ${step}`);
}

/** The role's run on a hosted model. A stored pair that names a server describes a model of that server alone, and one on the session's model no effort of its own, so neither gives this start its model or its effort. */
function hostedRun(host: string, run: RoleRun, request: RoleStartRequest, preference: RoleModel | undefined, source: ModelSource): RoleRun {
  const replacesLocal = preference?.server !== undefined;
  const stored = replacesLocal || preference?.model === SESSION_MODEL ? undefined : preference;
  const override = namedOption("--model", "model name", request.model);
  const effortOverride = namedOption("--effort", "effort", request.effort);
  if (override?.toLowerCase() === SESSION_MODEL) throw refused(`--model names a model, not ${SESSION_MODEL}: this start runs in a session of its own`);
  if (stored === undefined && override === undefined && effortOverride === undefined) return run;
  const model = override ?? stored?.model ?? run.model;
  if (model === undefined || model === SESSION_MODEL) {
    if (effortOverride !== undefined) throw refused(`the ${run.name} names no model on ${hostLabel(host)}, so it takes no effort there; name one with --model`);
    return run;
  }
  const variant = override === undefined ? undefined : variantEffortOf(host, override) ??
    commandPairOf(host, { name: run.name, model: override, resolvedModel: true }).effort;
  // A model named in place of a local pair replaces it whole, so no effort comes with it. One named in a range takes the nearest effort it is allowed.
  const inherited = stored === undefined ? (replacesLocal && override !== undefined ? undefined : run.effort)
    : stored.range !== undefined && override !== undefined ? effortInRange(stored.range, override, withOwnEffort(host, stored).effort) : stored.effort;
  const effort = effortOverride ?? variant ?? inherited;
  const efforts = effortsOf(host);
  if ((effortOverride !== undefined || stored?.range !== undefined) && effort !== undefined && efforts !== null && !efforts.includes(effort)) {
    throw refused(`${hostLabel(host)} does not take the effort ${JSON.stringify(effort)}; it takes ${efforts.join(", ")}`);
  }
  const selection = { model, ...(effort === undefined ? {} : { effort }) };
  const resolved = override === undefined && stored === undefined ? { pair: selection } : startPair(host, run.name, stored, selection, source, effortOverride !== undefined);
  if ("error" in resolved) throw refused(resolved.error);
  if (source.billing === API_BILLING && stored !== undefined && (override === undefined || override.toLowerCase() === stored.model.toLowerCase())) {
    refuseOffApi(host, run.name, stored, resolved.pair.model, source);
  }
  const { effort: _effort, ...withoutEffort } = run;
  const target: RoleRun = { ...withoutEffort, ...resolved.pair, ...(override === undefined && stored === undefined ? {} : { resolvedModel: true }), ...(stored?.range === undefined ? {} : { inRange: true }) };
  const pair = commandPairOf(host, target, resolved.pair);
  // An effort named for this start is run or refused; a stored one gives way to the effort the model's own ID names.
  const wanted = effortOverride === undefined ? target.effort : effort;
  if ((target.resolvedModel && pair.model !== target.model) || (wanted !== undefined && pair.effort !== wanted)) {
    const reason = pair.model === target.model && pair.effort !== undefined ? `it would run at "${pair.effort}"` : "choose a pair the host supports";
    throw refused(`${hostLabel(host)} does not run "${target.model}" at the effort "${wanted ?? "default"}"; ${reason}`);
  }
  return target;
}

/** The role's run on OpenRouter, whose model is passed on as written. Any other stored pair names a model of another provider, so neither its model nor its effort counts. */
function openRouterRun(host: string, run: RoleRun, request: RoleStartRequest, stored: RoleModel | undefined): RoleRun {
  const own = stored?.provider === undefined ? undefined : stored;
  const model = namedOption("--model", "model name", request.model) ?? own?.model;
  if (model === undefined) throw refused(`the ${run.name} names no model on OpenRouter; name one with --model <maker/model>`);
  const noModel = openRouterModelRefusal(model);
  if (noModel !== null) throw refused(noModel);
  const asked = namedOption("--effort", "effort", request.effort);
  const efforts = effortsOf(host);
  if (asked !== undefined && efforts !== null && !efforts.includes(asked)) throw refused(`${hostLabel(host)} does not take the effort ${JSON.stringify(asked)}; it takes ${efforts.join(", ")}`);
  const effort = asked ?? own?.effort;
  const { effort: _effort, ...withoutPair } = run;
  return { ...withoutPair, model, resolvedModel: true, ...(effort === undefined ? {} : { effort }) };
}

/** What a start on OpenRouter says of it: the request's own words, else those of a pair stored for OpenRouter. Throws a refusal on a pin with no provider, or one the host cannot send. */
function openRouterStartOf(host: string, request: RoleStartRequest, stored: RoleModel | undefined): Omit<ApiStart, "maxUsd"> {
  const provider = request.provider ?? stored?.provider;
  if (provider === undefined) {
    if (request.servedBy !== undefined || request.quantization !== undefined) throw refused(`--served-by and --quantization need --provider ${OPENROUTER}: they choose who serves the model there`);
    return {};
  }
  const servedBy = namedOption("--served-by", "company", request.servedBy) ?? stored?.served_by;
  const quantization = namedOption("--quantization", "quantization", request.quantization) ?? stored?.quantization;
  const pin: OpenRouterPin = { ...(servedBy === undefined ? {} : { servedBy }), ...(quantization === undefined ? {} : { quantization }) };
  const noPin = openRouterPinRefusal(host, pin);
  if (noPin !== null) throw refused(noPin);
  return { provider, ...pin };
}

/**
 * How the user's own API key pays for a start: as its options say, else as the role's stored pair on the host does. Undefined
 * for a start that is paid as its host is, as one on a local server always is. Throws a refusal on options that do not fit.
 */
function apiStartOf(host: string, request: RoleStartRequest, stored: RoleModel | undefined, localSession?: LocalSession): ApiStart | undefined {
  const { server, maxUsd, provider } = request;
  const billing = request.billing ?? (provider === undefined ? undefined : API_BILLING);
  const flag = provider === undefined ? `--billing ${API_BILLING}` : `--provider ${provider}`;
  if (billing !== undefined && server !== undefined) throw refused(`${flag} and --server do not go together: a local server takes no key`);
  // A range names hosted models, so its role never runs on the session's server.
  const onSessionServer = localSession !== undefined && stored?.range === undefined;
  if (billing !== undefined && onSessionServer) throw refused(`a role started in a local planner session runs on that session's server, so ${flag} does not go with it`);
  const onApi = billing !== undefined || (server === undefined && !onSessionServer && stored?.billing !== undefined);
  if (!onApi) {
    if (maxUsd !== undefined) throw refused(`--max-usd needs --billing ${API_BILLING}: it limits what a start may spend on the API`);
    openRouterStartOf(host, request, undefined);
    return undefined;
  }
  if (!hostTakesApiKey(host)) throw refused(`${hostLabel(host)} takes no API key from tmb yet, so no role starts there with ${flag}`);
  if (maxUsd !== undefined && !(Number.isFinite(maxUsd) && maxUsd > 0)) throw refused("--max-usd must be a positive number of US dollars");
  return { maxUsd: maxUsd ?? stored?.max_usd ?? DEFAULT_MAX_USD, ...openRouterStartOf(host, request, stored) };
}

/** The model and effort that `host`'s command names for `run`. */
function pairOfRun(host: string, run: RoleRun): CommandPair {
  const { model, effort } = run;
  return commandPairOf(host, run, model === undefined || model === SESSION_MODEL ? {} : { model, ...(effort === undefined ? {} : { effort }) });
}

/** The pair that a hosted start of `request` on `host` runs on now, for work in `folder`; undefined when it is refused, or runs on a local server. */
export function hostedPairOf(store: Store, projectDir: string, folder: string, host: string, request: RoleStartRequest): CommandPair | undefined {
  const settings = readSettings(store);
  const stored = settings.role_models?.[host]?.[request.role];
  const run = subagentRolesOf(store, host).find(({ name }) => name === request.role);
  if (run === undefined) return undefined;
  try {
    const api = apiStartOf(host, request, stored);
    if (api === undefined && localStartOf(host, request.role, request, settings) !== undefined) return undefined;
    if (api?.provider !== undefined) return pairOfRun(host, openRouterRun(host, run, request, stored));
    refuseLocalModel(request.role, host, request, settings.role_models);
    return pairOfRun(host, hostedRun(host, run, request, stored, { projectDir, folder, ...(api === undefined ? {} : { billing: API_BILLING }) }));
  } catch (error) {
    if (error instanceof HandlerError) return undefined;
    throw error;
  }
}

/** How the planner starts interactively on a local model server. Throws a refusal naming what is missing or unsupported. */
function plannerStartPlan(store: Store, projectDir: string, request: RoleStartRequest): HostStart {
  if (request.review !== undefined) throw refused(`only the reviewer takes a review, not the ${PLANNER_ROLE}`);
  if (request.billing !== undefined || request.maxUsd !== undefined) throw refused(`the ${PLANNER_ROLE} starts on a local model server alone, so it takes no --billing and no --max-usd`);
  if (request.provider !== undefined || request.servedBy !== undefined || request.quantization !== undefined) throw refused(`the ${PLANNER_ROLE} starts on a local model server alone, so it takes no --provider, no --served-by and no --quantization`);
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
    line: request.prompt,
    options: {},
    local,
    interactive: true,
  };
}

/** How the role starts on the host the request names or role_hosts names, with what its run keeps. Throws a refusal naming what is missing. */
export function hostStartToRun(store: Store, projectDir: string, request: RoleStartRequest, localSession?: LocalSession): HostStart {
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
  const stored = settings.role_models?.[host]?.[role];
  if (stored?.range !== undefined) {
    if (request.server !== undefined) throw refused(`the ${role} has a range of hosted models, so it takes no --server`);
    if (request.provider !== undefined) throw refused(`the ${role} has a range of its host's own models, so it takes no --provider`);
    if (request.billing !== undefined && request.billing !== stored.billing) throw refused("a start within the role's range must use its configured billing");
    if (request.maxUsd !== undefined && request.maxUsd > (stored.max_usd ?? DEFAULT_MAX_USD)) throw refused("a start within the role's range cannot raise the role's spending limit");
  }
  const api = apiStartOf(host, request, stored, localSession);
  const local = api === undefined ? localStartOf(host, role, request, settings, localSession) : undefined;
  if (local === undefined && api?.provider === undefined) refuseLocalModel(role, host, request, settings.role_models, localSession);
  const folder = folderOf(store, projectDir, host, request);
  const { effort: _effort, ...withoutEffort } = run;
  const target = api?.provider !== undefined ? openRouterRun(host, run, request, stored) : local === undefined
    ? hostedRun(host, run, request, stored, { projectDir, folder, ...(api === undefined ? {} : { billing: API_BILLING }) })
    : { ...withoutEffort, model: local.model, ...(local.effort === undefined ? {} : { effort: local.effort }), server: local.server };
  const paid: RoleRun = api === undefined ? target : { ...target, billing: API_BILLING, ...api };
  const pair = pairOfRun(host, paid);
  const ordinaryModel = commandPairOf(host, run, run.model === undefined ? {} : { model: run.model }).model;
  const namesSelectedModel = request.model !== undefined || api !== undefined || stored?.range !== undefined ||
    (stored !== undefined && (pair.model !== ordinaryModel || modelRulesOf(host).needsCommandForModel?.(stored) === true));
  const told = local !== undefined ? undefined : namesSelectedModel ? pair :
    request.effort !== undefined && pair.effort !== undefined ? { effort: pair.effort } : undefined;
  const options: StartOptions = {
    ...(local ?? pair),
    ...(api === undefined ? {} : { billing: API_BILLING, ...api }),
    ...(review === undefined ? {} : { review }),
  };
  return {
    host,
    ...roleCommandOf(host)!(paid, review === undefined ? prompt : `${prompt}\n\nReview: ${review}.`, folder, projectDir),
    folder,
    line: prompt,
    options,
    ...(local === undefined ? {} : { local }),
    ...(told === undefined ? {} : { asked: told }),
    ...(api === undefined ? {} : { api }),
  };
}

/** hostStartToRun without what the run keeps. */
export function hostStartPlan(store: Store, projectDir: string, request: RoleStartRequest, localSession?: LocalSession): HostStartPlan {
  const { line: _line, options: _options, ...plan } = hostStartToRun(store, projectDir, request, localSession);
  return plan;
}

/** hostStartPlan for a start that is about to run: a reviewer's first ends the runs of its host it replaces in a panel review. */
export function beginHostStart(store: Store, projectDir: string, request: RoleStartRequest, localSession?: LocalSession): HostStartPlan {
  const plan = hostStartPlan(store, projectDir, request, localSession);
  if (request.role === REVIEWER) endReplacedRuns(store, projectDir, store.findFeature(featureNameInPrompt(request.prompt)!)!, plan.host);
  return plan;
}

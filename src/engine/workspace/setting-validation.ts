// Checks each setting's value before it is stored, and refuses a role model for a role that runs no
// subagent: every refusal is a SettingError that says what failed.
import { RESOLUTION_STRATEGIES, type ResolutionStrategy } from "../graph/index.ts";
import { HUMAN_ROLE, isRoleName, isShippedRole, type Store } from "../record/index.ts";
import { hasKeyShape, withoutKeys } from "../platform/index.ts";
import { HOST_BILLING_KEY, renamedHint } from "./setting-renames.ts";
import { hostTakesApiKey, hostTakesServer } from "./host-models.ts";
import { openRouterModelRefusal, openRouterPinRefusal } from "./openrouter.ts";
import { THEME_SETTING_NAMES, THEME_SETTINGS } from "../../theme-settings.ts";
import { type Account, ACCOUNT_PATTERN, API_BILLING, OPENROUTER, type DashboardSettings, HOST_ROLES, type HostRole, type HostRoles, type RoleHosts, ISSUE_REMOTE_PATTERN, PR_MERGERS, type PrMerger, type PrTests, PR_TESTS_PARTS, FILES_IN_RETRY, type TestSuite, type LabelGroup, type LabelList, REPO_DEFAULTS_KEY, REPO_POLICY_FIELDS, type RepoPolicies, type RepoPolicy, type HostRoleModels, type RoleModel, type RoleModelPair, type RoleModelRange, type RoleModels, type IssueFields, type IssueTypes, REQUIRED_KEYS, REQUIRED_NAME_LISTS, type RequiredMetadata, SESSION_MODEL, FROM_REMOTE, type FromRemote, SETTING_NAMES, type SettingName, type Settings, type SettingValues, TMB_FILES_VALUES, type TmbFiles, isSyncList, SYNC_KINDS, SYNC_OWN_VALUES, SYNC_VALUES, type SyncKind, type SyncSettings } from "./setting-types.ts";
import { settledSync, syncOverridden } from "./sync-preset.ts";
import { EFFORT_ORDER, familyOrderOf, inRange, isRoleModelFamily, orderedFamilies, rangeText, unknownFamilyRefusal, withOwnEffort } from "./role-model-preferences.ts";
import { tomlComments } from "./toml.ts";

/** A host's id as role_models names it: the adapter's, in lowercase letters, digits and -. */
const HOST_ID = /^[a-z0-9][a-z0-9-]*$/;

/** How a refusal ends whose value or name may be a key pasted by mistake, so it is left out (trustmybot/tmb#838). */
export const NOT_REPEATED = "what was given is not repeated here, as it may be a key pasted by mistake, and tmb takes no key";

/** Where a key goes instead of a setting, as a refusal says it. */
export const KEY_BELONGS = "a key belongs in the operating system's credential store or an environment variable";

/** What `repos` must be, as a refusal of a value that is no object says it. */
export const REPOS_SHAPE = "repos must be an object of each repo's policy, {<repo>: {...}}";

export class SettingError extends Error {
  override name = "SettingError";
  /**
   * The key the refused value sits at, from the setting's name down, such as
   * ["repos", "apps/web", "checks"]; null when the check names none, and the setting is the key.
   */
  readonly keyPath: readonly string[] | null;

  constructor(message: string, keyPath: readonly string[] | null = null) {
    // A refused value or name of any setting may be a key pasted by mistake (trustmybot/tmb#1059).
    super(withoutKeys(message));
    this.keyPath = keyPath;
  }
}

/** The fields a role's pair takes in role_models. */
const ROLE_MODEL_FIELDS = ["model", "effort", "server", "billing", "max_usd", "provider", "served_by", "quantization", "range"] as const satisfies readonly (keyof RoleModel)[];

/** `keyPath` as a refusal shows it: a host's name under host_billing may be a key of no known shape, so it is left out. */
export function shownKeyPath(keyPath: readonly string[]): readonly string[] {
  const at = keyPath[0] === "repos" ? 2 : keyPath[0] === REPO_DEFAULTS_KEY ? 1 : 0;
  return keyPath[at] === HOST_BILLING_KEY ? keyPath.slice(0, at + 1) : keyPath;
}

/** What sits at `keyPath`, in a refusal's words. */
function placeOf(keyPath: readonly string[]): string {
  const field = keyPath.at(-1);
  // role_models.<host>.<role>.model, or role_models.<role>.model in an old file.
  if (keyPath[0] === "role_models" && (keyPath.length === 3 || keyPath.length === 4) && ROLE_MODEL_FIELDS.some((each) => each === field)) return `the role ${keyPath.at(-2)}'s ${field}`;
  return shownKeyPath(keyPath).join(".");
}

/**
 * The refusal of the first name or text at any depth of `value` with the shape of a key, or null when
 * none has it. `keyPath` is where `value` sits, from the setting's name down; empty for a table of settings.
 * Every value on its way into a setting passes here before any other check (trustmybot/tmb#1059).
 */
export function keyShapeRefusal(value: unknown, keyPath: readonly string[] = []): SettingError | null {
  const refusal = (what: string, at: readonly string[]) => new SettingError(`${what} has the shape of a key; ${KEY_BELONGS}; ${NOT_REPEATED}`, at.length === 0 ? null : at);
  if (typeof value === "string") return hasKeyShape(value) ? refusal(keyPath.length === 0 ? "a value" : placeOf(keyPath), keyPath) : null;
  if (typeof value !== "object" || value === null) return null;
  for (const [name, inner] of Object.entries(value)) {
    // A list's item is named by its list.
    if (!Array.isArray(value) && hasKeyShape(name)) return refusal(keyPath.length === 0 ? "a setting's name" : `a name in ${placeOf(keyPath)}`, [...keyPath, name]);
    const found = keyShapeRefusal(inner, Array.isArray(value) ? keyPath : [...keyPath, name]);
    if (found !== null) return found;
  }
  return null;
}

/**
 * The lines of the comments in a config file's text that hold the shape of a key, a private key by the line of
 * its header. A comment is no setting, so it stops no read: `tmb doctor` warns of it.
 */
export function keyCommentLines(text: string): number[] {
  const comments = tomlComments(text);
  return comments
    .filter((comment, index) => {
      if (hasKeyShape(comment.text)) return true;
      if (!comment.text.includes("PRIVATE KEY-----")) return false;
      // The header, the two lines an encrypted key has and an empty one, then the key's first line.
      const next = comments.slice(index + 1, index + 5).filter((each) => !hasKeyShape(each.text));
      return hasKeyShape([comment, ...next].map((each) => each.text).join("\n"));
    })
    .map((comment) => comment.line);
}

/** Runs `check`, naming `keyPath` on a SettingError it throws that names no key of its own. */
function atKey<T>(keyPath: readonly string[], check: () => T): T {
  try {
    return check();
  } catch (error) {
    if (error instanceof SettingError && error.keyPath === null) throw new SettingError(error.message, keyPath);
    throw error;
  }
}

function nonEmptyText(name: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new SettingError(`${name} must be a non-empty text, got ${JSON.stringify(value)}`);
  return value.trim();
}

/**
 * Checks a resolution strategy for the code graph's edges (trustmybot/tmb#311). While code-graph is not
 * loaded its list is undefined, so any text is taken as written: tmb must still start to say why it
 * did not load. Throws SettingError.
 */
function resolutionStrategy(value: unknown): ResolutionStrategy {
  if (RESOLUTION_STRATEGIES === undefined) {
    if (typeof value !== "string") throw new SettingError(`graph resolution must be a text, got ${JSON.stringify(value)}`);
    return value as ResolutionStrategy;
  }
  if (!RESOLUTION_STRATEGIES.includes(value as ResolutionStrategy)) throw new SettingError(`graph resolution must be ${RESOLUTION_STRATEGIES.join(" or ")}, got ${JSON.stringify(value)}`);
  return value as ResolutionStrategy;
}

/** Checks one GitHub login of the named setting. Throws SettingError. */
function login(name: "account" | "wake_from", value: unknown): string {
  if (typeof value !== "string" || !new RegExp(ACCOUNT_PATTERN).test(value)) {
    throw new SettingError(`${name} must be a GitHub login: letters, digits and hyphens, up to 39, not starting with a hyphen (${ACCOUNT_PATTERN}), got ${JSON.stringify(value)}`);
  }
  return value;
}

/** Checks the account setting: a login, or a list of them, as the list of logins, each kept once whatever its case. Throws SettingError. */
function account(value: unknown): Account {
  if (!Array.isArray(value)) return [login("account", value)];
  if (value.length === 0) throw new SettingError("account must be a GitHub login or a list of at least one, got []");
  return loginList("account", value);
}

/** Checks the wake_from setting: a list of logins, empty for nobody. Throws SettingError. */
function wakeFrom(value: unknown): string[] {
  if (!Array.isArray(value)) throw new SettingError(`wake_from must be a list of GitHub logins, got ${JSON.stringify(value)}`);
  return loginList("wake_from", value);
}

/** Checks each login of the named setting's list and keeps each once whatever its case. Throws SettingError. */
function loginList(name: "account" | "wake_from", value: readonly unknown[]): string[] {
  const logins = value.map((each) => login(name, each));
  return logins.filter((each, at) => logins.findIndex((other) => other.toLowerCase() === each.toLowerCase()) === at);
}

/** Checks where issues come from: a git remote's name, such as upstream, or an owner/name. Throws SettingError. */
function issueRemote(value: unknown): string {
  if (typeof value !== "string" || !new RegExp(ISSUE_REMOTE_PATTERN).test(value)) {
    throw new SettingError(`issue remote must be a git remote's name, such as upstream, or an owner/name, such as octo/shop (${ISSUE_REMOTE_PATTERN}), got ${JSON.stringify(value)}`);
  }
  return value;
}

/** Checks one host role. Throws SettingError. */
export function validateHostRole(value: unknown): HostRole {
  if (!HOST_ROLES.includes(value as HostRole)) throw new SettingError(`a host's role must be ${HOST_ROLES.join(" or ")}, got ${JSON.stringify(value)}`);
  return value as HostRole;
}

function hostRoles(value: unknown): HostRoles {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new SettingError(`host roles must map each host to its role, got ${JSON.stringify(value)}`);
  const roles: HostRoles = {};
  for (const host of Object.keys(value).sort()) {
    atKey(["host_roles", host], () => {
      roles[nonEmptyText("a host", host)] = validateHostRole((value as Record<string, unknown>)[host]);
    });
  }
  return roles;
}

/** Checks the host of each role: a role's name and a host's id. Throws SettingError. */
function roleHosts(value: unknown): RoleHosts {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new SettingError(`role hosts must map each role to its host, got ${JSON.stringify(value)}`);
  const hosts: RoleHosts = {};
  for (const role of Object.keys(value).sort()) {
    atKey(["role_hosts", role], () => {
      if (!isRoleName(role)) throw new SettingError(`a role is named in lowercase letters, digits and -, got ${JSON.stringify(role)}`);
      hosts[role] = nonEmptyText(`the role ${role}'s host`, (value as Record<string, unknown>)[role]);
    });
  }
  return hosts;
}

/** Why `host` does not run `role`, or null when it may: only a host set up in the project does. */
export function roleHostRefusal(role: string, host: string, setUp: readonly string[]): string | null {
  if (setUp.includes(host)) return null;
  return `the role ${role}'s host must be a host set up in the project${setUp.length === 0 ? ", and none is" : `, ${setUp.join(" or ")}`}, got ${JSON.stringify(host)}`;
}

/** The role hosts without each entry in force (`before`) of a role that no longer exists, as withoutStalePairs does for the models. */
export function withoutStaleHosts(store: Store, before: RoleHosts | null, hosts: RoleHosts): RoleHosts {
  const created = new Set(store.listRoles().map((role) => role.name));
  return Object.fromEntries(Object.entries(hosts).filter(([role, host]) => takesRoleModel(role, created) || before?.[role] !== host));
}

/** Why `hosts` cannot be stored, or null when it can: each role runs as a subagent, and each host is set up in the project. */
export function roleHostsRefusal(store: Store, hosts: RoleHosts, setUp: readonly string[]): string | null {
  const created = new Set(store.listRoles().map((role) => role.name));
  const others = Object.keys(hosts).filter((role) => !takesRoleModel(role, created));
  if (others.length > 0) return `a host is set for the worker, the reviewer or a role the project created, not ${others.join(", ")}${createdRolesNote(created)}`;
  for (const [role, host] of Object.entries(hosts)) {
    const refusal = roleHostRefusal(role, host, setUp);
    if (refusal !== null) return refusal;
  }
  return null;
}

/** The project's own roles, for the end of a refusal; empty when it has none. */
const createdRolesNote = (created: ReadonlySet<string>): string => (created.size === 0 ? "" : `; the project's roles are ${[...created].join(", ")}`);

function checkList(value: unknown): string[] {
  if (!Array.isArray(value)) throw new SettingError(`checks must be a list of commands, got ${JSON.stringify(value)}`);
  return value.map((check) => nonEmptyText("each check", check));
}

/**
 * Checks the shared folders: each a folder's path inside the repo, relative, with forward slashes,
 * named once. Throws SettingError.
 */
function folderList(value: unknown): string[] {
  if (!Array.isArray(value)) throw new SettingError(`shared folders must be a list of folders inside the repo, got ${JSON.stringify(value)}`);
  const folders = value.map((folder) => {
    const name = nonEmptyText("each shared folder", folder).replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
    const parts = name.split("/");
    if (name.startsWith("/") || /^[A-Za-z]:/.test(name) || parts.some((part) => part === "" || part === "." || part === "..") || name === ".git" || name.startsWith(".git/")) {
      throw new SettingError(`a shared folder is named by its path inside the repo, such as node_modules or apps/web/.venv, got ${JSON.stringify(folder)}`);
    }
    return name;
  });
  return [...new Set(folders)];
}

/** Checks a repo's name: a path inside the workspace, relative, with forward slashes. Throws SettingError. */
export function validateRepoName(value: unknown): string {
  const name = nonEmptyText("a repo's name", value).replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = name.split("/");
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name) || parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new SettingError(`a repo is named by its path inside the workspace, such as tmb or apps/web, got ${JSON.stringify(value)}`);
  }
  return name;
}

/**
 * Checks a local server's base address: http or https, with no user, password, query or hash,
 * stored without a trailing `/`. Throws SettingError.
 */
export function validateServerUrl(what: string, value: unknown): string {
  const raw = nonEmptyText(what, value);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SettingError(`${what} must be an http or https address, such as http://127.0.0.1:11434, got ${JSON.stringify(value)}`);
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.hostname === "") {
    throw new SettingError(`${what} must be an http or https address, such as http://127.0.0.1:11434, got ${JSON.stringify(value)}`);
  }
  if (url.username !== "" || url.password !== "") {
    throw new SettingError(`${what} must not hold a user or password; ${KEY_BELONGS}; ${NOT_REPEATED}`);
  }
  if (url.search !== "" || url.hash !== "" || raw.includes("?") || raw.includes("#")) {
    throw new SettingError(`${what} must be a base address with no query or hash, such as http://127.0.0.1:11434, got ${JSON.stringify(value)}`);
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** Checks what a pair says of its billing: `billing` is the API or left out, on a host that takes a key and on no server or session model, and `max_usd` a positive number beside it. Throws SettingError. */
function roleBilling(host: string, role: string, { billing, max_usd }: Record<string, unknown>, { onSession, server }: { onSession: boolean; server: string | undefined }, at: readonly string[]): Pick<RoleModel, "billing" | "max_usd"> {
  if (billing === undefined) {
    if (max_usd === undefined) return {};
    throw new SettingError(`the role ${role}'s max_usd needs billing = "${API_BILLING}" beside it: it limits what a run may spend on the API`, [...at, "max_usd"]);
  }
  const refused = (why: string) => new SettingError(`the role ${role}'s billing ${why}`, [...at, "billing"]);
  if (billing !== API_BILLING) throw refused(`must be "${API_BILLING}", or left out for the host's own; ${NOT_REPEATED}`);
  if (server !== undefined) throw refused("cannot be set beside a server: a local server takes no key");
  if (onSession) throw refused(`cannot be set beside the ${SESSION_MODEL} model: a session keeps its own billing`);
  if (!hostTakesApiKey(host)) throw refused(`cannot be set on ${host}: tmb starts no role there on an API key yet`);
  if (max_usd === undefined) return { billing };
  if (typeof max_usd !== "number" || !Number.isFinite(max_usd) || max_usd <= 0) throw new SettingError(`the role ${role}'s max_usd must be a positive number of US dollars, got ${JSON.stringify(max_usd)}`, [...at, "max_usd"]);
  return { billing, max_usd };
}

/** Checks what a pair says of OpenRouter: `provider` on a host that takes a key, beside no server, range or session model and with OpenRouter's own ID as the model, and a pin beside it where the host can send one. Throws SettingError. */
function roleProvider(host: string, role: string, fields: Record<string, unknown>, { model, onSession, server }: { model: string; onSession: boolean; server: string | undefined }, at: readonly string[]): Pick<RoleModel, "provider" | "served_by" | "quantization"> {
  const { provider, range } = fields;
  const pins = (["served_by", "quantization"] as const).filter((key) => fields[key] !== undefined);
  if (provider === undefined) {
    if (pins.length === 0) return {};
    throw new SettingError(`the role ${role}'s ${pins[0]} needs provider = "${OPENROUTER}" beside it: it chooses who serves the model on OpenRouter`, [...at, pins[0]!]);
  }
  const refused = (why: string) => new SettingError(`the role ${role}'s provider ${why}`, [...at, "provider"]);
  if (provider !== OPENROUTER) throw refused(`must be "${OPENROUTER}", or left out for the host's own; ${NOT_REPEATED}`);
  if (server !== undefined) throw refused("cannot be set beside a server: a local server serves its own models");
  if (range !== undefined) throw refused("cannot be set beside a range: OpenRouter's models have no order; leave one of them out");
  if (onSession) throw refused(`cannot be set beside the ${SESSION_MODEL} model: a session keeps its own provider`);
  if (!hostTakesApiKey(host)) throw refused(`cannot be set on ${host}: tmb starts no role there on an API key yet`);
  const noModel = openRouterModelRefusal(model);
  if (noModel !== null) throw new SettingError(`the role ${role}'s model: ${noModel}`, [...at, "model"]);
  const pin = Object.fromEntries(pins.map((key) => [key, atKey([...at, key], () => nonEmptyText(`the role ${role}'s ${key}`, fields[key]))])) as Pick<RoleModel, "served_by" | "quantization">;
  const noPin = openRouterPinRefusal(host, { servedBy: pin.served_by, quantization: pin.quantization });
  if (noPin !== null) throw new SettingError(`the role ${role}'s ${pins[0]}: ${noPin}`, [...at, pins[0]!]);
  return { provider, ...pin };
}

/** Checks one end of a range: a family some vendor's order holds, with an effort of a known level or none. Throws SettingError. */
function rangeEnd(value: unknown, what: string, at: readonly string[]): RoleModelPair {
  if (typeof value !== "object" || value === null || Array.isArray(value) || Object.keys(value).some((key) => key !== "model" && key !== "effort")) {
    throw new SettingError(`${what} must be an object with a model and optional effort`, at);
  }
  const { model: rawModel, effort: rawEffort } = value as Record<string, unknown>;
  const model = atKey([...at, "model"], () => nonEmptyText(`${what}'s model`, rawModel));
  if (!isRoleModelFamily(model) || familyOrderOf(model) === undefined) {
    throw new SettingError(`${what}'s model must be a family keyword with no version, one of ${orderedFamilies().join(", ")}; got ${JSON.stringify(model)}`, [...at, "model"]);
  }
  if (rawEffort === undefined) return { model };
  const effort = atKey([...at, "effort"], () => nonEmptyText(`${what}'s effort`, rawEffort));
  if (!EFFORT_ORDER.includes(effort)) throw new SettingError(`${what}'s effort must be one of ${EFFORT_ORDER.join(", ")}, or left out; got ${JSON.stringify(effort)}`, [...at, "effort"]);
  return { model, effort };
}

/** Checks a role's range: two ends of one vendor, the minimum first, with the preferred pair between them. Throws SettingError. */
function roleModelRange(value: unknown, preferred: RoleModelPair, host: string, role: string, at: readonly string[]): RoleModelRange {
  const what = `the role ${role}'s range`;
  if (!Array.isArray(value) || value.length !== 2) throw new SettingError(`${what} must be a list of exactly two model and effort pairs, the minimum and then the maximum`, at);
  const range: RoleModelRange = [rangeEnd(value[0], `${what}'s minimum`, [...at, "0"]), rangeEnd(value[1], `${what}'s maximum`, [...at, "1"])];
  const [minimum, maximum] = range;
  const order = familyOrderOf(minimum.model)!;
  const isOneFamily = minimum.model === maximum.model;
  if (!order.includes(maximum.model)) throw new SettingError(`${what} must name two models of one vendor; ${minimum.model} goes with ${order.join(", ")}, not with ${maximum.model}`, at);
  if (order.indexOf(minimum.model) > order.indexOf(maximum.model) || (isOneFamily && minimum.effort !== undefined && maximum.effort !== undefined && EFFORT_ORDER.indexOf(minimum.effort) > EFFORT_ORDER.indexOf(maximum.effort))) {
    throw new SettingError(`${what} has its minimum above its maximum, ${rangeText(range)}; put the lesser first, in the order ${(isOneFamily ? EFFORT_ORDER : order).join(", ")}`, at);
  }
  const pair = withOwnEffort(host, preferred);
  const unknown = unknownFamilyRefusal(range, pair.model);
  if (unknown !== undefined) throw new SettingError(`the role ${role}'s preferred pair: ${unknown}`, at);
  if (!inRange(range, pair)) throw new SettingError(`the role ${role}'s preferred pair, ${pair.model} at ${pair.effort ?? "no set"} effort, is outside its range, ${rangeText(range)}; change the pair or the range`, at);
  return range;
}

/** Checks a host's role preferences, including its existing session, server and billing rules. */
function hostRoleModels(host: string, value: unknown): RoleModels {
  const base = ["role_models", host];
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new SettingError(`the models of ${host} must map each role to its model and effort, got ${JSON.stringify(value)}`, base);
  const models: RoleModels = {};
  for (const role of Object.keys(value).sort()) {
    const at = [...base, role];
    if (!isRoleName(role)) throw new SettingError(`a role is named in lowercase letters, digits and -, got ${JSON.stringify(role)}`, at);
    const given = (value as Record<string, unknown>)[role];
    if (typeof given !== "object" || given === null || Array.isArray(given)) throw new SettingError(`the role ${role}'s model must be an object with model and effort, got ${JSON.stringify(given)}`, at);
    const fields = given as Record<string, unknown>;
    const unknown = Object.keys(fields).filter((key) => !ROLE_MODEL_FIELDS.some((field) => field === key));
    if (unknown.length > 0) throw new SettingError(`the role ${role}'s model takes ${listed(ROLE_MODEL_FIELDS, "and")}, not ${unknown.join(", ")}`, [...at, unknown[0]!]);
    const model = atKey([...at, "model"], () => nonEmptyText(`the role ${role}'s model`, fields.model));
    const effort = fields.effort === undefined ? undefined : atKey([...at, "effort"], () => nonEmptyText(`the role ${role}'s effort`, fields.effort));
    const server = fields.server === undefined ? undefined : atKey([...at, "server"], () => validateServerUrl(`the role ${role}'s server`, fields.server));
    // The session word in any case is stored as the CLI's parseRoleModel stores it, so every reader matches it (trustmybot/tmb#564).
    const onSession = model.toLowerCase() === SESSION_MODEL;
    if (onSession && server !== undefined) {
      throw new SettingError(`the role ${role}'s server cannot be set beside the ${SESSION_MODEL} model: a session runs on its own server`, [...at, "server"]);
    }
    if (server !== undefined && !hostTakesServer(host)) {
      throw new SettingError(`${host} takes no local server for the role ${role}`, [...at, "server"]);
    }
    const provider = roleProvider(host, role, fields, { model, onSession, server }, at);
    const billing = roleBilling(host, role, provider.provider !== undefined && fields.billing === undefined ? { ...fields, billing: API_BILLING } : fields, { onSession, server }, at);
    const pair: RoleModel = { model: onSession ? SESSION_MODEL : model };
    if (effort !== undefined) pair.effort = effort;
    if (server !== undefined) pair.server = server;
    Object.assign(pair, billing, provider);
    if (fields.range !== undefined) {
      if (server !== undefined) throw new SettingError(`the role ${role}'s range cannot be set beside a server: a local server's models have no order; leave one of them out`, [...at, "range"]);
      pair.range = roleModelRange(fields.range, pair, host, role, [...at, "range"]);
    }
    models[role] = pair;
  }
  return models;
}

/** Checks the role models of every host, by the host's id, each as hostRoleModels does. Throws SettingError. */
function roleModels(value: unknown): HostRoleModels {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new SettingError(`role models must map each host to its roles' models, got ${JSON.stringify(value)}`);
  const hosts: HostRoleModels = {};
  for (const host of Object.keys(value).sort()) {
    if (!HOST_ID.test(host)) throw new SettingError(`a host is named in lowercase letters, digits and -, got ${JSON.stringify(host)}`, ["role_models", host]);
    hosts[host] = hostRoleModels(host, (value as Record<string, unknown>)[host]);
  }
  return hosts;
}

/** Whether a role runs as a subagent, so takes a model of its own: the worker, the reviewer and the roles the project created. */
function takesRoleModel(role: string, created: ReadonlySet<string>): boolean {
  return (isShippedRole(role) && role !== HUMAN_ROLE && role !== "planner") || created.has(role);
}

/**
 * The role models with each pair in force (`before`) of a role that no longer exists dropped: a pair left from a
 * deleted role is carried by every merge, and is not the caller's to answer for. A pair that differs
 * from the stored one is the caller's own, so it stays to be refused.
 */
export function withoutStalePairs(store: Store, before: HostRoleModels | null, models: HostRoleModels): HostRoleModels {
  if (before === null) return models;
  const created = new Set(store.listRoles().map((role) => role.name));
  const kept: HostRoleModels = {};
  for (const [host, pairs] of Object.entries(models)) {
    kept[host] = {};
    for (const [role, pair] of Object.entries(pairs)) {
      const was = before[host]?.[role];
      const stale = !takesRoleModel(role, created) && was !== undefined && Bun.deepEquals(was, pair, true);
      if (!stale) kept[host]![role] = pair;
    }
  }
  return kept;
}

/**
 * Why a role in `models` takes no model of its own, or null when each may: the worker, the reviewer
 * and the roles the project created run as subagents; the planner and the Human do not.
 */
export function roleModelsRefusal(store: Store, models: HostRoleModels): string | null {
  const created = new Set(store.listRoles().map((role) => role.name));
  const others = [...new Set(Object.values(models).flatMap((pairs) => Object.keys(pairs)).filter((role) => !takesRoleModel(role, created)))];
  if (others.length === 0) return null;
  return `a model is set for the worker, the reviewer or a role the project created, not ${others.join(", ")}${createdRolesNote(created)}`;
}

/** Names joined with commas and the last one with `conjunction`, as "a, b and c". */
function listed(names: readonly string[], conjunction: "and" | "or"): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} ${conjunction} ${names.at(-1)}`;
}

/** A repo's own value of a setting, its refusal naming the repo and the key it sits at: `keyPath`, or the key the check names, from the setting down, in the repo's table. */
function ofRepo<T>(repo: string, keyPath: readonly string[], check: () => T): T {
  try {
    return check();
  } catch (error) {
    if (error instanceof SettingError) throw new SettingError(`in the repo ${repo}, ${error.message}`, error.keyPath === null ? keyPath : [...keyPath.slice(0, 2), ...error.keyPath]);
    throw error;
  }
}

/**
 * Checks each repo's policy. A labels list `keepsLabels` accepts is taken as it is, unchecked: a
 * list in the file that breaks the rules reads as the default rather than refusing its readers.
 */
export function validateRepoPolicies(value: unknown, keepsLabels: (repo: string, labels: unknown) => boolean = () => false): RepoPolicies {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new SettingError(`${REPOS_SHAPE}; ${NOT_REPEATED}`);
  const repos: RepoPolicies = {};
  for (const raw of Object.keys(value).sort()) {
    const at = ["repos", raw];
    const name = atKey(at, () => validateRepoName(raw));
    const given = (value as Record<string, unknown>)[raw];
    if (typeof given !== "object" || given === null || Array.isArray(given)) throw new SettingError(`the repo ${name}'s policy must be an object; ${NOT_REPEATED}`, at);
    const fields = given as Record<string, unknown>;
    const unknown = Object.keys(fields).filter((key) => !(REPO_POLICY_FIELDS as readonly string[]).includes(key));
    if (unknown.length > 0) {
      throw new SettingError(`the repo ${name}'s policy takes ${listed(REPO_POLICY_FIELDS, "and")}, not ${unknown.join(", ")}${renamedHint(unknown)}`, [...at, unknown[0]!]);
    }
    if (fields.git !== undefined) {
      // A folder that is no repo takes no policy: tmb records it and leaves it alone.
      if (fields.git !== false) throw new SettingError(`git is given only as false, for a folder that is not a repo; got ${JSON.stringify(fields.git)} for ${name}`, [...at, "git"]);
      if (Object.keys(fields).length > 1) throw new SettingError(`the folder ${name} is not a repo, so it takes no ${listed(REPO_POLICY_FIELDS.filter((field) => field !== "git"), "or")}`, at);
      repos[name] = { git: false };
      continue;
    }
    const policy: RepoPolicy = {};
    if (fields.exempt !== undefined && typeof fields.exempt !== "boolean") throw new SettingError(`the repo ${name}'s exempt must be true or false, got ${JSON.stringify(fields.exempt)}`, [...at, "exempt"]);
    if (fields.exempt === true) policy.exempt = true;
    if (fields.base_branch !== undefined) policy.base_branch = atKey([...at, "base_branch"], () => nonEmptyText(`the repo ${name}'s base branch`, fields.base_branch));
    if (fields.checks !== undefined) policy.checks = atKey([...at, "checks"], () => checkList(fields.checks));
    if (fields.shared_folders !== undefined) policy.shared_folders = atKey([...at, "shared_folders"], () => folderList(fields.shared_folders));
    if (fields.graph_resolution !== undefined) policy.graph_resolution = atKey([...at, "graph_resolution"], () => resolutionStrategy(fields.graph_resolution));
    if (fields.issue_remote !== undefined) policy.issue_remote = atKey([...at, "issue_remote"], () => issueRemote(fields.issue_remote));
    if (fields.pr_tests !== undefined) policy.pr_tests = prTests(fields.pr_tests, [...at, "pr_tests"]);
    if (fields.labels !== undefined) policy.labels = keepsLabels(raw, fields.labels) ? (fields.labels as LabelList) : ofRepo(name, [...at, "labels"], () => orRemote(fields.labels, labelList));
    if (fields.types !== undefined) policy.types = ofRepo(name, [...at, "types"], () => orRemote(fields.types, issueTypes));
    if (fields.fields !== undefined) policy.fields = ofRepo(name, [...at, "fields"], () => orRemote(fields.fields, issueFields));
    if (fields.required !== undefined) policy.required = ofRepo(name, [...at, "required"], () => requiredMetadata(fields.required));
    if (fields.account !== undefined) policy.account = ofRepo(name, [...at, "account"], () => account(fields.account));
    if (fields.attribution !== undefined) policy.attribution = ofRepo(name, [...at, "attribution"], () => validateSetting("attribution", fields.attribution));
    if (fields.pr_merger !== undefined) policy.pr_merger = ofRepo(name, [...at, "pr_merger"], () => validateSetting("pr_merger", fields.pr_merger));
    // Whether its push has the direction it needs waits for validateRepoSyncs: the workspace may set the direction.
    if (fields.sync !== undefined) policy.sync = settledSync(ofRepo(name, [...at, "sync"], () => syncSettings(fields.sync)));
    if (policy.exempt !== true && policy.base_branch === undefined) throw new SettingError(`the repo ${name} needs a base_branch, or exempt: true`, at);
    repos[name] = policy;
  }
  return repos;
}

/** A group's name, and a label's value after its group and slash: lower case, no spaces, no slash. */
const LABEL_PART = /^[a-z0-9][a-z0-9._-]*$/;

/** The group a label written `<group>/<value>` names, or null when it does not follow that rule. */
export function labelGroupOf(label: string): string | null {
  const slash = label.indexOf("/");
  return slash > 0 && LABEL_PART.test(label.slice(0, slash)) && LABEL_PART.test(label.slice(slash + 1)) ? label.slice(0, slash) : null;
}
const LABEL_NAMING = "a label is written <group>/<value>, in lower case with no spaces, its group being the group it sits in";

function namedTable(what: string, value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new SettingError(`${what} must be a table, got ${JSON.stringify(value)}`);
  return value as Record<string, unknown>;
}

function labelGroup(name: string, value: unknown): LabelGroup {
  if (!LABEL_PART.test(name)) throw new SettingError(`the label group ${JSON.stringify(name)} breaks the naming rule: a group's name is lower case with no spaces or slash, such as theme`);
  const fields = namedTable(`the label group ${name}`, value);
  const unknown = Object.keys(fields).filter((key) => key !== "at_most" && key !== "labels");
  if (unknown.length > 0) throw new SettingError(`the label group ${name} takes at_most and labels, not ${unknown.join(", ")}`);
  const group: LabelGroup = { labels: {} };
  if (fields.at_most !== undefined) {
    if (typeof fields.at_most !== "number" || !Number.isInteger(fields.at_most) || fields.at_most < 1) {
      throw new SettingError(`the label group ${name}'s at_most must be a positive whole number, or left out for any number; got ${JSON.stringify(fields.at_most)}`);
    }
    group.at_most = fields.at_most;
  }
  const labels = namedTable(`the label group ${name}'s labels`, fields.labels ?? {});
  for (const [label, description] of Object.entries(labels)) {
    if (!label.startsWith(`${name}/`) || !LABEL_PART.test(label.slice(name.length + 1))) {
      throw new SettingError(`the label ${JSON.stringify(label)} in the group ${name} breaks the naming rule: ${LABEL_NAMING}, such as ${name}/example`);
    }
    if (typeof description !== "string" || description.trim() === "") {
      throw new SettingError(`the label ${label} has no description: every label has a description of what it means, got ${JSON.stringify(description)}`);
    }
    group.labels[label] = description.trim();
  }
  return group;
}

/** The labels with no group: each with a name and a description, none of them in a group too. */
function otherLabels(value: unknown, grouped: ReadonlySet<string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(namedTable("labels' other", value)).map(([label, description]) => {
      const name = nonEmptyText("a label with no group", label);
      if (grouped.has(name)) throw new SettingError(`the label ${JSON.stringify(name)} is both in a group and in other: a label sits in one of them`);
      if (typeof description !== "string" || description.trim() === "") {
        throw new SettingError(`the label ${JSON.stringify(name)} has no description: every label has a description of what it means, got ${JSON.stringify(description)}`);
      }
      return [name, description.trim()];
    }),
  );
}

/** A list, or the word that says to follow the remote. */
function orRemote<T>(value: unknown, check: (value: unknown) => T): T | FromRemote {
  return value === FROM_REMOTE ? FROM_REMOTE : check(value);
}

/**
 * Checks the project's label list (ISSUES.md, "How a label is written"): each group and label
 * named by the rule, each label described, each mapping target a label in the list. A mapping's
 * keys, and the labels in `other`, are the project's own names, so the naming rule spares them; a
 * name sits in a group or in `other`, never both. Throws SettingError.
 */
function labelList(value: unknown): LabelList {
  const fields = namedTable("labels", value);
  const unknown = Object.keys(fields).filter((key) => key !== "groups" && key !== "other" && key !== "mapping");
  if (unknown.length > 0) throw new SettingError(`labels takes groups, other and mapping, not ${unknown.join(", ")}`);
  const groups: Record<string, LabelGroup> = {};
  for (const [name, group] of Object.entries(namedTable("labels' groups", fields.groups ?? {}))) groups[name] = labelGroup(name, group);
  const list: LabelList = { groups };
  const grouped = new Set(Object.values(groups).flatMap((group) => Object.keys(group.labels)));
  if (fields.other !== undefined) list.other = otherLabels(fields.other, grouped);
  if (fields.mapping !== undefined) {
    const known = new Set([...grouped, ...Object.keys(list.other ?? {})]);
    const mapping: Record<string, string> = {};
    for (const [own, target] of Object.entries(namedTable("labels' mapping", fields.mapping))) {
      const name = nonEmptyText("a mapped label", own);
      if (typeof target !== "string" || !known.has(target)) {
        throw new SettingError(`the mapping of ${JSON.stringify(name)} names ${JSON.stringify(target)}, which is not a label in the list: every mapping target is a label in the list`);
      }
      mapping[name] = target;
    }
    list.mapping = mapping;
  }
  return list;
}

/** A table keyed by GitHub's own names, so capitals and spaces are allowed; a blank name is refused. */
function githubNames(what: string, value: unknown): [string, unknown][] {
  return Object.entries(namedTable(what, value)).map(([name, inner]) => [nonEmptyText(`a name in ${what}`, name), inner]);
}

/** Checks the issue types: each name with what it means. Throws SettingError. */
function issueTypes(value: unknown): IssueTypes {
  return Object.fromEntries(githubNames("types", value).map(([name, meaning]) => [name, nonEmptyText(`the meaning of the type ${name}`, meaning)]));
}

/** A list of names, each a non-empty text, named once. */
function nameList(what: string, value: unknown): string[] {
  if (!Array.isArray(value)) throw new SettingError(`${what} must be a list of texts, got ${JSON.stringify(value)}`);
  return [...new Set(value.map((name) => nonEmptyText(`each entry of ${what}`, name)))];
}

/** Checks the issue fields: each name with the values it allows, none meaning any. Throws SettingError. */
function issueFields(value: unknown): IssueFields {
  return Object.fromEntries(githubNames("fields", value).map(([name, values]) => [name, nameList(`the values of the field ${name}`, values)]));
}

/**
 * Checks what a new issue and pull request must carry: true or false for each key, or for labels
 * and fields a non-empty list of names. The names are not checked against the lists, which may be
 * unset. Throws SettingError naming the key and what it takes.
 */
function requiredMetadata(value: unknown): RequiredMetadata {
  const given = namedTable("required", value);
  const unknown = Object.keys(given).filter((key) => !(REQUIRED_KEYS as readonly string[]).includes(key));
  if (unknown.length > 0) throw new SettingError(`required takes ${listed(REQUIRED_KEYS, "and")}, not ${unknown.join(", ")}`);
  const required: Record<string, boolean | string[]> = {};
  for (const key of REQUIRED_KEYS) {
    const set = given[key];
    if (set === undefined) continue;
    const names = Object.hasOwn(REQUIRED_NAME_LISTS, key) ? REQUIRED_NAME_LISTS[key as keyof typeof REQUIRED_NAME_LISTS] : null;
    if (typeof set === "boolean") required[key] = set;
    else if (names !== null && Array.isArray(set) && set.length > 0 && set.every((name) => typeof name === "string" && name.trim() !== "")) required[key] = nameList(`required.${key}`, set);
    else throw new SettingError(`required.${key} takes true or false${names === null ? "" : `, or a non-empty list of ${names}`}, got ${JSON.stringify(set)}`);
  }
  return required as RequiredMetadata;
}

/**
 * Checks a pr_tests table: a command, its report and an optional retry, which may be left out when a part is there, and each part, a
 * command, report and retry of its own. `at` is the key it sits at, pr_tests or a repo's repos.<name>.pr_tests, and names it
 * in each refusal. Throws SettingError.
 */
function prTests(value: unknown, at: readonly string[] = ["pr_tests"]): PrTests {
  const name = at.length === 1 ? "pr_tests" : `the repo ${at[1]}'s pr_tests`;
  const fields = suiteFields(value, name, at, PR_TESTS_PARTS);
  const parts = PR_TESTS_PARTS.filter((part) => fields[part] !== undefined);
  const own = parts.length === 0 || fields.command !== undefined || fields.report !== undefined || fields.retry !== undefined ? testSuite(fields, name, at) : {};
  return { ...own, ...Object.fromEntries(parts.map((part) => [part, testSuite(suiteFields(fields[part], `${name}.${part}`, [...at, part]), `${name}.${part}`, [...at, part])])) };
}

/** The fields of the table at `at`, which takes a command, a report, a retry and `parts`, nothing else. */
function suiteFields(value: unknown, name: string, at: readonly string[], parts: readonly string[] = []): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new SettingError(`${name} must be a table of command and report, got ${JSON.stringify(value)}`, at.length === 1 ? null : at);
  const takes = ["command", "report", "retry", ...parts];
  const unknown = Object.keys(value).filter((key) => !takes.includes(key));
  if (unknown.length > 0) throw new SettingError(`${name} takes ${listed(takes, "and")}, not ${unknown.join(", ")}`, [...at, unknown[0]!]);
  return value as Record<string, unknown>;
}

/** Checks a command, its report's path, relative to the checkout and inside it, and a retry when given, which must take the files. */
function testSuite(fields: Record<string, unknown>, name: string, at: readonly string[]): TestSuite {
  const whose = name.endsWith("s") ? `${name}'` : `${name}'s`;
  const command = atKey([...at, "command"], () => nonEmptyText(`${whose} command`, fields.command));
  const report = atKey([...at, "report"], () => nonEmptyText(`${whose} report`, fields.report));
  const parts = report.split(/[\\/]/);
  if (report.startsWith("/") || /^[A-Za-z]:/.test(report) || parts.includes("..")) {
    throw new SettingError(`${whose} report is a path relative to the checkout and inside it, such as .tmb-pr-tests.xml; got ${JSON.stringify(report)}`, [...at, "report"]);
  }
  if (fields.retry === undefined) return { command, report };
  const retry = atKey([...at, "retry"], () => nonEmptyText(`${whose} retry`, fields.retry));
  if (!FILES_IN_RETRY.test(retry)) throw new SettingError(`${whose} retry must hold {files}, where tmb puts the failed tests' files, else it would not run them; got ${JSON.stringify(retry)}`, [...at, "retry"]);
  return { command, report, retry };
}

const subscriptionHosts = new Set<string>();

/** Only hosts with a quota source can enforce subscription limits. */
export function registerSubscriptionHost(id: string): void {
  subscriptionHosts.add(id);
}

function quotaBalancer(value: unknown): SettingValues["quota_balancer"] {
  const checkedTable = (path: string[], input: unknown, keys: string[]) => {
    const name = path.join(".");
    const table = atKey(path, () => namedTable(name, input));
    // TOML dates are objects too, but must never read as an empty set of limits.
    if (Object.getPrototypeOf(table) !== Object.prototype && Object.getPrototypeOf(table) !== null) throw new SettingError(`${name} must be a table`, path);
    for (const key of Object.keys(table)) {
      if (!keys.includes(key)) throw new SettingError(`${name} takes ${listed(keys, "and")}, not ${key}`, [...path, key]);
    }
    return table;
  };
  const table = checkedTable(["quota_balancer"], value, ["enabled", "limits"]);
  if (typeof table.enabled !== "boolean") throw new SettingError("quota_balancer.enabled must be true or false", ["quota_balancer", "enabled"]);
  if (!Object.hasOwn(table, "limits")) return { enabled: table.enabled };

  const limits = checkedTable(["quota_balancer", "limits"], table.limits, [...subscriptionHosts]);
  for (const [host, input] of Object.entries(limits)) {
    const path = ["quota_balancer", "limits", host];
    const windows = checkedTable(path, input, ["five_hour", "weekly"]);
    for (const [window, percent] of Object.entries(windows)) {
      if (typeof percent !== "number" || !Number.isFinite(percent) || percent < 0 || percent > 100) {
        throw new SettingError(`${path.join(".")}.${window} must be a used percentage from 0 to 100`, [...path, window]);
      }
    }
  }
  return { enabled: table.enabled, limits: limits as NonNullable<SettingValues["quota_balancer"]["limits"]> };
}

/** Checks the dashboard's Theme settings: each key one of them, each value one it takes. Throws SettingError. */
function dashboardSettings(value: unknown): DashboardSettings {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new SettingError(`dashboard must be a table of ${listed(THEME_SETTING_NAMES, "and")}, got ${JSON.stringify(value)}`);
  const fields = value as Record<string, unknown>;
  const unknown = Object.keys(fields).filter((key) => !Object.hasOwn(THEME_SETTINGS, key));
  if (unknown.length > 0) throw new SettingError(`dashboard takes ${listed(THEME_SETTING_NAMES, "and")}, not ${unknown.join(", ")}`, ["dashboard", unknown[0]!]);
  const settings: Record<string, unknown> = {};
  for (const name of THEME_SETTING_NAMES) {
    const given = fields[name];
    if (given === undefined) continue;
    const allowed: readonly unknown[] = THEME_SETTINGS[name].values;
    if (!allowed.includes(given)) throw new SettingError(`dashboard's ${name} must be ${listed(THEME_SETTINGS[name].values, "or")}, got ${JSON.stringify(given)}`, ["dashboard", name]);
    settings[name] = given;
  }
  return settings as DashboardSettings;
}

/** What a kind's key takes, in a refusal's words. */
function syncTakes(key: string, allowed: readonly string[]): string {
  if (!isSyncList(key)) return `must be ${listed(allowed, "or")}`;
  return allowed.length === 1 ? `takes a list whose only value is ${allowed[0]}` : `takes a list of ${listed(allowed, "and")}`;
}

/** Checks one value of a kind's key against the values it takes, and returns it. Throws SettingError. */
function syncValue(kind: SyncKind, key: string, value: unknown, allowed: readonly string[]): string {
  const at = ["sync", kind, key];
  if (typeof value === "string" && allowed.includes(value)) return value;
  throw new SettingError(`sync.${kind}.${key} ${syncTakes(key, allowed)}, got ${JSON.stringify(value)}`, at);
}

/** Checks the `sync` setting: `enabled`, `preset` and `mentions_from`, then each kind a table of its own keys, each value one it takes. Throws SettingError. */
function syncSettings(value: unknown): SyncSettings {
  const tables = namedTable("sync", value);
  const names = [...Object.keys(SYNC_OWN_VALUES), ...SYNC_KINDS];
  const unknownName = Object.keys(tables).find((name) => !names.includes(name));
  if (unknownName !== undefined) throw new SettingError(`sync takes ${listed(names, "and")}, not ${unknownName}`, ["sync", unknownName]);
  const sync: Record<string, unknown> = {};
  for (const [key, allowed] of Object.entries(SYNC_OWN_VALUES)) {
    const set = tables[key];
    if (set === undefined) continue;
    if (!(allowed as readonly unknown[]).includes(set)) throw new SettingError(`sync.${key} must be ${listed(allowed.map(String), "or")}, got ${JSON.stringify(set)}`, ["sync", key]);
    sync[key] = set;
  }
  for (const kind of SYNC_KINDS) {
    if (tables[kind] === undefined) continue;
    const given = atKey(["sync", kind], () => namedTable(`sync.${kind}`, tables[kind]));
    const values: Readonly<Record<string, readonly string[]>> = SYNC_VALUES[kind];
    const keys = ["enabled", ...Object.keys(values)];
    const unknown = Object.keys(given).find((key) => !keys.includes(key));
    if (unknown !== undefined) throw new SettingError(`sync.${kind} takes ${listed(keys, "and")}, not ${unknown}`, ["sync", kind, unknown]);
    const table: Record<string, unknown> = {};
    for (const key of keys) {
      const set = given[key];
      if (set === undefined) continue;
      if (key === "enabled") {
        if (typeof set !== "boolean") throw new SettingError(`sync.${kind}.enabled must be true or false, got ${JSON.stringify(set)}`, ["sync", kind, key]);
        table[key] = set;
      } else if (isSyncList(key)) {
        if (!Array.isArray(set)) throw new SettingError(`sync.${kind}.${key} ${syncTakes(key, values[key]!)}, got ${JSON.stringify(set)}`, ["sync", kind, key]);
        table[key] = [...new Set(set.map((entry) => syncValue(kind, key, entry, values[key]!)))];
      } else table[key] = syncValue(kind, key, set, values[key]!);
    }
    sync[kind] = table;
  }
  return sync as SyncSettings;
}

/** Refuses a push that names something under pull, or with the direction left out: it would be read as sent and never is. Throws SettingError. */
function validateSyncPush({ issues }: SyncSettings): void {
  if ((issues?.push ?? []).length > 0 && issues!.direction !== "bidirectional") {
    throw new SettingError(`sync.issues.push needs sync.issues.direction = "bidirectional": set the direction, or leave push empty`, ["sync", "issues", "push"]);
  }
}

/**
 * Checks the `sync` in force for each repo that sets its own, the workspace's under it, against the
 * account in force there: neither side alone says whether the two go together. An exempt repo's has no
 * effect, so it is not checked against them. Throws SettingError naming the repo.
 */
export function validateRepoSyncs({ repos, sync, account }: Settings): void {
  for (const [name, policy] of Object.entries(repos ?? {})) {
    if (policy.sync === undefined || policy.exempt === true) continue;
    const inForce = syncOverridden(sync, policy.sync);
    ofRepo(name, ["repos", name, "sync"], () => {
      validateSyncPush(inForce);
      validateSyncAccount(inForce, policy.account ?? account);
    });
  }
}

/**
 * A filter says whose items come in, and `participating` is made of filters, so either needs the account
 * setting. `authored` alone on pull requests does not, as under `ignore`: with no account it takes tmb's
 * own pull requests alone. Throws SettingError.
 */
export function validateSyncAccount(sync: SyncSettings, account: Account | null): void {
  if (account !== null) return;
  if (sync.preset === "participating") throw new SettingError(`sync.preset = "participating" needs the account setting, which says who takes part: set account to the user's login or logins, or choose another preset`, ["sync", "preset"]);
  for (const kind of ["issues", "pull_requests"] as const) {
    const filter = sync[kind]?.filter ?? [];
    const ownOnly = kind === "pull_requests" && filter.every((value) => value === "authored");
    if (filter.length > 0 && !ownOnly) throw new SettingError(`sync.${kind}.filter needs the account setting, which says whose they are: set account to the user's login or logins, or leave the filter empty${kind === "pull_requests" ? " or at authored alone, which then takes tmb's own pull requests" : ""}`, ["sync", kind, "filter"]);
  }
}

/** Checks the value of a retired `host` key an old config file still holds: a host's id. Throws SettingError. */
export function validateLegacyHost(value: unknown): string {
  return nonEmptyText("host", value);
}

/** Checks a value for a setting and returns it as it is stored: text trimmed. Throws SettingError, before any other for a key in it. */
export function validateSetting<N extends SettingName>(name: N, value: unknown): SettingValues[N] {
  const keyed = keyShapeRefusal(value, [name]);
  if (keyed !== null) throw keyed;
  return validateShape(name, value);
}

/** validateSetting without its refusal of a key: for a remote's own lists, which no one typed as a setting and whose readers must not fail on one. */
export function validateShape<N extends SettingName>(name: N, value: unknown): SettingValues[N] {
  switch (name) {
    case "host_roles":
      return hostRoles(value) as SettingValues[N];
    case "quota_balancer":
      return quotaBalancer(value) as SettingValues[N];
    case "role_hosts":
      return roleHosts(value) as SettingValues[N];
    case "base_branch":
      return nonEmptyText("base branch", value) as SettingValues[N];
    case "checks":
      return checkList(value) as SettingValues[N];
    case "shared_folders":
      return folderList(value) as SettingValues[N];
    case "graph_resolution":
      return resolutionStrategy(value) as SettingValues[N];
    case "repos":
      return validateRepoPolicies(value) as SettingValues[N];
    case "sync": {
      const sync = syncSettings(value);
      validateSyncPush(sync);
      return sync as SettingValues[N];
    }
    case "role_models":
      return roleModels(value) as SettingValues[N];
    case "labels":
      return orRemote(value, labelList) as SettingValues[N];
    case "account":
      return account(value) as SettingValues[N];
    case "wake_from":
      return wakeFrom(value) as SettingValues[N];
    case "issue_remote":
      return issueRemote(value) as SettingValues[N];
    case "attribution":
      if (typeof value !== "boolean") throw new SettingError(`attribution must be true or false, got ${JSON.stringify(value)}`);
      return value as SettingValues[N];
    case "pr_merger":
      if (!PR_MERGERS.includes(value as PrMerger)) throw new SettingError(`pr_merger must be ${PR_MERGERS.join(" or ")}, got ${JSON.stringify(value)}`);
      return value as SettingValues[N];
    case "tmb_files":
      if (!TMB_FILES_VALUES.includes(value as TmbFiles)) throw new SettingError(`tmb_files must be ${TMB_FILES_VALUES.join(" or ")}, got ${JSON.stringify(value)}`);
      return value as SettingValues[N];
    case "pr_tests":
      return prTests(value) as SettingValues[N];
    case "types":
      return orRemote(value, issueTypes) as SettingValues[N];
    case "fields":
      return orRemote(value, issueFields) as SettingValues[N];
    case "required":
      return requiredMetadata(value) as SettingValues[N];
    case "dashboard":
      return dashboardSettings(value) as SettingValues[N];
  }
  throw new SettingError(`unknown setting ${JSON.stringify(name)}; the settings are ${SETTING_NAMES.join(", ")}`);
}

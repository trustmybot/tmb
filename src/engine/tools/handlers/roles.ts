// Each role's permissions in this project, the roles the project creates, and the grants and revokes
// of their permissions (docs/architecture/PERMISSIONS.md). A change is a row in the record
// naming who made it.
import { PERMISSIONS, type Permission, agentGrantRefusal, consultantRefusal, DEFAULT_ROLES, defaultPermissions, effectivePermissions, isPermission, isRoleName, isShippedRole, roleChangeRefusal } from "../../gates/index.ts";
import { readSettings, writeSetting } from "../../workspace/index.ts";
import { type Actor, isConsultant, MAIN_AGENT, type ProjectRole, type RoleChange, type Store, UNNAMED_AGENT } from "../../record/index.ts";
import { detachRoleFromProjectSkills, roleChangesInForce } from "../../team/index.ts";
import type { OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { AGENT_INSTRUCTIONS, agentStartLine, offeredStartOf, type StartOn } from "./start-on.ts";
import { type InputSchema, validateInput } from "../input.ts";

/**
 * One role's permissions: what it holds now, which of them differ from tmb's defaults, and what a created role is
 * for. `startOn` is the command that starts a created role role_hosts puts on another host than the caller's, with where its instructions go; `startRefused` says in its place why Quota Balancer lets the role start nowhere.
 */
export type RoleView = { role: string; purpose: string | null; permissions: Permission[]; granted: Permission[]; revoked: Permission[]; startOn?: StartOn; startRefused?: string };

/**
 * Names no created role takes: the roles tmb ships, the planner's other name, and the names the
 * engine gives the host's main agent and an agent its host does not name.
 */

const RESERVED_NAMES: readonly string[] = [...Object.keys(DEFAULT_ROLES), "bro", MAIN_AGENT, UNNAMED_AGENT];

function createdRole(store: Store, name: string): ProjectRole | null {
  return store.listRoles().find((role) => role.name === name) ?? null;
}

/** True for a role tmb ships or one the project created and has not deleted. */
function isKnownRole(store: Store, role: string): boolean {
  return isShippedRole(role) || createdRole(store, role) !== null;
}

/** The grants and revokes in force. A role neither shipped nor created holds only what every role may do. */
export function changesInForce(store: Store): RoleChange[] {
  return roleChangesInForce(store);
}

export const roleListSchema: InputSchema = { type: "object", properties: {}, required: [], additionalProperties: false };

/** Every role tmb ships and every role the project created, each with its permissions now, and a created one with its start on another host. */
export function roleList(store: Store, actor: Actor, input: unknown, context?: OperationContext): RoleView[] {
  validateInput("team_role_list", roleListSchema, input);
  const changes = changesInForce(store);
  const created = store.listRoles().map(({ name }): RoleView => {
    const start = context === undefined ? null : offeredStartOf(store, actor, name, context.tmbCommand, context.localSession);
    if (start === null) return viewOf(store, name, changes);
    const offered = start(agentStartLine(name), context!.projectDir);
    if ("startRefused" in offered) return { ...viewOf(store, name, changes), ...offered };
    const { startOn } = offered;
    return { ...viewOf(store, name, changes), startOn: { ...startOn, instructions: startOn.instructions === undefined ? AGENT_INSTRUCTIONS : `${startOn.instructions} ${AGENT_INSTRUCTIONS}` } };
  });
  return [...Object.keys(DEFAULT_ROLES).map((role) => viewOf(store, role, changes)), ...created];
}

function viewOf(store: Store, role: string, changes: readonly RoleChange[]): RoleView {
  const defaults = defaultPermissions(role);
  const now = effectivePermissions(role, changes);
  const order = (Object.keys(PERMISSIONS) as Permission[]).filter((permission) => now.has(permission) || defaults.has(permission));
  return {
    role,
    purpose: createdRole(store, role)?.purpose ?? null,
    permissions: order.filter((permission) => now.has(permission)),
    granted: order.filter((permission) => now.has(permission) && !defaults.has(permission)),
    revoked: order.filter((permission) => !now.has(permission) && defaults.has(permission)),
  };
}

/** Refuses a grant or revoke the project may not make, or that `actor` may not make. */
function refuseChange(store: Store, actor: Actor, role: string, permission: string, change: "grant" | "revoke", changes: readonly RoleChange[]): void {
  const refusal = roleChangeRefusal(role, permission, change);
  if (refusal !== null) throw new HandlerError("refused", refusal);
  if (!isKnownRole(store, role)) throw new HandlerError("refused", `there is no role ${role}; create it first with team_role_create`);
  const agent = change === "grant" ? agentGrantRefusal(actor, role, permission as Permission, changes) : null;
  if (agent !== null) throw new HandlerError("refused", agent);
  const consultant = change === "grant" && isConsultant(store, role) ? consultantRefusal(role, permission) : null;
  if (consultant !== null) throw new HandlerError("refused", consultant);
}

export const roleChangeSchema: InputSchema = {
  type: "object",
  properties: {
    for_role: { type: "string", description: "worker, or another role tmb ships or the project created." },
    permission: { type: "string", description: "The permission, as task.abandon." },
    change: { type: "string", enum: ["grant", "revoke"], description: "grant or revoke it." },
  },
  required: ["for_role", "permission", "change"],
  additionalProperties: false,
};

export type RoleChangeResult = { id: string; changed: boolean; role: RoleView };

/** Grants or revokes one permission for one role, recording who did it; a change that changes nothing records nothing. */
export function roleChange(store: Store, actor: Actor, input: unknown, _context?: OperationContext): RoleChangeResult {
  const given = validateInput<{ for_role: string; permission: string; change: "grant" | "revoke" }>("team_role_permission_set", roleChangeSchema, input);
  const changes = changesInForce(store);
  refuseChange(store, actor, given.for_role, given.permission, given.change, changes);
  const holds = effectivePermissions(given.for_role, changes).has(given.permission as Permission);
  if (isPermission(given.permission) && holds === (given.change === "grant")) {
    return { id: "", changed: false, role: viewOf(store, given.for_role, changes) };
  }
  const id = store.recordRoleChange(actor, { role: given.for_role, permission: given.permission, change: given.change });
  return { id, changed: true, role: viewOf(store, given.for_role, changesInForce(store)) };
}

export const roleCreateSchema: InputSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: "Lowercase letters, digits and -, as designer; its agent's name too." },
    purpose: { type: "string", description: "Its use and when to start it, one line." },
    prompt: { type: "string", description: "Who it is, what it does, its limits and how it reports." },
    permissions: {
      type: "array",
      items: { type: "string" },
      description: "Permissions beyond reading, as task.close; empty to only read.",
    },
    consultant: { type: "boolean", description: "True for an adviser: it may only add notes to issues, and the planner decides." },
  },
  required: ["name", "purpose", "prompt", "permissions"],
  additionalProperties: false,
};

export type RoleCreateResult = { id: string; role: RoleView };

/** Records a new role with its prompt, and grants it its permissions, all at once; the record names who created it. */
export function roleCreate(store: Store, actor: Actor, input: unknown, _context?: OperationContext): RoleCreateResult {
  const given = validateInput<{ name: string; purpose: string; prompt: string; permissions: string[]; consultant?: boolean }>("team_role_create", roleCreateSchema, input);
  const { name } = given;
  if (!isRoleName(name)) throw new HandlerError("refused", `a role is named in lowercase letters, digits and -, got ${JSON.stringify(name)}`);
  if (RESERVED_NAMES.includes(name)) throw new HandlerError("refused", `${name} is a name tmb keeps for its own roles; pick another`);
  if (given.purpose.trim() === "") throw new HandlerError("invalid_input", "team_role_create needs the role's purpose");
  if (given.prompt.trim() === "") throw new HandlerError("invalid_input", "team_role_create needs the role's prompt");
  const permissions = [...new Set(given.permissions)];
  const consultant = given.consultant === true;
  for (const permission of consultant ? permissions : []) {
    const refusal = consultantRefusal(name, permission);
    if (refusal !== null) throw new HandlerError("refused", refusal);
  }
  return store.transaction(() => {
    if (createdRole(store, name) !== null) throw new HandlerError("refused", `the role ${name} already exists; change its permissions with team_role_permission_set, or delete it with team_role_delete first`);
    const id = store.createRole(actor, { name, purpose: given.purpose.trim(), prompt: given.prompt });
    const changes = changesInForce(store);
    for (const permission of permissions) refuseChange(store, actor, name, permission, "grant", changes);
    const defaults: ReadonlySet<string> = defaultPermissions(name);
    // tmb once shipped a role `curator`, whose grants a new role of that name does not take over.
    for (const permission of effectivePermissions(name, changes)) if (!defaults.has(permission)) store.recordRoleChange(actor, { role: name, permission, change: "revoke" });
    for (const permission of permissions.filter((permission) => !defaults.has(permission))) store.recordRoleChange(actor, { role: name, permission, change: "grant" });
    // The role's agent is an extension the caller signs; one deleted earlier comes back as installed.
    store.recordExtensionInstall({ kind: "agent", name, source: null, attachments: [consultant ? { role: name, consultant: true } : { role: name }] }, actor);
    return { id, role: viewOf(store, name, changesInForce(store)) };
  });
}

export const roleDeleteSchema: InputSchema = {
  type: "object",
  properties: { name: { type: "string", description: "A role the project created." } },
  required: ["name"],
  additionalProperties: false,
};

export type RoleDeleteResult = { id: string; name: string; revoked: Permission[] };

/** Deletes a role the project created, and revokes every permission it was granted, so a role made later under its name starts with none. */
export function roleDelete(store: Store, actor: Actor, input: unknown, _context?: OperationContext): RoleDeleteResult {
  const { name } = validateInput<{ name: string }>("team_role_delete", roleDeleteSchema, input);
  if (isShippedRole(name)) throw new HandlerError("refused", `${name} is a role tmb ships, so it is not deleted`);
  return store.transaction(() => {
    const role = createdRole(store, name);
    if (role === null) throw new HandlerError("not_found", `there is no role ${name} the project created`);
    const defaults = defaultPermissions(name);
    const held = effectivePermissions(name, changesInForce(store));
    const granted = [...held].filter((permission) => !defaults.has(permission));
    for (const permission of granted) store.recordRoleChange(actor, { role: name, permission, change: "revoke" });
    store.deleteRole(actor, role.id);
    // The agent's row is kept as removed, because its runs still name it.
    const agent = store.findExtension("agent", name, null);
    if (agent !== null) store.markExtensionRemoved(agent.id, actor);
    // Its skills stay installed; only its name leaves their roles.
    detachRoleFromProjectSkills(store, name, actor);
    // The role's model and host go with it, so the settings name only roles that exist.
    const models = readSettings(store).role_models;
    if (models !== null && Object.values(models).some((pairs) => pairs[name] !== undefined)) {
      const rest = Object.fromEntries(Object.entries(models).map(([host, pairs]) => [host, Object.fromEntries(Object.entries(pairs).filter(([role]) => role !== name))]));
      writeSetting(store, actor, "role_models", rest);
    }
    const hosts = readSettings(store).role_hosts;
    if (hosts?.[name] !== undefined) writeSetting(store, actor, "role_hosts", Object.fromEntries(Object.entries(hosts).filter(([role]) => role !== name)));
    return { id: role.id, name, revoked: granted };
  });
}

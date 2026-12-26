// Who holds each permission: one list of permissions, each role's default permissions, one check, default
// deny (docs/architecture/PERMISSIONS.md). A role is a name, not a closed list: the Human
// is the command line, an agent's role comes with its tool call, and a role the project created is
// a row in the record. A project's grants and revokes, kept in the record, change the defaults; a
// role that is neither shipped nor created gets only what every role may do. To add a permission, add
// it to PERMISSIONS and to the roles that hold it.
import { HandlerError, runningName } from "../platform/index.ts";
import { type Actor, HUMAN_ROLE, isRoleName, isShippedRole, PLANNER_ROLE, type RoleName, type ShippedRole } from "../record/index.ts";

export { HUMAN_ROLE, isRoleName, isShippedRole, type RoleName };

/** Every permission, by resource, with what it does in a few words for a message. */
export const PERMISSIONS = {
  "tmb.uninstall": "remove the tmb program from this machine",
  "project.remove": "remove tmb's wiring from this project, keeping its record",
  "project.purge": "remove tmb's wiring from this project and delete its record for good, so it cannot be recovered",
  "project.freeze": "freeze all work in the project, and lift the freeze",
  "permissions.manage": "grant or revoke a role's permissions",
  "team.role_create": "create a role, with its prompt and its permissions",
  "team.role_delete": "delete a role the project created",
  "extension.install": "install a project skill and attach it to roles",
  "extension.remove": "remove a project skill and delete its folder",
  "settings.set": "set the project's settings",
  "issue.create": "record an issue",
  "issue.update": "change an issue",
  "issue.note": "add a note to an issue",
  "session.message": "send, claim, answer and end messages between planner sessions",
  "session.rename": "give a planner session another address",
  "doc.manage": "add, update or retire a design doc",
  "feature.start": "start a feature branch",
  "feature.abandon": "abandon a feature branch",
  "feature.waive": "waive a feature branch's review",
  "task.start": "start a task",
  "task.close": "close a task",
  "task.abandon": "abandon a task",
  "review.record": "record a review verdict",
  "checks.dry-run": "run the checks on a branch tip in a throwaway worktree, without closing a task, the doc review's rules_scan and rules_merge, or the paper review's paper_scan and paper_evaluate",
  "code_graph.write": "record concepts, areas and named databases in the code graph",
  "command.apply": "read the plan of a tmb command that asks, such as doctor's fixes, and apply the user's answers",
  "feedback.send": "draft and send feedback to tmb",
  "skill.eval": "evaluate a skill and read its evaluation",
  "question.ask": "ask the planner a question in the middle of a run",
  "question.answer": "answer a question a role asked",
  "record.read": "read the record",
  "code_graph.read": "read the code graph",
} as const;

export type Permission = keyof typeof PERMISSIONS;

/** What every role may do, a role with no row included. */
export const EVERY_ROLE: readonly Permission[] = ["record.read", "code_graph.read"];

/** What a role the project created may do besides, which a project may revoke. */
const CREATED_ROLE: readonly Permission[] = ["question.ask"];

/**
 * The command-line steps with no tool: the Human's alone, and no role may be granted one.
 */
export const FIXED_HUMAN_PERMISSIONS: readonly Permission[] = ["tmb.uninstall", "project.remove", "project.purge", "project.freeze", "extension.install", "extension.remove", "session.rename"];

/**
 * The waiver: the Human's alone, by the command line after a typed yes, and no role is granted one.
 * Each has a tool the command line runs, so an agent's call is refused with the command, and its words.
 */
const HUMAN_WAIVERS: Readonly<Partial<Record<Permission, string>>> = {
  "feature.waive": "feature waive <name> --reason <text>",
};

/** True for a permission that is the Human's alone, which no role holds or is granted. */
function isHumanAlone(permission: Permission): boolean {
  return FIXED_HUMAN_PERMISSIONS.includes(permission) || Object.hasOwn(HUMAN_WAIVERS, permission);
}

/** The Human's own steps: the command line runs each only on a terminal, after the Human types yes. */
const HUMAN_STEPS: readonly Permission[] = [...FIXED_HUMAN_PERMISSIONS, "permissions.manage", "feature.waive"];

/**
 * What the Human and the planner decide together, so both hold it: issues, feature branches,
 * settings, roles, doctor's fixes and feedback. The Human takes these through the dashboard or by
 * asking the planner; holding one is not a command.
 */
const SHARED_WITH_PLANNER: readonly Permission[] = [
  "issue.create",
  "issue.update",
  "issue.note",
  "doc.manage",
  "feature.start",
  "feature.abandon",
  "settings.set",
  "team.role_create",
  "team.role_delete",
  "permissions.manage",
  "command.apply",
  "feedback.send",
];

/**
 * What runs between the planner and its agents: tasks, review verdicts and the code graph's
 * knowledge. The Human holds none of these, and none is granted to the Human: an edit there would
 * change work under an agent that does not know of it, so the Human asks the planner instead.
 */
const PLANNER_AND_AGENTS: readonly Permission[] = ["task.start", "task.close", "task.abandon", "code_graph.write"];

/** The permissions tmb gives each role it ships, on top of what every role may do: one entry for each of the record's SHIPPED_ROLES, which isShippedRole reads. */
export const DEFAULT_ROLES: Readonly<Record<RoleName, readonly Permission[]>> = {
  [HUMAN_ROLE]: [...FIXED_HUMAN_PERMISSIONS, "feature.waive", ...SHARED_WITH_PLANNER],
  // The planner closes any task, as a recovery: the close records its reason as a note on the task's issue.
  // It dry-runs the checks before it starts a task, so a check that cannot pass is caught first.
  // It evaluates the skills it writes; the evaluation runs on the host, not under the Human's hand.
  // It records a verdict only as its ruling on a panel review: feature_review refuses any other.
  planner: [...SHARED_WITH_PLANNER, ...PLANNER_AND_AGENTS, "review.record", "checks.dry-run", "skill.eval", "question.answer", "session.message"],
  worker: ["task.close", "question.ask"],
  reviewer: ["review.record", "question.ask"],
  curator: ["code_graph.write"],
} satisfies Record<ShippedRole, readonly Permission[]>;

export function isPermission(name: string): name is Permission {
  return Object.hasOwn(PERMISSIONS, name);
}

/** The role an actor acts in, or null for tmb itself, which holds no permission. */
export function roleOf(actor: Actor): RoleName | null {
  if (actor.kind === "human") return HUMAN_ROLE;
  return actor.kind === "agent" ? actor.role : null;
}

/** The permissions `role` holds by default: tmb's defaults for a role it ships, or for one a project creates, plus what every role may do. */
export function defaultPermissions(role: RoleName): ReadonlySet<Permission> {
  const own = Object.hasOwn(DEFAULT_ROLES, role) ? DEFAULT_ROLES[role]! : CREATED_ROLE;
  return new Set([...EVERY_ROLE, ...own]);
}

/** A project's grant or revoke of one permission for one role, oldest first in a list. */
export type RolePermissionChange = { role: RoleName; permission: string; change: "grant" | "revoke" };

/**
 * The permissions renamed since a project could record them, old name to new. The record keeps a
 * grant or revoke under the name it was made with, so a row stored before the rename is read
 * under its new name here.
 */
const RENAMED_PERMISSIONS: Readonly<Record<string, Permission>> = {
  "graph.read": "code_graph.read",
  "graph.write": "code_graph.write",
  "role.create": "team.role_create",
  "role.delete": "team.role_delete",
};

/** The permission a stored name stands for today: its new name when it was renamed, else the name itself. */
function currentPermissionName(stored: string): string {
  return Object.hasOwn(RENAMED_PERMISSIONS, stored) ? RENAMED_PERMISSIONS[stored]! : stored;
}

/**
 * The permissions `role` holds in a project: its defaults, plus its grants, minus its revokes; the
 * newest change to a permission wins. A grant of one of the Human's alone, as one recorded while the
 * planner still held the waivers, gives nothing.
 */
export function effectivePermissions(role: RoleName, changes: readonly RolePermissionChange[]): ReadonlySet<Permission> {
  const permissions = new Set(defaultPermissions(role));
  for (const { role: changed, permission: stored, change } of changes) {
    const permission = currentPermissionName(stored);
    if (changed !== role || !isPermission(permission)) continue;
    if (role !== HUMAN_ROLE && isHumanAlone(permission)) continue;
    if (change === "grant") permissions.add(permission);
    else permissions.delete(permission);
  }
  return permissions;
}

/** True when `actor` holds `permission` in a project with these `changes`; tmb itself holds none, and a permission not in the list is denied. */
export function mayTake(actor: Actor, permission: string, changes: readonly RolePermissionChange[] = []): boolean {
  const role = roleOf(actor);
  if (role === null || !isPermission(permission)) return false;
  return effectivePermissions(role, changes).has(permission);
}

/**
 * Why a project may not grant or revoke `permission` for `role`, or null when it may. The Human's
 * fixed steps are never granted, what every role may do is never revoked, and the Human's own
 * permissions are not changed.
 */
export function roleChangeRefusal(role: string, permission: string, change: RolePermissionChange["change"]): string | null {
  if (!isRoleName(role)) return `a role is named in lowercase letters, digits and -, got ${JSON.stringify(role)}`;
  // A former name is refused, not taken: the caller learns the name the permission has now.
  if (Object.hasOwn(RENAMED_PERMISSIONS, permission)) return `${permission} is now ${RENAMED_PERMISSIONS[permission]}; give the permission as ${RENAMED_PERMISSIONS[permission]}`;
  if (!isPermission(permission)) return `${JSON.stringify(permission)} is no permission; the permissions are ${Object.keys(PERMISSIONS).join(", ")}`;
  if (role === HUMAN_ROLE) return "the user's own permissions are not granted or revoked";
  if (isHumanAlone(permission)) return `${permission} is the user's alone (to ${PERMISSIONS[permission]}), so no role is granted it`;
  if (change === "revoke" && (EVERY_ROLE as readonly string[]).includes(permission)) return `${permission} is what every role may do, so it is not revoked`;
  return null;
}

/**
 * Why an agent may not make this grant, or null when it may. No agent grants a permission to its own
 * role, and none grants a permission its own role does not hold, or holds for one step only, so no agent raises its own reach,
 * even through a role it created: the Human does that with the command line.
 */
export function agentGrantRefusal(actor: Actor, role: RoleName, permission: Permission, changes: readonly RolePermissionChange[]): string | null {
  const own = roleOf(actor);
  if (actor.kind !== "agent" || own === null) return null;
  if (own === role) return `an agent does not grant permissions to its own role; the user grants ${permission} to the ${role} with \`${runningName()} role grant ${role} ${permission}\``;
  if (own === PLANNER_ROLE && permission === "review.record") return `the planner holds review.record for its ruling on a panel review only, so it does not grant it; the user grants it with \`${runningName()} role grant ${role} ${permission}\``;
  if (!effectivePermissions(own, changes).has(permission)) return `the ${own} does not hold ${permission}, so it does not grant it; the user grants it with \`${runningName()} role grant ${role} ${permission}\``;
  return null;
}

/** True for one of the Human's steps the command line runs only on a terminal after a typed yes. */
export function isHumanStep(permission: Permission): boolean {
  return HUMAN_STEPS.includes(permission);
}

function named(role: RoleName): string {
  return role === HUMAN_ROLE ? "the user" : `the ${role}`;
}

/** What a consultant holds, whatever its grants say: it reads, asks the planner, and advises through notes on an issue. */
const CONSULTANT_PERMISSIONS: readonly Permission[] = [...EVERY_ROLE, ...CREATED_ROLE, "issue.note"];

/** Why a consultant `role` neither takes nor is granted `permission`, or null for one it keeps. */
export function consultantRefusal(role: RoleName, permission: string): string | null {
  if ((CONSULTANT_PERMISSIONS as readonly string[]).includes(permission)) return null;
  const what = isPermission(permission) ? ` (to ${PERMISSIONS[permission]})` : "";
  return `the ${role} is a consultant, so it neither takes nor is granted ${permission}${what}: it writes its analysis as a note on the issue (issue_note, kind note), and the planner decides`;
}

/**
 * Refuses `actor` unless its role holds `permission` in a project with these `changes`. A
 * `consultant`, as the engine's record marks it, is refused every permission but its own, grants or not.
 */
export function requirePermission(actor: Actor, permission: Permission, changes: readonly RolePermissionChange[] = [], consultant = false): void {
  const role = roleOf(actor);
  const refusal = consultant && role !== null ? consultantRefusal(role, permission) : null;
  if (refusal !== null) throw new HandlerError("refused", refusal);
  if (mayTake(actor, permission, changes)) return;
  const refused = `${role === null ? "tmb" : named(role)} may not ${PERMISSIONS[permission]} (${permission})`;
  const waiver = HUMAN_WAIVERS[permission];
  if (waiver !== undefined && actor.kind === "agent") {
    throw new HandlerError("refused", `${refused}: only the user waives a review, with \`${runningName()} ${waiver}\` on a terminal; report to the user instead, and give them the reason to waive`);
  }
  throw new HandlerError("refused", refused);
}

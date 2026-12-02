// Who may take each action: one list of actions, each role's default actions, one check, default
// deny (docs/architecture/PERMISSIONS.md). A role is a name, not a closed list: the Human
// is the command line, an agent's role comes with its tool call, and a role the project created is
// a row in the record. A project's grants and revokes, kept in the record, change the defaults; a
// role that is neither shipped nor created gets only what every role may do. To add an action, add
// it to ACTIONS and to the roles that take it.
import { HandlerError, runningName } from "../platform/index.ts";
import { type Actor, HUMAN_ROLE, isRoleName, isShippedRole, type RoleName, type ShippedRole } from "../record/index.ts";

export { HUMAN_ROLE, isRoleName, isShippedRole, type RoleName };

/** Every action, by resource, with what it does in a few words for a message. */
export const ACTIONS = {
  "tmb.uninstall": "remove the tmb program from this machine",
  "project.remove": "remove tmb's wiring from this project, keeping its record",
  "project.purge": "remove tmb's wiring from this project and delete its record for good, so its trajectory cannot be recovered",
  "project.freeze": "freeze all work in the project, and lift the freeze",
  "permissions.manage": "grant or revoke a role's actions",
  "team.role_create": "create a role, with its prompt and its actions",
  "team.role_delete": "delete a role the project created",
  "extension.install": "install a project skill and attach it to roles",
  "extension.remove": "remove a project skill and delete its folder",
  "settings.branching-strategy": "set the branching strategy",
  "settings.set": "set the project's other settings",
  "issue.create": "record an issue",
  "issue.update": "change an issue",
  "issue.note": "add a note to an issue",
  "issue.publish": "publish a local issue to its repo's remote",
  "doc.manage": "add, update or retire a design doc",
  "feature.start": "start a feature branch",
  "feature.update": "bring the base branch into a feature branch",
  "feature.drop": "drop a feature branch",
  "feature.pr": "open a feature branch's pull request",
  "feature.waive": "waive a feature branch's review",
  "task.start": "start a task",
  "task.close": "close a task",
  "task.drop": "drop a task",
  "task.pr": "open a task's pull request",
  "task.waive": "waive a task's review",
  "review.record": "record a review verdict",
  "checks.dry-run": "run the checks on a branch tip in a throwaway worktree, without closing a task",
  "code_graph.write": "record concepts and areas in the code graph",
  "feedback.send": "draft and send feedback to tmb",
  "skill.eval": "evaluate a skill and read its evaluation",
  "record.read": "read the record",
  "code_graph.read": "read the code graph",
} as const;

export type Action = keyof typeof ACTIONS;

/** What every role may do, a role with no row included. */
export const EVERY_ROLE: readonly Action[] = ["record.read", "code_graph.read"];

/**
 * The command-line steps with no tool: the Human's alone, and no role may be granted one.
 */
export const FIXED_HUMAN_ACTIONS: readonly Action[] = ["tmb.uninstall", "project.remove", "project.purge", "project.freeze", "issue.publish", "extension.install", "extension.remove"];

/** The Human's own steps: the command line runs each only on a terminal, after the Human types yes. */
const HUMAN_STEPS: readonly Action[] = [...FIXED_HUMAN_ACTIONS, "permissions.manage", "settings.branching-strategy", "feature.waive", "task.waive"];

/**
 * What the Human and the planner decide together, so both hold it: issues, feature branches,
 * settings, roles, feedback and the waivers. The Human takes these through the dashboard or by
 * asking the planner; holding one is not a command.
 */
const SHARED_WITH_PLANNER: readonly Action[] = [
  "issue.create",
  "issue.update",
  "issue.note",
  "doc.manage",
  "feature.start",
  "feature.update",
  "feature.drop",
  "feature.pr",
  "feature.waive",
  "task.waive",
  "settings.set",
  "settings.branching-strategy",
  "team.role_create",
  "team.role_delete",
  "permissions.manage",
  "feedback.send",
];

/**
 * What runs between the planner and its agents: tasks, review verdicts and the code graph's
 * knowledge. The Human holds none of these, and none is granted to the Human: an edit there would
 * change work under an agent that does not know of it, so the Human asks the planner instead.
 */
const PLANNER_AND_AGENTS: readonly Action[] = ["task.start", "task.close", "task.drop", "task.pr", "code_graph.write"];

/** The actions tmb gives each role it ships, on top of what every role may do: one entry for each of the record's SHIPPED_ROLES, which isShippedRole reads. */
export const DEFAULT_ROLES: Readonly<Record<RoleName, readonly Action[]>> = {
  [HUMAN_ROLE]: [...FIXED_HUMAN_ACTIONS, ...SHARED_WITH_PLANNER],
  // The planner closes any task, as a recovery: the close records its reason as a note on the task's issue.
  // It dry-runs the checks before it starts a task, so a check that cannot pass is caught first.
  // It evaluates the skills it writes; the evaluation runs on the host, not under the Human's hand.
  planner: [...SHARED_WITH_PLANNER, ...PLANNER_AND_AGENTS, "checks.dry-run", "skill.eval"],
  worker: ["task.close"],
  reviewer: ["review.record"],
} satisfies Record<ShippedRole, readonly Action[]>;

export function isAction(name: string): name is Action {
  return Object.hasOwn(ACTIONS, name);
}

/** The role an actor acts in, or null for tmb itself, which takes no action. */
export function roleOf(actor: Actor): RoleName | null {
  if (actor.kind === "human") return HUMAN_ROLE;
  return actor.kind === "agent" ? actor.role : null;
}

/** The actions `role` may take by default: tmb's defaults for a role it ships, plus what every role may do. */
export function defaultActions(role: RoleName): ReadonlySet<Action> {
  const own = Object.hasOwn(DEFAULT_ROLES, role) ? DEFAULT_ROLES[role]! : [];
  return new Set([...EVERY_ROLE, ...own]);
}

/** A project's grant or revoke of one action for one role, oldest first in a list. */
export type RoleActionChange = { role: RoleName; action: string; change: "grant" | "revoke" };

/**
 * The actions renamed since a project could record them, old name to new. The record keeps a
 * grant or revoke under the name it was made with, so a row stored before the rename is read
 * under its new name here.
 */
const RENAMED_ACTIONS: Readonly<Record<string, Action>> = {
  "graph.read": "code_graph.read",
  "graph.write": "code_graph.write",
  "role.create": "team.role_create",
  "role.delete": "team.role_delete",
  "settings.review-mode": "settings.branching-strategy",
};

/** The action a stored name stands for today: its new name when it was renamed, else the name itself. */
function currentActionName(stored: string): string {
  return Object.hasOwn(RENAMED_ACTIONS, stored) ? RENAMED_ACTIONS[stored]! : stored;
}

/** The actions `role` may take in a project: its defaults, plus its grants, minus its revokes; the newest change to an action wins. */
export function effectiveActions(role: RoleName, changes: readonly RoleActionChange[]): ReadonlySet<Action> {
  const actions = new Set(defaultActions(role));
  for (const { role: changed, action: stored, change } of changes) {
    const action = currentActionName(stored);
    if (changed !== role || !isAction(action)) continue;
    if (change === "grant") actions.add(action);
    else actions.delete(action);
  }
  return actions;
}

/** True when `actor` may take `action` in a project with these `changes`; tmb itself takes none, and an action not in the list is denied. */
export function mayTake(actor: Actor, action: string, changes: readonly RoleActionChange[] = []): boolean {
  const role = roleOf(actor);
  if (role === null || !isAction(action)) return false;
  return effectiveActions(role, changes).has(action);
}

/**
 * Why a project may not grant or revoke `action` for `role`, or null when it may. The Human's
 * fixed steps are never granted, what every role may do is never revoked, and the Human's own
 * actions are not changed.
 */
export function roleChangeRefusal(role: string, action: string, change: RoleActionChange["change"]): string | null {
  if (!isRoleName(role)) return `a role is named in lowercase letters, digits and -, got ${JSON.stringify(role)}`;
  // A former name is refused, not taken: the caller learns the name the action has now.
  if (Object.hasOwn(RENAMED_ACTIONS, action)) return `${action} is now ${RENAMED_ACTIONS[action]}; give the action as ${RENAMED_ACTIONS[action]}`;
  if (!isAction(action)) return `${JSON.stringify(action)} is no action; the actions are ${Object.keys(ACTIONS).join(", ")}`;
  if (role === HUMAN_ROLE) return "the Human's own actions are not granted or revoked";
  if ((FIXED_HUMAN_ACTIONS as readonly string[]).includes(action)) return `${action} is the Human's alone (to ${ACTIONS[action]}), so no role is granted it`;
  if (change === "revoke" && (EVERY_ROLE as readonly string[]).includes(action)) return `${action} is what every role may do, so it is not revoked`;
  return null;
}

/**
 * Why an agent may not make this grant, or null when it may. No agent grants an action to its own
 * role, and none grants an action its own role does not hold, so no agent raises its own reach,
 * even through a role it created: the Human does that with the command line.
 */
export function agentGrantRefusal(actor: Actor, role: RoleName, action: Action, changes: readonly RoleActionChange[]): string | null {
  const own = roleOf(actor);
  if (actor.kind !== "agent" || own === null) return null;
  if (own === role) return `an agent does not grant actions to its own role; the Human grants ${action} to the ${role} with \`${runningName()} role grant ${role} ${action}\``;
  if (!effectiveActions(own, changes).has(action)) return `the ${own} does not hold ${action}, so it does not grant it; the Human grants it with \`${runningName()} role grant ${role} ${action}\``;
  return null;
}

/** True for one of the Human's steps the command line runs only on a terminal after a typed yes. */
export function isHumanStep(action: Action): boolean {
  return HUMAN_STEPS.includes(action);
}

function named(role: RoleName): string {
  return role === HUMAN_ROLE ? "the Human" : `the ${role}`;
}

/** What a consultant may take, whatever its grants say: it reads, and advises through notes on an issue. */
const CONSULTANT_ACTIONS: readonly Action[] = [...EVERY_ROLE, "issue.note"];

/** Why a consultant `role` neither takes nor is granted `action`, or null for one it keeps. */
export function consultantRefusal(role: RoleName, action: string): string | null {
  if ((CONSULTANT_ACTIONS as readonly string[]).includes(action)) return null;
  const what = isAction(action) ? ` (to ${ACTIONS[action]})` : "";
  return `the ${role} is a consultant, so it neither takes nor is granted ${action}${what}: it writes its analysis as a note on the issue (issue_note, kind note), and the planner decides`;
}

/**
 * Refuses `actor` unless its role may take `action` in a project with these `changes`. A
 * `consultant`, as the engine's record marks it, is refused every action but its own, grants or not.
 */
export function requirePermission(actor: Actor, action: Action, changes: readonly RoleActionChange[] = [], consultant = false): void {
  const role = roleOf(actor);
  const refusal = consultant && role !== null ? consultantRefusal(role, action) : null;
  if (refusal !== null) throw new HandlerError("refused", refusal);
  if (mayTake(actor, action, changes)) return;
  throw new HandlerError("refused", `${role === null ? "tmb" : named(role)} may not ${ACTIONS[action]} (${action})`);
}

// The door to everything that can refuse an outcome. Other engine folders import this folder only through this file.
export { detectChecks } from "./check-detection.ts";
export { type ActiveFreeze, frozenRefusal, requireNotFrozen } from "./freeze.ts";
export { CHECK_TIMEOUT_MS, type CheckCommandResult, overallResult, runCheck, runChecks } from "./checks.ts";
export { type Action, ACTIONS, agentGrantRefusal, consultantRefusal, DEFAULT_ROLES, defaultActions, effectiveActions, EVERY_ROLE, FIXED_HUMAN_ACTIONS, HUMAN_ROLE, isAction, isHumanStep, isRoleName, isShippedRole, mayTake, requirePermission, type RoleActionChange, roleChangeRefusal, type RoleName } from "./permissions.ts";
export { pushActorEnv, pushActorFrom } from "./push-actor.ts";
export { addToForeignHook, FOREIGN_GAP, foreignHooks, handCallLine, pushGateOffLine } from "./foreign-hooks.ts";
export { HUMAN_YES, humanOnlyStep, humanYesQuestion, notConfirmedRefusal, noTerminalRefusal, unattendedChangeRefusal } from "./human-only.ts";
export { installPushGate, installPushGates, otherProjectInRepo, pushGateGaps, removePushGate, removePushGates } from "./push-gate-hooks.ts";
export { repoTopOf } from "./pre-push-hook.ts";

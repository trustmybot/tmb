// The door to everything that can refuse an outcome. Other engine folders import this folder only through this file.
export { detectChecks } from "./check-detection.ts";
export { CHECK_TIMEOUT_MS, type CheckCommandResult, overallResult, runCheck, runChecks } from "./checks.ts";
export { type Action, ACTIONS, agentGrantRefusal, DEFAULT_ROLES, defaultActions, effectiveActions, EVERY_ROLE, HUMAN_ROLE, isAction, isRoleName, isShippedRole, requirePermission, roleChangeRefusal } from "./permissions.ts";
export { pushActorEnv } from "./push-actor.ts";

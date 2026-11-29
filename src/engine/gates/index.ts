// The door to everything that can refuse an outcome. Other engine folders import this folder only through this file.
export { detectChecks } from "./check-detection.ts";
export { CHECK_TIMEOUT_MS, type CheckCommandResult, overallResult, runChecks } from "./checks.ts";
export { MAIN_AGENT, UNNAMED_AGENT } from "./decide.ts";
export { type Action, ACTIONS, agentGrantRefusal, DEFAULT_ROLES, defaultActions, effectiveActions, EVERY_ROLE, HUMAN_ROLE, isAction, isRoleName, isShippedRole, requirePermission, roleChangeRefusal } from "./permissions.ts";
export { pushActorEnv } from "./push-actor.ts";
export { foreignHooks } from "./push-gate.ts";

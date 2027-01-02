// The entry point to everything that can refuse an outcome. Other engine folders import this folder only through this file.
export { detectChecks } from "./check-detection.ts";
export { type ActiveFreeze, frozenRefusal, requireNotFrozen } from "./freeze.ts";
export { CHECK_TIMEOUT_MS, type CheckCommandResult, overallResult, runCheck, runChecks } from "./checks.ts";
export { type Permission, PERMISSIONS, agentGrantRefusal, consultantRefusal, DEFAULT_ROLES, defaultPermissions, effectivePermissions, EVERY_ROLE, FIXED_HUMAN_PERMISSIONS, HUMAN_ROLE, isPermission, isHumanStep, isRoleName, isShippedRole, mayTake, requirePermission, type RolePermissionChange, roleChangeRefusal, type RoleName } from "./permissions.ts";
export { pushActorEnv, pushActorFrom } from "./push-actor.ts";
export { type AddedGate, addGateLine, addToForeignHook, FOREIGN_GAP, foreignHooks, handCallLine, pushGateOffLine } from "./foreign-hooks.ts";
export { HUMAN_YES, humanOnlyStep, humanYesQuestion, notConfirmedRefusal, noTerminalRefusal } from "./human-only.ts";
export { hasProject, installPushGate, installPushGates, otherProjectInRepo, projectElsewhereInWorktree, projectElsewhereLine, PUSH_GATE_NOT_WRITTEN, pushGateGaps, pushGateNothingWritten, removePushGate, removePushGates } from "./push-gate-hooks.ts";
export { type HeldPlace, machineTestPlaces, type PlacedRun, takeTestPlace, type TestPlaces, waitingForPlace } from "./test-places.ts";
export { hookPath, repoTopOf } from "./pre-push-hook.ts";
export { acceptedPrTestFile, acceptedPrTestResult, type BuildsOn, type CleanResult, comparePrTests, dropPrTestRefusal, JunitParseError, keepAcceptedPrTestResult, keepPrTestRefusal, keptCleanResult, keptHistoricalPrTestResult, keptOutcomesAt, keptPrTestRefusal, missingTests, type NamedOutcome, outcomesOfNames, parseJunit, PR_TESTS_TIMEOUT_MS, type PrTestRefusal, type PrTestRunContext, prTestRunContext, prTestRunContexts, type PrTestsComparison, refusedPrTestFile, regressionsText, REGRESSIONS_NAMED, runTestSuite, type SuiteRun, testRegressions, type TestOrigin, type TestOutcome, type TestOutcomes, type TestReport } from "./pr-tests.ts";

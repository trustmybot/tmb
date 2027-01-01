// The entry point to the engine's hook entry points: what answers the host's hooks and git's pre-push hook.
// hooks/ is the top engine layer; only the engine's entry, src/engine/index.ts, imports it, and only through this file.
export { type Decision, decide, decideClaimed, type EndedAgentReader, MAIN_AGENT, TMB_EVENT_TYPES, type TmbEvent, type TmbEventType, UNNAMED_AGENT } from "./decide.ts";
export { mainAgentStop, mainAgentTurn, mainSessionEnd, recordTurnUsage, type RoleStart, sessionInUse, type SessionReader, type SessionReading, sessionWake, sessionWakeFile, startsRole } from "./main-session.ts";
export { endLostStart, inLocalRoleStart, keepStartProcesses, recordHostRun, ROLE_START_VARIABLES, roleStartEnvironment, roleStartOf, roleStartProjectOf, withoutRoleStartVariables, withoutSessionMarkers } from "./host-run.ts";
export { type MissingRequests, type RequestReading, requestsUnderModel, type RunRequest } from "./model-request.ts";
export { startableSpawns } from "./spawn-candidates.ts";
export { judgePush, NO_RECORD, parsePushRefs, type PushRef } from "./push-gate.ts";
export {
  ATTRIBUTION_HEADING,
  AWAITING_REVIEW_HEADING,
  CLOSED_ISSUE_TASKS_HEADING,
  DOCTOR_HEADING,
  EMPTY_SETTINGS_HEADING,
  HOST_FILES_HEADING,
  LEFTOVERS_HEADING,
  MERGED_FEATURE_TASKS_HEADING,
  PULL_REQUESTS_ENDED_HEADING,
  reviewerRole,
  sessionRole,
  sessionStartContext,
  type SessionStartTexts,
  UNATTENDED_SECTION,
  UNATTENDED_VARIABLE,
} from "./session-start.ts";
export { HOST_NOTE_HEADING, plannerRole, type PlannerGuidanceOptions } from "./planner-guidance.ts";

// The entry point to the running program: its runtime, the command shape every command follows, argument
// parsing, help and usage errors, and the terminal. Other cli folders import this folder only
// through this file.
export { count, isParseArgsError, noArguments, only, parseWithJson, words } from "./arguments.ts";
export { type Approved, type Command, GROUP_HEADINGS, HIDDEN, REMOVED, HIDDEN_HEADING, listed, type Output, ParsedCommand, UsageError } from "./command.ts";
export { leftOldBotob } from "./botob-clean-up.ts";
export { BOTOB_COMPLETION_COMMAND, completeBotobEnrollment, startBotobCompletion } from "./botob-completion.ts";
export { prepareDirectBotobEnrollment } from "./botob-direct-enrollment.ts";
export { GROUP_POSTS_CAPABILITY, hasBotobGroups, prepareBotobGroupPosts, prepareCodexGroupPosts } from "./botob-group-posts.ts";
export { ChatRefusal, type KeptRefusal, refusalText, registrationOf, waitsUntil } from "./botob-refusals.ts";
export { resolveBotobHome } from "./botob-home.ts";
export { botobOnPath } from "./botob-on-path.ts";
export { askingCommand, botobAtStart, botobInstallCommand, botobRepair, comesWithBotob, earlierApproval, type FailedBotobUpdate, isSameBotobCause, writerLockRemedy } from "./botob-repair.ts";
export { botobFileProblem, botobProgramIdentity, botobWriterLockedSince, botobWriterLockPath, inspectBotobRuntime, type RuntimePorts } from "./botob-runtime.ts";
export { consumeBotobEnrollmentResult, hasBotobRoleMarkers, prepareBotobEnrollment } from "./botob-lifecycle.ts";
export { type EnrollmentApproval, enrollmentApproval, managedBotobProvider, type ServiceCredential, serviceCredential } from "./botob-provider.ts";
export type { DoctorEnv } from "./doctor-env.ts";
export { actionUsage, asksHelp, colourOn, detailHelpText, type HelpGroup, OTHER_NAMES, Paint, shortHelpText, unknownCommandText } from "./help.ts";
export { real, whichOn } from "./path-lookup.ts";
export { isFolderName, projectAt, projectHome } from "./project-home.ts";
export { type ProcessPorts, Runtime, STOP_SIGNALS } from "./runtime.ts";
export type { Ask } from "./terminal.ts";
export { writeUsageError } from "./usage-error.ts";
export { HUMAN } from "../../engine/index.ts";
export { type BotobUpdatePorts, setupBotobForTerminal, updateBotobAlone, updateManagedBotob } from "./botob-setup.ts";

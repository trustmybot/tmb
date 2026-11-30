// The door to the running program: its runtime, the command shape every command follows, argument
// parsing, help and usage errors, and the terminal. Other cli folders import this folder only
// through this file.
export { isParseArgsError, noArguments, only, optionValue, parseWithJson, words } from "./arguments.ts";
export { type Command, GROUP_HEADINGS, HIDDEN, HIDDEN_HEADING, HUMAN, listed, type Output, ParsedCommand, UsageError } from "./command.ts";
export type { DoctorEnv } from "./doctor-env.ts";
export { actionUsage, asksHelp, colourOn, detailHelpText, type HelpGroup, OTHER_NAMES, Paint, shortHelpText, unknownCommandText } from "./help.ts";
export { isFolderName, projectAt, projectHome } from "./project-home.ts";
export { type ProcessPorts, Runtime } from "./runtime.ts";
export type { Ask } from "./terminal.ts";
export { writeUsageError } from "./usage-error.ts";

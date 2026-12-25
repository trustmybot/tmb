// The entry point to one call of the command line: the table of commands, the user-only gate,
// and the run that ties them. The cli's entry imports this folder
// only through this file.
export { CommandLine } from "./command-line.ts";
export { CommandTable } from "./registry.ts";

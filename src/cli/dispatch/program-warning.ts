// One line before a command typed with another program than the one the project's wiring calls
// (docs/architecture/ENGINE.md rule 1): the command still runs, and the line says what to type.

/**
 * The commands that say no such line: init and remove move or unwire the project, mcp and hook
 * are the wiring's own calls, after-session-start is a hook's own, help and version are about the program, not the project, update,
 * code-graph, place-code-graph and look-for-update change the running program itself, purge removes tmb's own data, and graph,
 * removed, says its one line alone. BoToB completion only consumes a private hook result. pre-push still says it.
 */
const SILENT_COMMANDS: ReadonlySet<string> = new Set(["init", "remove", "mcp", "hook", "after-session-start", "complete-botob-enrollment", "help", "version", "update", "purge", "graph", "code-graph", "botob", "place-code-graph", "look-for-update"]);

/** Whether `command` may say the line; the silent ones never read the wiring. */
export function mayWarnOtherProgram(command: string): boolean {
  return !SILENT_COMMANDS.has(command);
}

/**
 * The line to write before `command` runs under the program `running` in a project whose wiring
 * calls `wired`; null when they are the same, the project wires none, or the command says none.
 */
export function otherProgramLine(command: string, running: string, wired: string | null): string | null {
  if (wired === null || wired === running || !mayWarnOtherProgram(command)) return null;
  return `This project runs ${wired}; you ran ${running}. Use \`${wired} ${command}\`, or \`${running} init\` to move the project to ${running}.`;
}

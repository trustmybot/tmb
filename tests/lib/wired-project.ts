// What an init leaves of the engine's side in a project, for a test of a module above the engine:
// the record names the program that wired it, and git's pre-push hook runs the push gate. The host's
// own files are the test's to write.
import path from "node:path";
import { writeText } from "./project.ts";
import { addedLine } from "../../src/engine/gates/foreign-hooks.ts";
import { installPushGate, installPushGates, type RepoPolicies, type Store, tieProgram } from "../../src/engine/index.ts";

/** Claude Code's session-start hook as init wires it, in the project's local settings. */
export function wireRoleHook(project: string): void {
  const command = `"${process.execPath}" "/tmb/src/cli/index.ts" hook session-start-role`;
  writeText(path.join(project, ".claude", "settings.local.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command }] }] } }));
}

/** What a session start says beside the refresh while the push gate is off in a repo with another tool's hook. */
export { pushGateOffLine } from "../../src/engine/index.ts";

/** Another tool's pre-push hook with tmb's added line first, as `init --add-push-gate` leaves it. */
export function hookWithGateFirst(project: string): string {
  return `#!/bin/sh\n${addedLine("tmb", project, project)}\nexec lefthook run pre-push\n`;
}

export function wireProject(project: { dir: string; store: Store }, wiring: { program: string; version: string; command: readonly string[]; repos?: RepoPolicies }): void {
  if (wiring.repos === undefined) installPushGate(project.dir, wiring.command);
  else installPushGates(project.dir, wiring.repos, wiring.command);
  tieProgram(project.store, { kind: "human" }, { program: wiring.program, version: wiring.version, command: [...wiring.command] });
}

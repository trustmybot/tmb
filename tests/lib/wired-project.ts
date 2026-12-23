// What an init leaves of the engine's side in a project, for a test of a module above the engine:
// the record names the program that wired it, and git's pre-push hook runs the push gate. The host's
// own files are the test's to write.
import { installPushGate, type Store, tieProgram } from "../../src/engine/index.ts";

export function wireProject(project: { dir: string; store: Store }, wiring: { program: string; version: string; command: readonly string[] }): void {
  installPushGate(project.dir, wiring.command);
  tieProgram(project.store, { kind: "human" }, { ...wiring, command: [...wiring.command] });
}

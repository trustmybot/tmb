// A real host's files in a project, for a test of a module above the adapters whose command picks the
// hosts itself (`tmb remove`, `tmb uninstall`, `tmb hook`), so no made-up host can stand in. What each
// adapter writes is its own tests'.
import { adapterById, type HostFileConflict, writeConflictLog } from "../../src/adapters/index.ts";
import { adapter as codex } from "../../src/adapters/codex/index.ts";

export type RealHostId = "claude-code" | "codex" | "antigravity";

/** What the host's part of `tmb init` of `command` writes; Codex's entry goes in CODEX_HOME. */
export function setUpRealHost(id: RealHostId, projectDir: string, command: readonly string[]): void {
  adapterById(id).setup(projectDir, command);
}

/** A project wired for Codex in its own files, not yet moved to the entry all projects share. */
export function wireCodexInProject(projectDir: string, command: readonly string[]): void {
  codex.parts.toolServer.register(projectDir, command);
  codex.parts.hooksFile.install(projectDir, command);
}

/** The log init keeps of files of tmb's the Human edited. */
export function logConflicts(projectDir: string, conflicts: readonly HostFileConflict[]): void {
  writeConflictLog(projectDir, conflicts);
}

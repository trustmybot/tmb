// What every hook asks before BoToB's shared program takes its process's place, with the host's event still unread on its standard
// input: which process may act, which project the running host was opened in, and what the program is given of the chat.
import { realpathSync } from "node:fs";
import path from "node:path";
import type { HostAdapter } from "../../adapters/index.ts";
import { withoutHandOverVariables } from "../../engine/index.ts";
import type { Runtime } from "./runtime.ts";

/** How long such a hook may hold the chat before the program takes its place, counted from the start of its process. */
export const HOOK_LIMIT_MS = 2_000;

/** What Codex sets in the programs its sessions run; its adapter names no session variable. */
const CODEX_VARIABLES = ["CODEX_THREAD_ID", "CODEX_CI"];

/** What takes the place of the hook's process; `abandon` removes what was left for it when it cannot. */
export type HandOver = { file: string; args: string[]; env: Record<string, string>; abandon?: () => void };

/** The user's home folder when the process may act for a chat of its own host; null below a Codex session or without an absolute home. */
export function homeOfDirectChat({ env }: Runtime): string | null {
  return CODEX_VARIABLES.some((name) => env[name] !== undefined) || !env.HOME || !path.isAbsolute(env.HOME) ? null : realpathSync(env.HOME);
}

/**
 * The project the running host was opened in, by its real path, and whether it was opened in the project's own folder rather than a
 * subfolder or a worktree; null for no project or a host that does not name the folder. The hook's working folder does not count, as it
 * follows the agent. The record alone is not enough, as it keeps the first folder of a session that is resumed elsewhere.
 */
export function openedProject({ env }: Runtime, adapter: HostAdapter): { projectDir: string; isOwnFolder: boolean } | null {
  const opened = adapter.botobEnrollment?.openedFolder(env) ?? null;
  if (opened === null || !path.isAbsolute(opened)) return null;
  const folder = realpathSync(opened);
  const project = adapter.sessionProject?.(JSON.stringify({ cwd: folder })) ?? null;
  if (project === null || !path.isAbsolute(project)) return null;
  const projectDir = realpathSync(project);
  return { projectDir, isOwnFolder: projectDir === folder };
}

/** The environment of the program that takes the hook's place, which names the chat it acts for. */
export function handOverEnvironment({ env }: Runtime, chat: { home: string; botobHome: string; hostSessionId: string; projectDir: string }): Record<string, string> {
  const given = { ...withoutHandOverVariables(env), HOME: chat.home, BTB_HOME: chat.botobHome, BTB_MAIN_SESSION_ID: chat.hostSessionId, BTB_ENROLL_SCOPE: chat.projectDir };
  return Object.fromEntries(Object.entries(given).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

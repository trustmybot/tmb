// Waking an idle planner session (docs/architecture/COMMUNICATION.md, section 7): its host watches one file of its own under .tmb/wake,
// and a request writes there, so nothing runs while the session waits. Only a host that watches it has the folder.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_DIR_NAME } from "../platform/index.ts";
import type { Session, Store } from "../record/index.ts";
import { plannerSessionsNow, type SessionSigns } from "./open-sessions.ts";

/** The name of every session's wake file, which the host's hook matches. */
export const WAKE_FILE = "tmb-wake";

const wakeRoot = (projectDir: string): string => path.resolve(projectDir, PROJECT_DIR_NAME, "wake");

/** The session's own folder; null when the host's id for it is no plain name, which could lead out of the root. */
function wakeFolder(projectDir: string, hostSessionId: string): string | null {
  return /^[\w-][\w.-]*$/.test(hostSessionId) && !hostSessionId.includes("..") ? path.join(wakeRoot(projectDir), hostSessionId) : null;
}

/** Makes the folder of the session's wake file and returns the file's path; null when its id makes no path. Removes the folders the host's ended sessions left. */
export function openWakeFile(store: Store, projectDir: string, { host, hostSessionId }: Session): string | null {
  const folder = wakeFolder(projectDir, hostSessionId);
  if (folder === null) return null;
  mkdirSync(folder, { recursive: true });
  for (const left of readdirSync(wakeRoot(projectDir))) {
    if (left !== hostSessionId && (store.sessionOf(host, left)?.endedAt ?? null) !== null) endWakeFile(projectDir, left);
  }
  return path.join(folder, WAKE_FILE);
}

/** Removes the session's wake folder. Never throws: a later session start removes what stays. */
export function endWakeFile(projectDir: string, hostSessionId: string): void {
  const folder = wakeFolder(projectDir, hostSessionId);
  try {
    if (folder !== null) rmSync(folder, { recursive: true, force: true });
  } catch {
    // Left for a later session start.
  }
}

/**
 * Wakes the open session that request `id` is with now. One to all wakes none while an open session other than the sender is
 * at work, else the one active last of those whose host watches a wake file. Call it once the act is
 * committed. Never throws: a message that wakes nobody waits for the next turn.
 */
export function wakeFor(store: Store, projectDir: string, id: string, sender: string | null, signs: SessionSigns): void {
  try {
    const { heldBy, toSession } = store.messages.get(id)!;
    const target = heldBy ?? toSession;
    const { open, isAtWork, lastEventAt } = plannerSessionsNow(store, sender, signs);
    const others = open.filter((session) => session.id !== sender);
    if (target === null && others.some(isAtWork)) return;
    const folders = others
      .filter((session) => target === null || session.id === target)
      .sort((a, b) => lastEventAt(b).localeCompare(lastEventAt(a)))
      .flatMap(({ hostSessionId }) => wakeFolder(projectDir, hostSessionId) ?? [])
      .filter((folder) => existsSync(folder));
    if (folders[0] !== undefined) writeFileSync(path.join(folders[0], WAKE_FILE), new Date().toISOString());
  } catch {
    // The message is in the record, and is told at the session's next turn.
  }
}

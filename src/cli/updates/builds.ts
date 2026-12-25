// The builds a program keeps beside its installed file, and the sessions that use them
// (trustmybot/tmb#159, #160). Each kept build lives in its own folder under the program's state
// folder, named by its version; each running session's entry names the build it started with. Each
// install deletes the old builds no running session uses; `tmb doctor --fix` deletes what is left on a yes.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/** Where a program keeps its old builds, one folder per version. */
export const BUILDS_DIR = "builds";
/** Where a program keeps one entry per running session, named by its process id. */
export const SESSIONS_DIR = "sessions";

/** A session's entry: its process, its project, the build it runs, the version of its front, the code-graph versions it loaded and why it waits for another, when it says. */
export type SessionEntry = { file: string; pid: number; project: string; startedAt: string | null; build: string | null; front: string | null; codeGraph: string | null; codeGraphs: string[]; waitReason: string | null; moveError: string | null; frontError: string | null };

/** A kept build: its version, its folder, its size and the running sessions that still use it. */
export type KeptBuild = { version: string; dir: string; bytes: number; usedBy: SessionEntry[] };

const VERSION_NAME = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export function buildsDir(stateDir: string): string {
  return path.join(stateDir, BUILDS_DIR);
}

export function sessionsDir(stateDir: string): string {
  return path.join(stateDir, SESSIONS_DIR);
}

function readdirSafe(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

/** Every session entry that can be read, alive or not. */
export function sessionEntries(stateDir: string): SessionEntry[] {
  const dir = sessionsDir(stateDir);
  const entries: SessionEntry[] = [];
  for (const name of readdirSafe(dir).filter((entry) => entry.endsWith(".json"))) {
    const file = path.join(dir, name);
    try {
      const entry = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      if (typeof entry.pid !== "number" || typeof entry.project !== "string") continue;
      entries.push({
        file,
        pid: entry.pid,
        project: entry.project,
        startedAt: typeof entry.startedAt === "string" ? entry.startedAt : null,
        build: typeof entry.build === "string" ? entry.build : null,
        front: typeof entry.front === "string" ? entry.front : null,
        codeGraph: typeof entry.codeGraph === "string" ? entry.codeGraph : null,
        codeGraphs: Array.isArray(entry.codeGraphs) ? entry.codeGraphs.filter((version) => typeof version === "string") : [],
        waitReason: typeof entry.waitReason === "string" ? entry.waitReason : null,
        moveError: typeof entry.moveError === "string" ? entry.moveError : null,
        frontError: typeof entry.frontError === "string" ? entry.frontError : null,
      });
    } catch {
      // An entry being written, or one that is not tmb's: not a session to count.
    }
  }
  return entries;
}

/** How a session's front is named when its entry names no version. */
const OLDER_FRONT = "an older build";
/** What a session whose front stays is told: it asks for nothing. */
const KEEPS_WORKING = "the session keeps working, and gets the rest of the new build when the host is next restarted";
/** How a front of an earlier build ended the reason it recorded: with advice to move it by hand. */
const RECORDED_ADVICE = /; to move it, .*$/s;

/** What is added to why a session's engine waits, when its front will not follow the engine. */
export const OLDER_FRONT_STAYS = `; its front stays on ${OLDER_FRONT} even then: ${KEEPS_WORKING}`;

/** The front of a session whose engine runs the installed build: what it runs, and why it does not run that build. */
export function lateFront(entry: { front?: string | null; frontError?: string | null }): { front: string; reason: string } {
  if (!entry.front) return { front: OLDER_FRONT, reason: KEEPS_WORKING };
  if (!entry.frontError) return { front: entry.front, reason: "it moves once no call is running" };
  return { front: entry.front, reason: `it could not move (${entry.frontError.replace(RECORDED_ADVICE, "")}); ${KEEPS_WORKING}` };
}

/** The size of a file or folder, in bytes; what cannot be read counts as nothing. */
export function sizeOf(target: string): number {
  const stat = statSync(target, { throwIfNoEntry: false });
  if (!stat) return 0;
  if (!stat.isDirectory()) return stat.size;
  return readdirSafe(target).reduce((total, name) => total + sizeOf(path.join(target, name)), 0);
}

/** Every build kept on disk, oldest version name first, with the running sessions that use it. */
export function keptBuilds(stateDir: string, isRunning: (pid: number) => boolean): KeptBuild[] {
  const live = sessionEntries(stateDir).filter((entry) => isRunning(entry.pid));
  return readdirSafe(buildsDir(stateDir))
    .filter((name) => VERSION_NAME.test(name) && (statSync(path.join(buildsDir(stateDir), name), { throwIfNoEntry: false })?.isDirectory() ?? false))
    .map((version) => {
      const dir = path.join(buildsDir(stateDir), version);
      return { version, dir, bytes: sizeOf(dir), usedBy: live.filter((entry) => entry.build === version) };
    });
}

/**
 * The kept builds an install may delete: those no running session uses. None while the entry of a running
 * session cannot be read, as it may name any of them.
 */
export function deletableBuilds(stateDir: string, isRunning: (pid: number) => boolean): KeptBuild[] {
  const dir = sessionsDir(stateDir);
  const read = new Set(sessionEntries(stateDir).map((entry) => entry.file));
  const unread = readdirSafe(dir).filter((name) => name.endsWith(".json") && !read.has(path.join(dir, name)));
  // An entry is named by its process id.
  if (unread.some((name) => !/^\d+\.json$/.test(name) || isRunning(Number.parseInt(name, 10)))) return [];
  return keptBuilds(stateDir, isRunning).filter((build) => build.usedBy.length === 0);
}

/** A size as a person reads it: 512 B, 3.4 KB, 120 MB. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

export { isProcessRunning } from "../../engine/index.ts";

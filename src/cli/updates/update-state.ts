// The updater's files on disk: the shapes of a kept build's record and a session's lease, their
// checksum, and reads and writes that never leave a half-written file behind.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Channel, isProcessRunning } from "../../engine/index.ts";

export const IS_WINDOWS = process.platform === "win32";

/** A host's session as the host names it: the pair the record keys a session by. */
export type HostSession = { host: string; id: string };

/** The tool servers running on this machine for one project: the sessions their leases name, whether one names none, and the sessions that only leases of other projects name, left out when there are none. */
export type ProjectConnections = { sessions: HostSession[]; unnamed: boolean; elsewhere?: HostSession[] };

/**
 * A running session, one per tool server process: its project, the build it runs, and how the
 * Human knows it: the folder, the title they gave it, and when it started.
 */
export type Lease = {
  pid: number;
  project: string;
  startedAt: string;
  /** The version of the build the session runs, as `tmb doctor` reads it (src/cli/updates/builds.ts); a lease written before trustmybot/tmb#159 names none. */
  build?: string;
  /** The version of the front that holds the host's connection; a lease from a build whose front could not replace itself names none. */
  front?: string;
  /** The code-graph version the session's engine loaded; none for an engine that names none. */
  codeGraph?: string | null;
  /** Every code-graph version the session's processes loaded, those of replaced engines still at work included: none of these copies is deleted. */
  codeGraphs?: string[];
  /** The host and its own id for the session that started the tool server, when the host names it at the server's start; the record's session is the one of that pair. A lease from an older build, or of a host that names none then, has none. */
  hostSession?: HostSession;
  /** The host sessions named by tool calls on this server, when the host names no session at the server's start. Absent on a lease from an older build or before the first named call. */
  hostSessions?: HostSession[];
  /** The title the Human gave the session, when the host passes it. */
  title?: string | null;
  /** The processes above the tool server, nearest first, so a hook of the same session can find it. */
  ancestors?: number[];
  /** Why the session could not move to the installed build, when it tried and failed. */
  moveError?: string | null;
  /** Why the session waits for the installed build instead of moving to it, as one short line; cleared once it moves. A lease from an older build names none. */
  waitReason?: string | null;
  /** Why the front stays although its engine moved to the installed build. */
  frontError?: string | null;
};

/** A kept build. `from` is the version that kept it: a reinstall of another version drops it. */
export type Staged = { version: string; channel: Channel; from: string; file: string; sha256: string };

export function sha256Of(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

export function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

export function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2) + "\n");
  renameSync(temp, file);
}

export function readFileSafe(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

export function readdirSafe(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

export const isRunning = isProcessRunning;

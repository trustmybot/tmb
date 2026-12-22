// A file of tmb's the Human edited is kept as theirs at an update (trustmybot/tmb#461). tmb init and the
// session-start refresh both leave one log in the project's .tmb folder naming each such file and the two
// ways to settle it; init exits 1 while it holds any, and the session start names them for the planner,
// who asks the Human. A run with none deletes the log. The file on disk is the truth: the record keeps nothing.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { INIT_CONFLICTS_LOG_NAME, PROJECT_DIR_NAME } from "../../engine/index.ts";
import type { HostFileConflict } from "../host-adapter.ts";
import { listed } from "./record.ts";


/** The log's path as the Human sees it from the project folder. */
export const CONFLICT_LOG_SHOWN = `${PROJECT_DIR_NAME}/${INIT_CONFLICTS_LOG_NAME}`;

/** From this many files on, the session start counts them and points to the log instead of naming each. */
const NAMED_AT_MOST = 4;

const STILL_SHIPPED = "this version still ships it";
const NO_LONGER_SHIPPED = "this version no longer ships it";
const SETTLE =
  "to settle it, delete the file and run tmb init --host <host> again to take tmb's version back, or delete tmb's marker line (the one opening `# Written by tmb`) to keep it as yours, and tmb never touches it again.";
const LINE = new RegExp(`^(.+): (?:${STILL_SHIPPED}|${NO_LONGER_SHIPPED}); `);

export function conflictLogPath(projectDir: string): string {
  return path.join(projectDir, PROJECT_DIR_NAME, INIT_CONFLICTS_LOG_NAME);
}

function conflictLine(conflict: HostFileConflict): string {
  return `${conflict.file}: ${conflict.shipped ? STILL_SHIPPED : NO_LONGER_SHIPPED}; ${SETTLE}${conflict.host === undefined ? "" : ` [host: ${conflict.host}]`}`;
}

/** Writes the log, one line per conflict; with none, deletes the log if it exists. */
export function writeConflictLog(projectDir: string, conflicts: readonly HostFileConflict[]): void {
  const file = conflictLogPath(projectDir);
  if (conflicts.length === 0) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${conflicts.map(conflictLine).join("\n")}\n`);
}

/** The conflicts recorded by the last setup, including the host that checked each file. */
export function readConflictLog(projectDir: string): HostFileConflict[] {
  try {
    return readFileSync(conflictLogPath(projectDir), "utf8").split("\n").flatMap((line) => {
      const match = LINE.exec(line);
      if (!match) return [];
      const host = / \[host: ([a-z0-9-]+)\]$/.exec(line)?.[1];
      return [{ file: match[1]!, shipped: line.startsWith(`${match[1]}: ${STILL_SHIPPED};`), ...(host === undefined ? {} : { host }) }];
    });
  } catch {
    return [];
  }
}

/** The files the log names, in its order; none when there is no log or it cannot be read. */
export function conflictLogFiles(projectDir: string): string[] {
  const file = conflictLogPath(projectDir);
  if (!existsSync(file)) return [];
  try {
    return readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line) => {
        const match = LINE.exec(line);
        return match ? [match[1]!] : [];
      });
  } catch {
    return [];
  }
}

/** The session start's line while the log names any file, for the planner to ask the Human; null when it names none. Never throws. */
export function conflictLogLine(projectDir: string): string | null {
  const files = conflictLogFiles(projectDir);
  if (files.length === 0) return null;
  if (files.length > NAMED_AT_MOST) return `tmb kept ${files.length} files of its own the Human edited; ${CONFLICT_LOG_SHOWN} names them and how to settle each: ask the Human which way.`;
  const one = files.length === 1;
  return `tmb kept ${one ? "a file" : "files"} of its own the Human edited: ${listed(files)}; ${CONFLICT_LOG_SHOWN} says how to settle ${one ? "it" : "each"}: ask the Human which way.`;
}

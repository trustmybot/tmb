// What tmb init leaves for the planner: a step of init that failed without stopping it is kept in a small file in
// the project's .tmb folder, written anew at each init and deleted by one with no problem. The planner's session
// start names each with its fix, beside what its own host still needs, which is looked up anew at each start.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isObject, oneLineText, PROJECT_DIR_NAME, withoutKeys } from "../../engine/index.ts";
import type { Leftover } from "../host-adapter.ts";

/** init's detailed log and the file of its problems, as the user sees them from the project folder. */
export const INIT_LOG_SHOWN = `${PROJECT_DIR_NAME}/init.log`;
export const INIT_PROBLEMS_SHOWN = `${PROJECT_DIR_NAME}/init-problems.json`;

/** From more leftovers than this, the session start counts the rest and points to the log. */
const NAMED_AT_MOST = 3;
/** The longest text of a problem or a fix, so an error that quotes a whole file does not fill the session start; init's log holds it whole. */
const TEXT_MAX = 300;

const problemsFile = (projectDir: string): string => path.join(projectDir, INIT_PROBLEMS_SHOWN);

function cut(text: string): string {
  const line = oneLineText(withoutKeys(text));
  return line.length <= TEXT_MAX ? line : `${line.slice(0, TEXT_MAX - 1)}…`;
}

/** Keeps the problems of this init, each on one line and with no key in it; with none, deletes the file if it exists. */
export function writeInitProblems(projectDir: string, problems: readonly Leftover[]): void {
  const file = problemsFile(projectDir);
  if (problems.length === 0) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(problems.map(({ problem, fix }) => ({ problem: cut(problem), fix: cut(fix) })), null, 2)}\n`);
}

/** The problems of the last init; none when there is no file or it cannot be read. */
export function readInitProblems(projectDir: string): Leftover[] {
  try {
    const kept: unknown = JSON.parse(readFileSync(problemsFile(projectDir), "utf8"));
    if (!Array.isArray(kept)) return [];
    return kept.flatMap((entry) => (isObject(entry) && typeof entry.problem === "string" && typeof entry.fix === "string" ? [{ problem: entry.problem, fix: entry.fix }] : []));
  } catch {
    return [];
  }
}

/**
 * The planner's text on what is left from setting tmb up, in versions that name fewer and fewer, the fullest first,
 * so the session start takes the first that fits: the problems of the last init, then what `ofHost` finds the
 * session's own host still needs, which takes the user's yes and so is left out of an `unattended` run. None with nothing left. Never throws.
 */
export function leftoversTexts(projectDir: string, unattended: boolean, ofHost: (projectDir: string) => readonly Leftover[] = () => []): string[] {
  let host: readonly Leftover[] = [];
  try {
    if (!unattended) host = ofHost(projectDir);
  } catch {
    // A session start never fails over what a host still needs.
  }
  const left = [...readInitProblems(projectDir), ...host];
  if (left.length === 0) return [];
  const lines = left.map(({ problem, fix }) => `- ${oneLineText(problem)} Fix: ${oneLineText(fix)}`);
  const log = existsSync(path.join(projectDir, INIT_LOG_SHOWN)) ? [`The last init's log: ${INIT_LOG_SHOWN}`] : [];
  const most = Math.min(lines.length, NAMED_AT_MOST);
  return Array.from({ length: most + 1 }, (_, fewer) => {
    const named = most - fewer;
    const more = lines.length - named;
    const list = [...lines.slice(0, named), ...(more > 0 ? [`- and ${more} more`] : [])];
    return ["Settle these with the user; never ask them to debug.", list.join("\n"), ...log].join("\n\n");
  });
}

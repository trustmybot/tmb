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
/**
 * The most bytes of a problem and of its fix, so that one, with its heading, fits whole in the smallest room a host
 * leaves the state, a local planner's on Codex; init's log holds an error that is longer.
 */
const PROBLEM_MAX_BYTES = 110;
const FIX_MAX_BYTES = 130;

/** A problem init keeps; `agentFiles` marks one of a host's agent files that could not be written, which every later init tries again. */
type InitProblem = Leftover & { readonly agentFiles?: true };

const problemsFile = (projectDir: string): string => path.join(projectDir, INIT_PROBLEMS_SHOWN);

function cut(text: string, maxBytes: number): string {
  const line = oneLineText(withoutKeys(text));
  if (Buffer.byteLength(line, "utf8") <= maxBytes) return line;
  const characters = [...line];
  while (Buffer.byteLength(`${characters.join("")}…`, "utf8") > maxBytes) characters.pop();
  return `${characters.join("")}…`;
}

/** Keeps the problems of this init, each on one line and with no key in it; with none, deletes the file if it exists. */
export function writeInitProblems(projectDir: string, problems: readonly InitProblem[]): void {
  const file = problemsFile(projectDir);
  if (problems.length === 0) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(problems.map(({ problem, fix, host, agentFiles }) => ({ problem: cut(problem, PROBLEM_MAX_BYTES), fix: cut(fix, FIX_MAX_BYTES), host, agentFiles })), null, 2)}\n`);
}

/** The problems of the last init; none when there is no file or it cannot be read. */
export function readInitProblems(projectDir: string): InitProblem[] {
  try {
    const kept: unknown = JSON.parse(readFileSync(problemsFile(projectDir), "utf8"));
    if (!Array.isArray(kept)) return [];
    return kept.flatMap((entry) => (isObject(entry) && typeof entry.problem === "string" && typeof entry.fix === "string" ? [{ problem: entry.problem, fix: entry.fix, ...(typeof entry.host === "string" ? { host: entry.host } : {}), ...(entry.agentFiles === true ? { agentFiles: true as const } : {}) }] : []));
  } catch {
    return [];
  }
}

/**
 * The planner's text on what is left from setting tmb up, in versions that name fewer and fewer, the fullest first and
 * the last with one, so the session start takes the first that fits; the rest are counted, and the planner reads them in
 * the log. They are the problems of the last init, then what `ofHost` finds the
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
  const hasLog = existsSync(path.join(projectDir, INIT_LOG_SHOWN));
  const most = Math.min(lines.length, NAMED_AT_MOST);
  return Array.from({ length: most }, (_, fewer) => {
    const named = most - fewer;
    const more = lines.length - named;
    const rest = more > 0 ? [`- and ${more} more: read them in ${hasLog ? INIT_LOG_SHOWN : INIT_PROBLEMS_SHOWN} now and name them to the user.`] : [];
    const log = more === 0 && hasLog ? [`The last init's log: ${INIT_LOG_SHOWN}`] : [];
    return ["Settle these with the user; never ask them to debug.", [...lines.slice(0, named), ...rest].join("\n"), ...log].join("\n\n");
  });
}

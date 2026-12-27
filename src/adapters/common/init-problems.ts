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
/** The most bytes of a problem's fix, which tmb words itself. */
const FIX_MAX_BYTES = 130;
/** The most bytes of a problem the session start shows, the longest first; the file keeps each problem whole. */
const SHOWN_BYTES = [600, 200] as const;
/**
 * The same for the last version, which names one problem: it fits, with its heading, in the smallest room a host
 * leaves the state, an attended planner's on Codex.
 */
const LEAST_SHOWN_BYTES = 110;

/** A problem init keeps; `agentFiles` marks one of a host's agent files that could not be written, which every later init tries again. */
type InitProblem = Leftover & { readonly agentFiles?: true };

const problemsFile = (projectDir: string): string => path.join(projectDir, INIT_PROBLEMS_SHOWN);

const bytesOf = (text: string): number => Buffer.byteLength(text, "utf8");

/** How many of `characters`, from the first on, fit in `maxBytes`. */
function countWithin(characters: readonly string[], maxBytes: number): number {
  let bytes = 0;
  const over = characters.findIndex((character) => (bytes += bytesOf(character)) > maxBytes);
  return over === -1 ? characters.length : over;
}

/** The start of `text` within `maxBytes`, its cut marked. */
function startOf(text: string, maxBytes: number): string {
  if (bytesOf(text) <= maxBytes) return text;
  // A UTF-16 code unit takes a byte or more, so no more of them than `maxBytes` can fit.
  const characters = [...text.slice(0, maxBytes)];
  return `${characters.slice(0, countWithin(characters, maxBytes - bytesOf("…"))).join("")}…`;
}

/** The end of `text` within `maxBytes`, its cut marked; empty where the mark alone does not fit. */
function endOf(text: string, maxBytes: number): string {
  if (bytesOf(text) <= maxBytes) return text;
  if (maxBytes < bytesOf("…")) return "";
  const backwards = [...text.slice(-maxBytes)].reverse();
  return `…${backwards.slice(0, countWithin(backwards, maxBytes - bytesOf("…"))).reverse().join("")}`;
}

/** Both ends of `text` within `maxBytes`, the cut in its middle marked. */
function endsOf(text: string, maxBytes: number): string {
  if (bytesOf(text) <= maxBytes) return text;
  const start = startOf(text, Math.floor(maxBytes / 2)).slice(0, -1);
  return `${start}${endOf(text, maxBytes - bytesOf(start))}`;
}

/** A run of text with no space, quote or parenthesis in it, which may be a path. */
const WORD = /[^\s'"`()]+/gu;
const SEPARATOR = /[\\/]/u;
/** What a problem's text ends with where it says what to do, which its fix says too. */
const ADVICE = /(?:; fix it, then run tmb again|\. Run `[^`]+` to write them again)\.$/u;

/** The path a word starts with: parts joined by separators, without the separators after its last part; undefined for none. */
function pathIn(word: string): string | undefined {
  let end = word.length;
  while (end > 0 && SEPARATOR.test(word[end - 1]!)) end -= 1;
  const found = word.slice(0, end);
  return SEPARATOR.test(found) ? found : undefined;
}

/** `text` with each path in it shortened. */
function withShortPaths(text: string): string {
  return text.replace(WORD, (word) => {
    const found = pathIn(word);
    return found === undefined ? word : `${shortPath(found)}${word.slice(found.length)}`;
  });
}

/** The last path in `text` that names a file, and where it starts; no address, and no two words with one separator. */
function lastFile(text: string): { path: string; index: number } | undefined {
  return [...text.matchAll(WORD)]
    .flatMap(({ 0: word, index }) => {
      const found = pathIn(word);
      return found === undefined ? [] : [{ path: found, index }];
    })
    .findLast(({ path: found }) => !found.includes("://") && /^[~.…\\/]|^[A-Za-z]:|[\\/].*[\\/]/u.test(found));
}

/** A path by its last folder and its name; an address, or a path no longer than that, as it is. */
function shortPath(whole: string): string {
  const parts = whole.split(/[\\/]/u);
  return whole.includes("://") || parts.length <= 3 ? whole : `…/${parts.slice(-2).join("/")}`;
}

/**
 * A problem's text within `maxBytes`, with the name of its file and the end of its reason: the folders above the
 * file go first, then the advice its fix repeats, then the start of the text before the file, then the middle of the text after it.
 */
function shortened(problem: string, maxBytes: number): string {
  if (bytesOf(problem) <= maxBytes) return problem;
  const paths = withShortPaths(problem);
  if (bytesOf(paths) <= maxBytes) return paths;
  const text = paths.replace(ADVICE, ".");
  if (bytesOf(text) <= maxBytes) return text;
  const file = lastFile(text);
  if (file === undefined) return endsOf(text, maxBytes);
  const name = endOf(file.path, Math.floor(maxBytes / 2));
  const [before, after] = [text.slice(0, file.index), text.slice(file.index + file.path.length)];
  const room = maxBytes - bytesOf(name);
  const reason = bytesOf(after) <= room ? after : endsOf(after, room - Math.min(bytesOf(before), Math.floor(room / 3)));
  return `${endOf(before, room - bytesOf(reason))}${name}${reason}`;
}

/** Keeps the problems of this init, each whole on one line and with no key in it; with none, deletes the file if it exists. */
export function writeInitProblems(projectDir: string, problems: readonly InitProblem[]): void {
  const file = problemsFile(projectDir);
  if (problems.length === 0) {
    rmSync(file, { force: true });
    return;
  }
  const kept = (text: string) => oneLineText(withoutKeys(text));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(problems.map(({ problem, fix, host, agentFiles }) => ({ problem: kept(problem), fix: startOf(kept(fix), FIX_MAX_BYTES), host, agentFiles })), null, 2)}\n`);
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
 * the log. A long problem is shown shorter from one version to the next, and then says where its whole line is.
 * They are the problems of the last init, then what `ofHost` finds the
 * session's own host still needs, which takes the user's yes and so is left out of an `unattended` run. None with nothing left. Never throws.
 */
export function leftoversTexts(projectDir: string, unattended: boolean, ofHost: (projectDir: string) => readonly Leftover[] = () => []): string[] {
  let host: readonly Leftover[] = [];
  try {
    if (!unattended) host = ofHost(projectDir);
  } catch {
    // A session start never fails over what a host still needs.
  }
  const problems = readInitProblems(projectDir).map(({ problem, fix }) => ({ problem: oneLineText(problem), fix }));
  const count = problems.length + host.length;
  if (count === 0) return [];
  const hasLog = existsSync(path.join(projectDir, INIT_LOG_SHOWN));
  const wholeIn = hasLog ? INIT_LOG_SHOWN : INIT_PROBLEMS_SHOWN;
  const line = (problem: string, fix: string) => `- ${problem} Fix: ${oneLineText(fix)}`;
  const version = (named: number, maxBytes: number): string => {
    const shown = problems.slice(0, named).map(({ problem, fix }) => {
      const short = shortened(problem, maxBytes);
      return line(short === problem ? problem : `${short} (whole line: ${wholeIn})`, fix);
    });
    const lines = [...shown, ...host.map(({ problem, fix }) => line(oneLineText(problem), fix))].slice(0, named);
    const more = count - named;
    const rest = more > 0 ? [`- and ${more} more: read them in ${wholeIn} now and name them to the user.`] : [];
    const log = more === 0 && hasLog ? [`The last init's log: ${INIT_LOG_SHOWN}`] : [];
    return ["Settle these with the user; never ask them to debug.", [...lines, ...rest].join("\n"), ...log].join("\n\n");
  };
  const most = Math.min(count, NAMED_AT_MOST);
  const versions = Array.from({ length: most }, (_, fewer) => SHOWN_BYTES.map((maxBytes) => version(most - fewer, maxBytes))).flat();
  return [...new Set([...versions, version(1, LEAST_SHOWN_BYTES)])];
}

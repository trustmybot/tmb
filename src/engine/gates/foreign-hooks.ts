// A pre-push hook that is not tmb's, such as husky's or lefthook's: finding it, and the one line
// tmb adds to it, or how to call the gate from it by hand.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gatedDirs, hookPath, isOurs, projectFromTop, shellQuote } from "./pre-push-hook.ts";
import { cleanMessageOf, runningName } from "../platform/index.ts";
import { openProjectStore, readSettings, type RepoPolicies } from "../workspace/index.ts";

// --- a pre-push hook that is not tmb's (trustmybot/tmb#184) -------------------------------

/**
 * The mark on the one line tmb adds to a pre-push hook that is not its own, such as husky's or
 * lefthook's, so \`tmb remove\` takes out that line alone. It does not hold HOOK_MARK: the hook
 * stays the other tool's.
 */
export const ADDED_MARK = "# tmb: added for the push gate; tmb remove takes this line out.";

/** How a doctor gap on a hook that is not tmb's begins, so doctor can offer to add tmb's line. */
export const FOREIGN_GAP = "git's pre-push hook";

export function hasAddedLine(text: string): boolean {
  return text.split("\n").some((line) => line.includes(ADDED_MARK));
}

/** The added line's hand-over of git's ref lines to the rest of the hook: a line without it is an older one (trustmybot/tmb#218). */
const HAND_OVER = 'exec < "$tmb_refs"';

/**
 * Whether the hook runs tmb's added line as it is now, before anything that could read git's ref
 * lines: only a shebang, blank lines and comments come before it.
 */
export function runsAddedLineFirst(text: string): boolean {
  for (const line of text.split("\n")) {
    if (line.includes(ADDED_MARK)) return line.includes(HAND_OVER);
    if (line.trim() !== "" && !line.trim().startsWith("#")) return false;
  }
  return false;
}

/** What a line says of a hook tmb left alone, writing nothing. A line on a hook tmb changed never holds it. */
export const LEFT_ALONE = ", so it was left alone";
/** What a line says of a hook that is another tool's and does not run the push gate. */
export const NOT_TMBS = ` is not tmb's${LEFT_ALONE}`;
/** Ends the line on another tool's hook that has the gate on already. */
export const RUNS_GATE_FIRST = " is another tool's and runs the push gate first.";

/** What init and refresh say about another tool's hook that runs tmb's added line first: the gate is on there. */
export function gateFirstLine(file: string): string {
  return `git's pre-push hook ${file}${RUNS_GATE_FIRST}`;
}

/** What init and refresh say about a hook that is not tmb's: the gate is off there, and how to turn it on. */
export function foreignHookLine(dir: string, file: string): string {
  return `The push gate is off in ${dir}: git's pre-push hook ${file}${NOT_TMBS}. \`${runningName()} init --add-push-gate\` or \`${runningName()} doctor --fix\` adds tmb's one line to it, with your yes.`;
}

/**
 * The line tmb adds to a hook that is not its own, as its first line. It is safe to commit, as
 * husky's and lefthook's hook files often are: it calls the program by name and names the project
 * from the repo's top, no machine's path, and it does nothing where the program is not installed.
 * git gives the hook its ref lines once, on stdin, and runs it with none for a push that has
 * nothing to send, so tmb reads them first: it keeps them in a file, judges them, and hands the
 * same lines to the rest of the hook. It never ends the hook early unless the gate refuses the push.
 */
export function addedLine(program: string, dir: string, projectDir: string): string {
  const name = shellQuote(program);
  const run = [program, "pre-push", "--project", projectFromTop(dir, projectDir)].map(shellQuote).join(" ");
  // A step that fails before the gate has judged ends the push too; under `sh -e`, as husky runs hooks, nothing else ends it.
  return (
    `if command -v ${name} >/dev/null 2>&1; then tmb_refs=$(mktemp) || exit 1; ` +
    `cat > "$tmb_refs" && ${run} "$@" < "$tmb_refs" || { rm -f "$tmb_refs"; exit 1; }; ${HAND_OVER}; rm -f "$tmb_refs"; fi ${ADDED_MARK}`
  );
}

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash"]);

/**
 * The program a hook names on its shebang line when it is not a shell, as a Node or Python hook
 * is; null for a shell script or one with no shebang, which git runs with sh.
 */
function nonShellProgram(text: string): string | null {
  const first = text.split("\n", 1)[0] ?? "";
  if (!first.startsWith("#!")) return null;
  const words = first.slice(2).trim().split(/\s+/);
  const named = path.basename(words[0] ?? "") === "env" ? words.slice(1).find((word) => !word.startsWith("-")) : words[0];
  const program = path.basename(named ?? "");
  return SHELLS.has(program) ? null : program;
}

/**
 * What tmb says about a hook in another language, which it does not change: how to call the gate
 * from it by hand, before anything in it reads git's ref lines.
 */
export function handCallLine(hook: ForeignHook, program: string, projectDir: string): string {
  const run = [program, "pre-push", "--project", projectFromTop(hook.dir, projectDir)].map(shellQuote).join(" ");
  return `The push gate stays off in ${hook.dir}: git's pre-push hook ${hook.file} is a ${hook.program} script, not a shell one, so tmb does not change it. To turn the gate on, have it run \`${run}\` with the hook's own arguments and git's ref lines on its input before it reads them, and end the push when that fails.`;
}

/** A repo whose pre-push hook is not tmb's and does not run the push gate: its folder and the hook file. */
export type ForeignHook = { dir: string; file: string; /** The hook's program when it is not a shell script, which tmb leaves alone; null for a shell script. */ program: string | null };

/** The hook of `dir` at `file`, when it is another tool's and does not run the push gate; else null. */
function foreignHookAt(dir: string, file: string): ForeignHook | null {
  if (!existsSync(file) || isOurs(file)) return null;
  const text = readFileSync(file, "utf8");
  // An added line that is not first, or an older one, can miss git's ref lines: the gate is off until it is moved.
  return runsAddedLineFirst(text) ? null : { dir, file, program: nonShellProgram(text) };
}

/** The repos, among those that should run the push gate, whose pre-push hook is another tool's and does not run it. */
export function foreignHooks(projectDir: string, repos: RepoPolicies | null): ForeignHook[] {
  return gatedDirs(projectDir, repos, false).flatMap((dir) => {
    const file = hookPath(dir);
    return (file === null ? null : foreignHookAt(dir, file)) ?? [];
  });
}

/** Whether the push gate is on in a repo after the user's yes to tmb's line, whether the line was written now, and what was done or why it is off. */
export type AddedGate = { dir: string; on: boolean; added: boolean; said: string };

/**
 * Adds tmb's line to the pre-push hook of `dir` after the user's yes, as the hook is now: it may have
 * changed since the user was asked. Never throws, so one repo's failure leaves the others going.
 */
export function addGateLine(dir: string, program: string, projectDir: string): AddedGate {
  const off = (said: string): AddedGate => ({ dir, on: false, added: false, said });
  try {
    const file = hookPath(dir);
    if (file === null) return off(`The push gate is off in ${dir}: it is not a git work tree.`);
    if (!existsSync(file)) return off(`The push gate is off in ${dir}: its pre-push hook ${file} is gone. \`${runningName()} init\` writes tmb's own.`);
    const hook = foreignHookAt(dir, file);
    if (hook === null) return { dir, on: true, added: false, said: `git's pre-push hook ${file} already runs the push gate.` };
    const said = addToForeignHook(hook, program, projectDir);
    const on = foreignHookAt(dir, file) === null;
    return { dir, on, added: on, said };
  } catch (error) {
    return off(`The push gate is off in ${dir}: tmb's line could not be added to its pre-push hook (${cleanMessageOf(error)}).`);
  }
}

/**
 * Puts tmb's one line first in a hook that is not tmb's, after its shebang, after the Human's yes;
 * an older or misplaced added line is taken out first. Returns what it did.
 */
export function addToForeignHook(hook: ForeignHook, program: string, projectDir: string): string {
  const text = readFileSync(hook.file, "utf8");
  if (runsAddedLineFirst(text)) return `git's pre-push hook ${hook.file} already runs the push gate.`;
  if (hook.program !== null) return handCallLine(hook, program, projectDir);
  const lines = text.split("\n").filter((line) => !line.includes(ADDED_MARK));
  const at = lines[0]?.startsWith("#!") ? 1 : 0;
  lines.splice(at, 0, addedLine(program, hook.dir, projectDir));
  writeFileSync(hook.file, lines.join("\n") + (lines[lines.length - 1] === "" ? "" : "\n"));
  return `Added tmb's line first in git's pre-push hook ${hook.file}: every push from ${hook.dir} asks tmb first, the rest of the hook reads the same ref lines, and \`${runningName()} remove\` takes the line out.`;
}

/**
 * What a session start says while the push gate is off in a repo because its pre-push hook is
 * another tool's: every time, until the gate is on or the repo is exempt. Null when none is. Never throws.
 */
export function pushGateOffLine(projectDir: string): string | null {
  try {
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) return null;
    let repos: RepoPolicies | null;
    try {
      repos = readSettings(opened.store).repos;
    } finally {
      opened.store.close();
    }
    const off = foreignHooks(projectDir, repos);
    if (off.length === 0) return null;
    const where = off.map((hook) => `${hook.dir} (its hook ${hook.file} is another tool's)`).join(", ");
    return `The push gate is off in ${where}: a push from there reaches the remote without tmb's review. \`${runningName()} init --add-push-gate\` or \`${runningName()} doctor --fix\` adds tmb's one line to the hook, with the user's yes.`;
  } catch {
    return null;
  }
}

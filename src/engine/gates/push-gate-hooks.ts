// Installing, removing and checking tmb's pre-push hook: in the project, or in each workspace repo.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ADDED_MARK, FOREIGN_GAP, foreignHookLine, gateFirstLine, hasAddedLine, LEFT_ALONE, NOT_TMBS, RUNS_GATE_FIRST, runsAddedLineFirst } from "./foreign-hooks.ts";
import { gateCommand, gatedDirs, hookPath, HOOK_MARK, hookProject, isOurs, real } from "./pre-push-hook.ts";
import { holdsProjectFiles, linkedWorktreeOf, openProjectStore, projectDbPath, projectRootOf, readSettings, type RepoPolicies } from "../workspace/index.ts";

/**
 * The other tmb project whose push gate is already in the repo of \`dir\`: one repo holds one tmb
 * project for now, so init refuses a second one rather than turn the first one's gate off.
 */
export function otherProjectInRepo(dir: string, projectDir: string): string | null {
  const file = hookPath(dir);
  if (file === null || !existsSync(file) || !isOurs(file)) return null;
  const other = hookProject(readFileSync(file, "utf8"), dir);
  if (other === null || real(other) === real(projectDir)) return null;
  return existsSync(projectDbPath(other)) ? other : null;
}
/**
 * For a linked worktree whose repo's tmb project is in a folder \`dir\` is not in: that project, and
 * the folder of this worktree to work from (the project's own when the worktree lacks it). Else null.
 */
export function projectElsewhereInWorktree(dir: string): { projectDir: string; workFrom: string } | null {
  const worktree = linkedWorktreeOf(path.resolve(dir));
  const projectDir = worktree === null ? null : otherProjectInRepo(dir, dir);
  if (worktree === null || projectDir === null) return null;
  const inside = path.relative(real(worktree.mainCheckout), real(projectDir));
  if (inside === "" || inside.startsWith("..") || path.isAbsolute(inside)) return null;
  const same = path.join(worktree.top, inside);
  return { projectDir, workFrom: existsSync(same) ? same : projectDir };
}

/** \`projectElsewhereInWorktree\` as the sentence a command with no record says, in place of one that sends to init. */
export function projectElsewhereLine(dir: string): string | null {
  const found = projectElsewhereInWorktree(dir);
  if (found === null) return null;
  const { projectDir, workFrom } = found;
  return `The tmb project of this repo is in ${projectDir}; work from ${workFrom}${workFrom === projectDir ? "" : ", its folder in this worktree"}.`;
}

/**
 * Whether `dir` has a tmb project: the one projectRootOf finds for it, or one its repo keeps in
 * another folder. Looks for the files and opens no record, so a damaged one still counts and the
 * caller goes on to its diagnostic.
 */
export function hasProject(dir: string): boolean {
  const root = projectRootOf(dir);
  return holdsProjectFiles(root) || projectElsewhereLine(root) !== null;
}

const NO_WORK_TREE = "Not a git work tree, so git's pre-push hook was not written; the push gate is off here.";
const NO_REPO = "This workspace has no repo tmb works in, so no pre-push hook was written.";

/**
 * Whether a line of installing or removing the push gate says that nothing was written: whether the
 * gate is on there all the same, and whether the hook is another tool's; null for any other line,
 * one on a hook that could not be written among them. A refresh counts no such line as a change
 * (trustmybot/tmb#945).
 */
export function pushGateNothingWritten(line: string): { gateOn: boolean; anotherTools: boolean } | null {
  if (line.endsWith(RUNS_GATE_FIRST)) return { gateOn: true, anotherTools: true };
  if (line === NO_WORK_TREE || line === NO_REPO) return { gateOn: false, anotherTools: false };
  return line.includes(LEFT_ALONE) ? { gateOn: false, anotherTools: line.includes(NOT_TMBS) } : null;
}

/**
 * Writes git's pre-push hook, which runs `tmb pre-push`. Leaves a pre-push hook that is not
 * tmb's alone and says how to add the gate to it. Returns what it did, one line each.
 */
export function installPushGate(dir: string, tmbCommand: readonly string[], projectDir: string = dir): string[] {
  const file = hookPath(dir);
  if (file === null) return [NO_WORK_TREE];
  const command = gateCommand(tmbCommand, dir, projectDir);
  const other = otherProjectInRepo(dir, projectDir);
  if (other !== null) return [`git's pre-push hook ${file} is the push gate of the tmb project in ${other}, and one repo holds one tmb project for now${LEFT_ALONE}; the push gate is off for this project.`];
  if (existsSync(file) && !isOurs(file)) {
    // Another tool's hook that runs tmb's added line first has the gate on: init --add-push-gate or doctor --fix put it there.
    if (runsAddedLineFirst(readFileSync(file, "utf8"))) return [gateFirstLine(file)];
    return [foreignHookLine(dir, file)];
  }
  const script = `#!/bin/sh\n${HOOK_MARK} tmb init wrote this file and tmb remove deletes it.\nexec ${command} "$@"\n`;
  const before = existsSync(file) ? readFileSync(file, "utf8") : null;
  if (before === script) return [`git's pre-push hook ${file} already runs the push gate.`];
  // git needs no hooks folder: an empty template, some clone tools or a deleted folder leave none (trustmybot/tmb#710).
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, script, { mode: 0o755 });
  return [`Wrote git's pre-push hook ${file}: every push from this project asks tmb first.`];
}

/** Deletes the pre-push hook init wrote; a hook that is not tmb's, or is another project's, stays. Returns what it did. */
export function removePushGate(dir: string, projectDir: string = dir): string[] {
  const file = hookPath(dir);
  if (file === null || !(statSync(file, { throwIfNoEntry: false })?.isFile() ?? false)) return [];
  if (!isOurs(file)) {
    const text = readFileSync(file, "utf8");
    if (!hasAddedLine(text)) return [`git's pre-push hook ${file}${NOT_TMBS}.`];
    writeFileSync(file, text.split("\n").filter((line) => !line.includes(ADDED_MARK)).join("\n"));
    return [`Took tmb's line out of git's pre-push hook ${file}; the rest of it was left alone.`];
  }
  const owner = hookProject(readFileSync(file, "utf8"), dir);
  if (owner !== null && real(owner) !== real(projectDir)) return [`git's pre-push hook ${file} is the push gate of the tmb project in ${owner}${LEFT_ALONE}.`];
  rmSync(file);
  return [`Removed git's pre-push hook ${file}.`];
}

/**
 * The line for a folder whose pre-push hook could not be written, and how a caller tells it from
 * the other lines: a refresh must not count it as done (trustmybot/tmb#710). An older tmb hook may
 * stay in place when overwriting it failed, so the line does not claim the gate is off.
 */
const NOT_WRITTEN_HEAD = "git's pre-push hook could not be written in ";
const NOT_WRITTEN_TAIL = "), so the push gate there is off or still runs an older hook.";
export const PUSH_GATE_NOT_WRITTEN = {
  line: (dir: string, reason: string): string => `${NOT_WRITTEN_HEAD}${dir} (${reason}${NOT_WRITTEN_TAIL}`,
  /** The folder and reason of such a line, or null for any other line. */
  parse: (line: string): { dir: string; reason: string } | null => {
    if (!line.startsWith(NOT_WRITTEN_HEAD) || !line.endsWith(NOT_WRITTEN_TAIL)) return null;
    const middle = line.slice(NOT_WRITTEN_HEAD.length, -NOT_WRITTEN_TAIL.length);
    const open = middle.indexOf(" (");
    return open < 0 ? null : { dir: middle.slice(0, open), reason: middle.slice(open + 2) };
  },
} as const;

/** Writes the pre-push hook into the project, or into each workspace repo that is not exempt. */
export function installPushGates(projectDir: string, repos: RepoPolicies | null, tmbCommand: readonly string[]): string[] {
  const dirs = gatedDirs(projectDir, repos, false);
  if (repos !== null && dirs.length === 0) return [NO_REPO];
  return dirs.flatMap((dir) => {
    // One repo's failure turns its gate off and leaves the other repos, and init, going (trustmybot/tmb#710).
    try {
      return installPushGate(dir, tmbCommand, projectDir);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return [PUSH_GATE_NOT_WRITTEN.line(dir, reason)];
    }
  });
}

/**
 * Deletes the pre-push hooks init wrote: the project's own, and in a workspace each registered
 * repo's, exempt ones too, in case one was gated before it was made exempt.
 */
export function removePushGates(projectDir: string): string[] {
  let repos: RepoPolicies | null = null;
  const opened = openProjectStore(projectDir, { create: false });
  if (opened.ok) {
    try {
      repos = readSettings(opened.store).repos;
    } finally {
      opened.store.close();
    }
  }
  return gatedDirs(projectDir, repos, true).flatMap((dir) => removePushGate(dir, projectDir));
}

/**
 * What `tmb doctor` finds wrong with git's pre-push hooks: one line each, for every folder that
 * should run the push gate and does not run it with `tmbCommand`. Reads only.
 */
export function pushGateGaps(projectDir: string, repos: RepoPolicies | null, tmbCommand: readonly string[]): string[] {
  return gatedDirs(projectDir, repos, false).flatMap((dir) => {
    const command = gateCommand(tmbCommand, dir, projectDir);
    const file = hookPath(dir);
    if (file === null) return [];
    if (!existsSync(file)) return [`git's pre-push hook is missing in ${dir}: the push gate is off there`];
    const text = readFileSync(file, "utf8");
    if (!isOurs(file)) return runsAddedLineFirst(text) || text.includes(`${command} "$@"`) ? [] : [`${FOREIGN_GAP} ${file} is not tmb's and does not run the push gate`];
    return text.includes(`exec ${command} "$@"`) ? [] : [`git's pre-push hook ${file} runs another tmb than this one, or names another project folder than ${projectDir}`];
  });
}

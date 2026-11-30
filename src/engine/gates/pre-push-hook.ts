// git's pre-push hook file: where it is, whether it is tmb's, which project it names, the command
// it runs and the folders that should hold one.
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { runGit } from "../platform/index.ts";
import { repoDirOf, type RepoPolicies } from "../workspace/index.ts";

export const HOOK_MARK = "# tmb: the push gate.";

/**
 * The command a hook runs: \`tmb pre-push --project <path>\`, the project's folder relative to the
 * repo's top. The hook carries it, so it never searches: git runs the hook at the repo's top, which
 * is not the project's folder when the project is one package of a monorepo (trustmybot/tmb#178).
 * A relative path names no machine's folder, so a hook file kept in the repo can carry it too.
 */
export function gateCommand(tmbCommand: readonly string[], dir: string, projectDir: string): string {
  return [...tmbCommand, "pre-push", "--project", projectFromTop(dir, projectDir)].map(shellQuote).join(" ");
}

/**
 * The repo's main folder for \`dir\`: a linked worktree, a task's among them, belongs to the repo
 * its common git folder is in, so a relative project path names the same folder from either.
 */
export function repoTopOf(dir: string): string | null {
  const common = runGit(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common.ok && path.basename(common.stdout) === ".git") return path.dirname(common.stdout);
  const top = runGit(dir, ["rev-parse", "--show-toplevel"]);
  return top.ok ? top.stdout : null;
}

/** The project's folder from the top of the repo \`dir\` is in, with forward slashes; "." at the top. */
export function projectFromTop(dir: string, projectDir: string): string {
  const top = repoTopOf(dir);
  const relative = top === null ? "" : path.relative(real(top), real(projectDir));
  return relative === "" ? "." : relative.split(path.sep).join("/");
}

/** The project folder a hook names, resolved from the top of the repo \`dir\` is in; null when it names none (one an older tmb wrote). */
export function hookProject(text: string, dir: string): string | null {
  const match = /'pre-push' '--project' '((?:[^']|'\\'')*)'/.exec(text);
  if (match === null) return null;
  const named = match[1]!.replace(/'\\''/g, "'");
  const top = repoTopOf(dir);
  return path.resolve(top ?? dir, named);
}

export function real(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

export function hookPath(projectDir: string): string | null {
  const resolved = runGit(projectDir, ["rev-parse", "--git-path", "hooks/pre-push"]);
  return resolved.ok ? path.resolve(projectDir, resolved.stdout) : null;
}

export function shellQuote(word: string): string {
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

export function isOurs(file: string): boolean {
  return readFileSync(file, "utf8").includes(HOOK_MARK);
}

/** The folders that get the push gate: the project itself, or each workspace repo tmb works in. */
export function gatedDirs(projectDir: string, repos: RepoPolicies | null, withExempt: boolean): string[] {
  if (repos === null) return [projectDir];
  return Object.keys(repos)
    // A folder that is no repo has no git to hook.
    .filter((name) => repos[name]!.git !== false && (withExempt || repos[name]!.exempt !== true))
    .map((name) => repoDirOf(projectDir, name));
}

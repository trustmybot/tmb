// Whether a session's folder has tmb hooks of its own, from an earlier build, beside the shared ones. Codex
// runs both, so the shared ones then stay silent.
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { linkedWorktreeOf, PROJECT_DIR_NAME, roleStartProjectOf } from "../../engine/index.ts";
import { HooksJson } from "./hooks-json.ts";
import { FILES, ROLE_RUN } from "./host.ts";
import { resolved } from "./user-wide.ts";

const hasCodexFolder = (dir: string): boolean => statSync(path.join(dir, FILES.codexDir), { throwIfNoEntry: false })?.isDirectory() ?? false;

const holdsRecordFolder = (dir: string): boolean => existsSync(path.join(dir, PROJECT_DIR_NAME));

/** Whether `folder` lies below `above`, each a resolved path. */
function isBelow(folder: string, above: string): boolean {
  const relative = path.relative(above, folder);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/**
 * Whether Codex, under `ROLE_RUN.projectRoot`, takes `projectDir` as the project root of a session in `folder`:
 * `folder` lies below `projectDir`, which holds tmb's folder, and neither `folder` nor a folder between the two
 * holds one, since Codex stops at the nearest marker.
 */
export function findsProjectFrom(folder: string, projectDir: string): boolean {
  const [from, project] = [resolved(folder), resolved(projectDir)];
  if (!isBelow(from, project) || !holdsRecordFolder(project)) return false;
  for (let dir = from; dir !== project; dir = path.dirname(dir)) if (holdsRecordFolder(dir)) return false;
  return true;
}

/**
 * The config override that makes Codex load the .codex config and hooks of `projectDir`, the project folder
 * tmb resolved for the start, for a role that runs in `folder`, a worktree whose own git root hides them; null
 * when Codex would not find that folder by it (findsProjectFrom) or no project folder is known, where Codex's
 * own search stands.
 */
export function projectRootOverride(folder: string, projectDir: string | undefined): string | null {
  return projectDir !== undefined && findsProjectFrom(folder, projectDir) ? ROLE_RUN.projectRoot : null;
}

/** What Codex will not do for a role that runs in `folder`, outside the project folder `projectDir`, and why; null in that folder and below it. */
export function outsideProjectWarning(folder: string, projectDir: string): string | null {
  const [from, project] = [resolved(folder), resolved(projectDir)];
  if (from === project || isBelow(from, project)) return null;
  return `Codex will not load the project's own ${FILES.codexDir} config and hooks in ${folder}: that folder is outside the project folder ${projectDir}, and Codex loads them only from its project root down to the folder it runs in, so tmb's tool server and hooks reach this run only when the user's own Codex folder wires them`;
}

/**
 * The folders whose .codex/hooks.json Codex reads for a session in `cwd`: from its repo's top down to it;
 * with no repo, `cwd` alone. In a linked worktree, codex-cli 0.179.0 reads the main checkout's file at each
 * level where the worktree has a .codex folder, even an empty one, and never the worktree's own.
 */
function foldersRead(cwd: string): string[] {
  const from = path.resolve(cwd);
  const folders: string[] = [];
  for (let dir = from; ; dir = path.dirname(dir)) {
    folders.push(dir);
    if (existsSync(path.join(dir, ".git"))) break;
    if (path.dirname(dir) === dir) return [from];
  }
  const worktree = linkedWorktreeOf(from);
  if (worktree === null) return folders;
  return folders.filter(hasCodexFolder).map((dir) => path.join(worktree.mainCheckout, path.relative(worktree.top, dir)));
}

/**
 * Whether a hooks file Codex reads for a session in `cwd` wires tmb hooks that are not the shared ones. A
 * session tmb started, as `env` says, also reads those of the project folder tmb resolved for the start, when
 * its command carried the override (projectRootOverride).
 */
export function projectHooksAct(cwd: string, env: NodeJS.ProcessEnv = {}): boolean {
  const projectDir = roleStartProjectOf(env);
  const above = projectDir !== undefined && findsProjectFrom(cwd, projectDir) ? [projectDir] : [];
  return [...above, ...foldersRead(cwd)].some((dir) => new HooksJson(path.join(dir, FILES.hooks)).wiresUnshared());
}

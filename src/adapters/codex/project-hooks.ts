// Whether a session's folder has tmb hooks of its own, from an earlier build, beside the shared ones. Codex
// runs both, so the shared ones then stay silent.
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { linkedWorktreeOf, PROJECT_DIR_NAME, roleStartOf } from "../../engine/index.ts";
import { HooksJson } from "./hooks-json.ts";
import { FILES, ROLE_RUN } from "./host.ts";

const hasCodexFolder = (dir: string): boolean => statSync(path.join(dir, FILES.codexDir), { throwIfNoEntry: false })?.isDirectory() ?? false;

const holdsRecordFolder = (dir: string): boolean => existsSync(path.join(dir, PROJECT_DIR_NAME));

/**
 * The tmb project folder above `folder`, the nearest one that holds tmb's folder, as Codex finds it under
 * `ROLE_RUN.projectRoot`; null when `folder` holds tmb's folder itself or no folder above it does.
 */
export function projectFolderAbove(folder: string): string | null {
  const from = path.resolve(folder);
  if (holdsRecordFolder(from)) return null;
  for (let dir = path.dirname(from); ; dir = path.dirname(dir)) {
    if (holdsRecordFolder(dir)) return dir;
    if (path.dirname(dir) === dir) return null;
  }
}

/**
 * The config override that makes Codex load the project folder's .codex config and hooks for a role that
 * runs in `folder`, a worktree whose own git root hides them; null when `folder` is the project folder or
 * is in no project, where Codex's own search stands.
 */
export function projectRootOverride(folder: string): string | null {
  return projectFolderAbove(folder) === null ? null : ROLE_RUN.projectRoot;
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
 * session tmb started, as `env` says, also reads the project folder's above `cwd` (projectRootOverride).
 */
export function projectHooksAct(cwd: string, env: NodeJS.ProcessEnv = {}): boolean {
  const above = roleStartOf(env) === undefined ? null : projectFolderAbove(cwd);
  return [...(above === null ? [] : [above]), ...foldersRead(cwd)].some((dir) => new HooksJson(path.join(dir, FILES.hooks)).wiresUnshared());
}

// Whether a session's folder has tmb hooks of its own, from an earlier build, beside the shared ones. Codex
// runs both, so the shared ones then stay silent.
import { existsSync } from "node:fs";
import path from "node:path";
import { linkedWorktreeOf } from "../../engine/index.ts";
import { HooksJson } from "./hooks-json.ts";
import { FILES } from "./host.ts";

/**
 * The folders whose .codex Codex reads for a session in `cwd`: from its repo's top down to it, and in a
 * linked worktree the main checkout's matching ones too; with no repo, `cwd` alone.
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
  return [...folders, ...folders.map((dir) => path.join(worktree.mainCheckout, path.relative(worktree.top, dir)))];
}

/** Whether a hooks file Codex reads for a session in `cwd` wires tmb hooks that are not the shared ones. */
export function projectHooksAct(cwd: string): boolean {
  return foldersRead(cwd).some((dir) => new HooksJson(path.join(dir, FILES.hooks)).wiresUnshared());
}

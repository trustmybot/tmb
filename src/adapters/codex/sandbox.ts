// The sandbox lines a Codex worker needs to commit in its task worktree. tmb names them to the
// Human and never writes them: loosening Codex's sandbox is the Human's call.
import { spawnSync } from "node:child_process";
import path from "node:path";

/** The folders under the git common dir that a commit in a linked worktree writes. */
const COMMIT_FOLDERS = ["objects", "refs", "logs", "worktrees"] as const;

/** The project's git common dir as an absolute path; the project's `.git` when git cannot tell. */
export function gitCommonDir(projectDir: string): string {
  const result = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: projectDir, encoding: "utf8", timeout: 10_000 });
  const common = result.error || result.status !== 0 ? "" : result.stdout.trim();
  return common === "" ? path.join(projectDir, ".git") : path.resolve(projectDir, common);
}

/** The TOML a Codex worker needs in `.codex/config.toml` to commit in its worktree. */
export function sandboxWritableRootsToml(projectDir: string): string {
  const common = gitCommonDir(projectDir);
  const roots = COMMIT_FOLDERS.map((folder) => JSON.stringify(path.join(common, folder))).join(", ");
  return `[sandbox_workspace_write]\nwritable_roots = [${roots}]`;
}

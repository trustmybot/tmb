// The sandbox lines a Codex worker needs to commit in its task worktree. tmb names them to the
// Human and never writes them: loosening Codex's sandbox is the Human's call.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { isObject, type JsonObject } from "../common/index.ts";
import { tomlString } from "./config-toml.ts";

/** The folders under the git common dir that a commit in a linked worktree writes. */
const COMMIT_FOLDERS = ["objects", "refs", "logs", "worktrees"] as const;

const SANDBOX_TABLE = "sandbox_workspace_write";
const ROOTS_KEY = "writable_roots";

/** The project's git common dir as an absolute path; the project's `.git` when git cannot tell. */
export function gitCommonDir(projectDir: string): string {
  const result = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: projectDir, encoding: "utf8", timeout: 10_000 });
  const common = result.error || result.status !== 0 ? "" : result.stdout.trim();
  return common === "" ? path.join(projectDir, ".git") : path.resolve(projectDir, common);
}

/** The folders a config lets a sandboxed command write; null when it has no such list. */
function writableRoots(config: JsonObject): unknown[] | null {
  const table = config[SANDBOX_TABLE];
  return isObject(table) && Array.isArray(table[ROOTS_KEY]) ? table[ROOTS_KEY] : null;
}

/**
 * What the Human changes in the user's config file `file`, now `user`, so a Codex worker can commit in its
 * worktree; null when that config or the project's own, `own`, already lets it.
 */
export function sandboxChange(projectDir: string, file: string, user: JsonObject, own: JsonObject): string | null {
  const common = gitCommonDir(projectDir);
  const listedRoots = writableRoots(user);
  const granted = new Set([...(listedRoots ?? []), ...(writableRoots(own) ?? [])]);
  const folders = COMMIT_FOLDERS.map((folder) => path.join(common, folder)).filter((folder) => !granted.has(folder));
  if (folders.length === 0) return null;
  const roots = folders.map(tomlString).join(", ");
  if (listedRoots !== null) return `add these folders to the \`${ROOTS_KEY}\` list already in ${file}: ${roots}`;
  if (user[SANDBOX_TABLE] !== undefined) return `add this line under \`[${SANDBOX_TABLE}]\` in ${file}: ${ROOTS_KEY} = [${roots}]`;
  return `add these lines to ${file}:\n[${SANDBOX_TABLE}]\n${ROOTS_KEY} = [${roots}]`;
}

// The folders a Codex worker must be able to write to commit in its task worktree. For Codex's own
// subagents tmb names them to the Human as config lines and never writes them: loosening the user's sandbox
// is the Human's call. A worker another host's planner starts gets them on its own command alone.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { withoutHandOverVariables } from "../../engine/index.ts";
import { isObject, type JsonObject } from "../common/index.ts";
import { tomlString } from "./config-toml.ts";

/** The folders under the git common dir that a commit in a linked worktree writes. */
const SHARED_FOLDERS = ["objects", "refs", "logs"] as const;
const COMMIT_FOLDERS = [...SHARED_FOLDERS, "worktrees"] as const;

const SANDBOX_TABLE = "sandbox_workspace_write";
const ROOTS_KEY = "writable_roots";

/** The git dir of the checkout `folder` is in and the common dir its worktrees share, as absolute paths; null when git cannot tell. */
function gitDirsOf(folder: string): { own: string; common: string } | null {
  const result = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"], { cwd: folder, encoding: "utf8", timeout: 10_000, env: withoutHandOverVariables(process.env) });
  if (result.error || result.status !== 0) return null;
  const [own, common] = result.stdout.trimEnd().split("\n");
  return own && common ? { own, common } : null;
}

/** The project's git common dir as an absolute path; the project's `.git` when git cannot tell. */
export function gitCommonDir(projectDir: string): string {
  return gitDirsOf(projectDir)?.common ?? path.join(projectDir, ".git");
}

/**
 * The config override that lets a command run in `folder` commit there: the folder's own git dir, which
 * Codex 0.179.0 keeps read-only unless that exact folder is listed, and the common dir's folders a commit
 * writes. The override takes the place of the user's own list, so it opens with these folders and goes on with those the user's config, `user`, lists.
 * Null when git finds no repo there, so there is nothing to commit to and the user's list stands.
 */
export function commitRootsOverride(folder: string, user: JsonObject): string | null {
  const dirs = gitDirsOf(folder);
  if (dirs === null) return null;
  const commit = [dirs.own, ...SHARED_FOLDERS.map((name) => path.join(dirs.common, name))];
  const own = (writableRoots(user) ?? []).filter((root) => typeof root === "string");
  const roots = [...new Set([...commit, ...own])];
  return `${SANDBOX_TABLE}.${ROOTS_KEY}=[${roots.map(tomlString).join(",")}]`;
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

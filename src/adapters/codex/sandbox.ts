// The folders a Codex worker must be able to write to commit in its task worktree. For Codex's own
// subagents tmb names them to the Human as config lines and never writes them: loosening the user's sandbox
// is the Human's call. A worker another host's planner starts gets them on its own command alone.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { withoutHandOverVariables } from "../../engine/index.ts";
import { isObject, type JsonObject } from "../common/index.ts";
import type { Leftover } from "../host-adapter.ts";
import { type CodexConfigFile, tomlString } from "./config-toml.ts";
import type { UserWideWiring } from "./user-wide.ts";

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
 * What Codex still needs from the user though its planner can read its prompt: the folders a worker's commit in its
 * worktree writes, while neither the user's config nor the project's own lists them as writable. Kept short, as
 * Codex's session start has few bytes left after the role: the folders share one parent, so it is named once, and
 * by its path only when it is not the project's own `.git`.
 */
export function codexLeftovers(projectDir: string, { userWide, toolServer }: { userWide: UserWideWiring; toolServer: CodexConfigFile }): Leftover[] {
  const common = gitCommonDir(projectDir);
  const granted = new Set([userWide.config.settings(), toolServer.settings(projectDir)].flatMap((config) => writableRoots(config) ?? []));
  const missing = COMMIT_FOLDERS.filter((folder) => !granted.has(path.join(common, folder)));
  if (missing.length === 0) return [];
  const parent = common === path.join(projectDir, ".git") ? "this project's `.git`" : common;
  return [
    {
      problem: "Codex's sandbox keeps `.git` read-only, so its workers cannot commit.",
      fix: `on the user's yes, add the absolute paths of ${missing.join(", ")} in ${parent} to \`${ROOTS_KEY}\` under \`[${SANDBOX_TABLE}]\` in the user's Codex config.toml (\`$CODEX_HOME\`, else \`~/.codex\`).`,
    },
  ];
}

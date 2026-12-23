// Projects the tests build: files written into a folder and committed as the test author.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { git } from "./git.ts";
import { copyMade } from "./made-once.ts";
import { TEST_AUTHOR } from "./values.ts";

/** The `.gitignore` line a project may hold to keep tmb's record out of git: older tmb versions wrote it, and a test uses it to keep the record from dirtying a folder. */
export const RECORD_IGNORE = ".tmb/\n";

/** Writes each file under `dir`, making its folders. */
export function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
}

/** Writes the files, commits everything in `dir` and returns the new commit. */
export function commitFiles(dir: string, files: Record<string, string>, message = "first"): string {
  writeFiles(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

/** The config of a repo whose commits tmb makes itself, which a CI runner gives no global identity. */
export const OWN_IDENTITY = { "user.name": TEST_AUTHOR.name, "user.email": TEST_AUTHOR.email };

/**
 * A new repo in `dir` on `branch`, with the files as its first commit and `config` set in it; returns
 * that commit. A missing or empty `dir` gets a copy of the repo made once for these arguments, so
 * the same arguments give the same commit id.
 */
export function gitRepo(dir: string, files: Record<string, string>, branch = "main", config: Record<string, string> = {}): string {
  const make = (folder: string): string => {
    git(folder, "init", "-q", "-b", branch);
    for (const [key, value] of Object.entries(config)) git(folder, "config", key, value);
    return commitFiles(folder, files);
  };
  if (existsSync(dir) && readdirSync(dir).length > 0) return make(dir);
  mkdirSync(dir, { recursive: true });
  return copyMade(JSON.stringify(["repo", branch, files, config]), dir, make);
}

/** A new repo in `dir` on `branch`, with no commit yet, copied as gitRepo's is. */
export function emptyRepo(dir: string, branch = "main"): void {
  mkdirSync(dir, { recursive: true });
  copyMade(JSON.stringify(["empty repo", branch]), dir, (folder) => void git(folder, "init", "-q", "-b", branch));
}

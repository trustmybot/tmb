// git as the tests run it: in a folder, as the test author, failing loudly.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { TEST_AUTHOR } from "./values.ts";

/** Runs git in `cwd` as the test author and returns its trimmed output; throws with git's error when it fails. */
export function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", `user.name=${TEST_AUTHOR.name}`, "-c", `user.email=${TEST_AUTHOR.email}`, "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", timeout: 10_000 });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/** The lines of the repo's `.git/info/exclude` that are not comments or blank, in file order; none when it has no file. */
export function excludeLines(repo: string): string[] {
  const file = git(repo, "rev-parse", "--git-path", "info/exclude");
  return (existsSync(path.resolve(repo, file)) ? readFileSync(path.resolve(repo, file), "utf8") : "").split("\n").filter((line) => line !== "" && !line.startsWith("#"));
}

/** What `git status --porcelain -uall` prints in `repo`, one entry per line, sorted: empty when `git add -A` would add nothing. */
export function statusLines(repo: string): string[] {
  const result = spawnSync("git", ["status", "--porcelain", "-uall"], { cwd: repo, encoding: "utf8", timeout: 10_000 });
  return result.stdout.split("\n").filter((line) => line !== "").sort();
}

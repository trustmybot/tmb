// GitHub's pull requests as the review of a feature branch opens and finds them, through the
// GitHub command line.
import { spawnSync } from "node:child_process";

const PR_TIMEOUT_MS = 120_000;

/** A pull request gh opened, by its address, or what went wrong. */
export type OpenedPullRequest = { ok: true; url: string } | { ok: false; why: string };

/** GitHub's pull requests as the engine opens and finds them; tests pass a fake. */
export interface PullRequests {
  open(projectDir: string, args: readonly string[]): OpenedPullRequest;
  existing(projectDir: string, branch: string): string | null;
}

/** Opens the pull request with the GitHub command line; returns its address or what went wrong. */
export function openPullRequest(projectDir: string, args: readonly string[]): OpenedPullRequest {
  const result = spawnSync("gh", ["pr", "create", ...args], {
    cwd: projectDir,
    encoding: "utf8",
    timeout: PR_TIMEOUT_MS,
    env: { ...process.env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" },
  });
  if (result.error) return { ok: false, why: result.error.message };
  const said = `${result.stderr ?? ""}\n${result.stdout ?? ""}`.replace(/\s+/g, " ").trim();
  if (result.status !== 0) return { ok: false, why: said === "" ? `gh exited ${result.status}` : said };
  const url = (result.stdout ?? "").split("\n").map((line) => line.trim()).filter((line) => /^https?:\/\//.test(line)).at(-1);
  return url === undefined ? { ok: false, why: `gh printed no pull request address: ${said}` } : { ok: true, url };
}

/** The address of the open pull request from `branch`, when one is already open; null when none is or gh cannot say. */
export function existingPullRequest(projectDir: string, branch: string): string | null {
  const result = spawnSync("gh", ["pr", "list", "--head", branch, "--state", "open", "--json", "url", "--jq", ".[0].url"], {
    cwd: projectDir,
    encoding: "utf8",
    timeout: PR_TIMEOUT_MS,
    env: { ...process.env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" },
  });
  if (result.error || result.status !== 0) return null;
  const url = (result.stdout ?? "").trim();
  return /^https?:\/\/\S+$/.test(url) ? url : null;
}

/** The GitHub command line's pull requests. */
export const GH_PULL_REQUESTS: PullRequests = { open: openPullRequest, existing: existingPullRequest };

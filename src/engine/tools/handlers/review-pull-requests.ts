// GitHub's pull requests as the review of a feature branch opens and finds them, through the
// GitHub command line.
import { spawnSync } from "node:child_process";
import { type GithubRepo, githubRepoOf, issueRepoOf } from "../../platform/index.ts";

const PR_TIMEOUT_MS = 120_000;

/** A pull request gh opened, by its address, or what went wrong. */
export type OpenedPullRequest = { ok: true; url: string } | { ok: false; why: string };

/**
 * Where a pull request opens (trustmybot/tmb#411): empty for origin, as gh picks it; on a fork, the
 * repository issues come from, with the head on origin's owner.
 */
export type PullRequestTarget = { repo?: GithubRepo; headOwner?: string };

/** GitHub's pull requests as the engine opens and finds them; tests pass a fake. */
export interface PullRequests {
  open(projectDir: string, args: readonly string[], target: PullRequestTarget): OpenedPullRequest;
  existing(projectDir: string, branch: string, target: PullRequestTarget): string | null;
}

/**
 * The target of a pull request from `projectDir`: a fork when the issue repository and origin's are
 * both known and differ in owner or name, case ignored; otherwise origin, the empty target.
 */
export function pullRequestTargetOf(projectDir: string, issueRemote: string | null): PullRequestTarget {
  const origin = githubRepoOf(projectDir);
  const upstream = issueRepoOf(projectDir, issueRemote);
  if (origin === null || upstream === null) return {};
  const same = origin.owner.toLowerCase() === upstream.owner.toLowerCase() && origin.name.toLowerCase() === upstream.name.toLowerCase();
  return same ? {} : { repo: upstream, headOwner: origin.owner };
}

/** On a fork, the repository its branch is in, origin, as head_remote names it: host/owner/name; null otherwise. */
export function headRemoteOf(projectDir: string, target: PullRequestTarget): string | null {
  const origin = target.headOwner === undefined ? null : githubRepoOf(projectDir);
  return origin === null ? null : `${origin.host}/${origin.owner}/${origin.name}`;
}

/** The head as gh names it: `<owner>:<branch>` on a fork, else the branch. */
export function pullRequestHead(branch: string, target: PullRequestTarget): string {
  return target.headOwner === undefined ? branch : `${target.headOwner}:${branch}`;
}

/** The repository as gh's --repo names it: OWNER/NAME on github.com, HOST/OWNER/NAME elsewhere. */
function repoFlag(repo: GithubRepo): string {
  return repo.host.toLowerCase() === "github.com" ? `${repo.owner}/${repo.name}` : `${repo.host}/${repo.owner}/${repo.name}`;
}

/** gh's arguments to create the pull request: `args` as given, on the target's repository when it names one. */
export function createArguments(args: readonly string[], target: PullRequestTarget): string[] {
  return ["pr", "create", ...(target.repo === undefined ? [] : ["--repo", repoFlag(target.repo)]), ...args];
}

/** gh's arguments to list the open pull requests from `branch`: on a fork, on the target's repository with each head's owner. */
export function listArguments(branch: string, target: PullRequestTarget): string[] {
  if (target.repo === undefined) return ["pr", "list", "--head", branch, "--state", "open", "--json", "url", "--jq", ".[0].url"];
  return ["pr", "list", "--repo", repoFlag(target.repo), "--head", branch, "--state", "open", "--json", "url,headRepositoryOwner"];
}

/** The address gh's list printed: on a fork, of the first whose head owner is the target's; null when none is. */
export function listedPullRequest(stdout: string, target: PullRequestTarget): string | null {
  let url = stdout.trim();
  if (target.repo !== undefined) {
    let listed: unknown;
    try {
      listed = JSON.parse(url);
    } catch {
      return null;
    }
    if (!Array.isArray(listed)) return null;
    const owner = target.headOwner?.toLowerCase();
    const found = (listed as { url?: unknown; headRepositoryOwner?: { login?: unknown } }[]).find(
      (each) => typeof each?.headRepositoryOwner?.login === "string" && each.headRepositoryOwner.login.toLowerCase() === owner,
    );
    url = typeof found?.url === "string" ? found.url : "";
  }
  return /^https?:\/\/\S+$/.test(url) ? url : null;
}

const ghOptions = (projectDir: string) => ({
  cwd: projectDir,
  encoding: "utf8" as const,
  timeout: PR_TIMEOUT_MS,
  env: { ...process.env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" },
});

/** Opens the pull request with the GitHub command line; returns its address or what went wrong. */
export function openPullRequest(projectDir: string, args: readonly string[], target: PullRequestTarget): OpenedPullRequest {
  const result = spawnSync("gh", createArguments(args, target), ghOptions(projectDir));
  if (result.error) return { ok: false, why: result.error.message };
  const said = `${result.stderr ?? ""}\n${result.stdout ?? ""}`.replace(/\s+/g, " ").trim();
  if (result.status !== 0) return { ok: false, why: said === "" ? `gh exited ${result.status}` : said };
  const url = (result.stdout ?? "").split("\n").map((line) => line.trim()).filter((line) => /^https?:\/\//.test(line)).at(-1);
  return url === undefined ? { ok: false, why: `gh printed no pull request address: ${said}` } : { ok: true, url };
}

/** The address of the open pull request from `branch`, when one is already open; null when none is or gh cannot say. */
export function existingPullRequest(projectDir: string, branch: string, target: PullRequestTarget): string | null {
  const result = spawnSync("gh", listArguments(branch, target), ghOptions(projectDir));
  if (result.error || result.status !== 0) return null;
  return listedPullRequest(result.stdout ?? "", target);
}

/** The GitHub command line's pull requests. */
export const GH_PULL_REQUESTS: PullRequests = { open: openPullRequest, existing: existingPullRequest };

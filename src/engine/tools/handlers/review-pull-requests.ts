// GitHub's pull requests as the review of a feature branch opens and finds them, through the
// GitHub command line.
import { spawnSync } from "node:child_process";
import { type GithubRepo, githubRepoOf, issueRepoOf, withoutHandOverVariables } from "../../platform/index.ts";

const PR_TIMEOUT_MS = 120_000;

/** A pull request gh opened, by its address, or what went wrong. */
export type OpenedPullRequest = { ok: true; url: string } | { ok: false; why: string };

/**
 * Where a pull request opens (trustmybot/tmb#411), with origin's owner as headOwner on a fork.
 */
export type PullRequestTarget = { repo?: GithubRepo; headOwner?: string };

/** GitHub's pull requests as the engine opens and finds them; tests pass a fake. */
export interface PullRequests {
  open(projectDir: string, args: readonly string[], target: PullRequestTarget): OpenedPullRequest;
  existing(projectDir: string, branch: string, target: PullRequestTarget, base: string): string | null;
}

/**
 * The target of a pull request from `projectDir`: a fork when the issue repository and origin's are
 * both known and differ, case ignored. An empty target means the repository could not be resolved.
 */
export function pullRequestTargetOf(projectDir: string, issueRemote: string | null): PullRequestTarget {
  const origin = githubRepoOf(projectDir);
  const upstream = issueRepoOf(projectDir, issueRemote);
  if (origin === null || upstream === null) return {};
  const same = repositoryName(origin) === repositoryName(upstream);
  return same ? { repo: origin } : { repo: upstream, headOwner: origin.owner };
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

/** gh's arguments to create the pull request in the resolved target repository. */
export function createArguments(args: readonly string[], target: GithubRepo): string[] {
  return ["pr", "create", "--repo", repoFlag(target), ...args];
}

const PR_IDENTITY_FIELDS = "url,baseRefName,headRefName,headRepository";
const PULL_REQUEST_URL = /^https:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)$/i;

function repositoryName(repo: GithubRepo): string {
  return `${repo.host}/${repo.owner}/${repo.name}`.toLowerCase();
}

type PullRequestIdentity = {
  url: string | null;
  baseBranch: string | null;
  headBranch: string | null;
  headRepository: string | null;
};

function identityOf(view: Record<string, unknown>): PullRequestIdentity {
  const head = view.headRepository as { nameWithOwner?: unknown } | null | undefined;
  return {
    url: typeof view.url === "string" ? view.url : null,
    baseBranch: typeof view.baseRefName === "string" ? view.baseRefName : null,
    headBranch: typeof view.headRefName === "string" ? view.headRefName : null,
    headRepository: typeof head?.nameWithOwner === "string" ? head.nameWithOwner : null,
  };
}

export function matchesPullRequest(
  candidate: PullRequestIdentity,
  target: GithubRepo,
  base: string,
  origin: GithubRepo,
  branch: string,
): boolean {
  const url = candidate.url === null ? null : PULL_REQUEST_URL.exec(candidate.url);
  return url !== null
    && `${url[1]}/${url[2]}/${url[3]}`.toLowerCase() === repositoryName(target)
    && candidate.baseBranch === base
    && candidate.headBranch === branch
    && `${url[1]}/${candidate.headRepository ?? ""}`.toLowerCase() === repositoryName(origin);
}

export function listArguments(branch: string, target: GithubRepo, base: string): string[] {
  return ["pr", "list", "--repo", repoFlag(target), "--base", base, "--head", branch, "--state", "open", "--json", PR_IDENTITY_FIELDS];
}

export function listedPullRequest(stdout: string, target: GithubRepo, base: string, origin: GithubRepo, branch: string): string | null {
  let listed: unknown;
  try {
    listed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(listed)) return null;
  for (const entry of listed) {
    if (entry === null || typeof entry !== "object") continue;
    const candidate = identityOf(entry);
    if (matchesPullRequest(candidate, target, base, origin, branch)) return candidate.url;
  }
  return null;
}

const ghOptions = (projectDir: string) => ({
  cwd: projectDir,
  encoding: "utf8" as const,
  timeout: PR_TIMEOUT_MS,
  // gh runs git in the project, so git never sees the variables of a handed-over call.
  env: { ...withoutHandOverVariables(process.env), GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" },
});

/** Opens the pull request with the GitHub command line; returns its address or what went wrong. */
export function openPullRequest(projectDir: string, args: readonly string[], target: PullRequestTarget): OpenedPullRequest {
  if (target.repo === undefined) return { ok: false, why: "could not determine the pull request repository from origin and issue_remote" };
  const result = spawnSync("gh", createArguments(args, target.repo), ghOptions(projectDir));
  if (result.error) return { ok: false, why: result.error.message };
  const said = `${result.stderr ?? ""}\n${result.stdout ?? ""}`.replace(/\s+/g, " ").trim();
  if (result.status !== 0) return { ok: false, why: said === "" ? `gh exited ${result.status}` : said };
  const url = (result.stdout ?? "").split("\n").map((line) => line.trim()).filter((line) => /^https?:\/\//.test(line)).at(-1);
  return url === undefined ? { ok: false, why: `gh printed no pull request address: ${said}` } : { ok: true, url };
}

/** The address of the open pull request from `branch`, when one is already open; null when none is or gh cannot say. */
export function existingPullRequest(projectDir: string, branch: string, target: PullRequestTarget, base: string): string | null {
  const origin = githubRepoOf(projectDir);
  if (target.repo === undefined || origin === null) return null;
  const result = spawnSync("gh", listArguments(branch, target.repo, base), ghOptions(projectDir));
  if (result.error || result.status !== 0) return null;
  return listedPullRequest(result.stdout ?? "", target.repo, base, origin, branch);
}

/** The GitHub command line's pull requests. */
export const GH_PULL_REQUESTS: PullRequests = { open: openPullRequest, existing: existingPullRequest };

/** One check on a pull request's head as feature_merge judges it: passed, failing, or pending (queued or running). */
export type PullRequestCheck = { name: string; outcome: "passed" | "failing" | "pending" };

/** What GitHub says of a pull request before feature_merge merges it (trustmybot/tmb#570). */
export type PullRequestStatus = PullRequestIdentity & {
  /** OPEN, CLOSED or MERGED. */
  state: string;
  headCommit: string;
  /** MERGEABLE, CONFLICTING or UNKNOWN. */
  mergeable: string;
  /** CLEAN, BLOCKED, BEHIND, DIRTY, UNSTABLE, HAS_HOOKS, DRAFT or UNKNOWN. */
  mergeStateStatus: string;
  checks: PullRequestCheck[];
};

/** A pull request gh read, or what went wrong. */
export type ReadPullRequest = { ok: true; status: PullRequestStatus } | { ok: false; why: string };
/** A merge gh made, or what went wrong. */
export type MergedPullRequest = { ok: true } | { ok: false; why: string };

/** GitHub's pull requests as feature_merge reads and merges them; tests pass a fake. */
export interface PullRequestMerges {
  status(projectDir: string, url: string): ReadPullRequest;
  /** Squash-merges the pull request at `url`, only while its head is still `headCommit`. */
  squash(projectDir: string, url: string, headCommit: string): MergedPullRequest;
}

/** The fields gh's view asks for. */
export const STATUS_FIELDS = `${PR_IDENTITY_FIELDS},state,headRefOid,mergeable,mergeStateStatus,statusCheckRollup`;

/** gh's arguments to read the pull request at `url`. */
export function statusArguments(url: string): string[] {
  return ["pr", "view", url, "--json", STATUS_FIELDS];
}

/** gh's arguments to squash-merge the pull request at `url`, refused by GitHub if its head moved from `headCommit`. */
export function squashArguments(url: string, headCommit: string): string[] {
  return ["pr", "merge", url, "--squash", "--match-head-commit", headCommit];
}

// A check run's conclusions that count as passed; a status context's state SUCCESS does too.
const PASSED_CONCLUSIONS = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

/** One entry of gh's statusCheckRollup as a check: a check run by status and conclusion, a status context by state. */
function checkOf(entry: Record<string, unknown>): PullRequestCheck {
  const name = String(entry.name ?? entry.context ?? "a check");
  if (entry.__typename === "StatusContext" || (entry.state !== undefined && entry.status === undefined)) {
    const state = String(entry.state ?? "");
    return { name, outcome: state === "SUCCESS" ? "passed" : state === "PENDING" || state === "EXPECTED" ? "pending" : "failing" };
  }
  if (entry.status !== "COMPLETED") return { name, outcome: "pending" };
  return { name, outcome: PASSED_CONCLUSIONS.has(String(entry.conclusion ?? "")) ? "passed" : "failing" };
}

/** gh's view printed as JSON, read as a PullRequestStatus; null when it is not that shape. */
export function parsedPullRequestStatus(stdout: string): PullRequestStatus | null {
  let read: unknown;
  try {
    read = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (typeof read !== "object" || read === null) return null;
  const view = read as Record<string, unknown>;
  if (typeof view.state !== "string" || typeof view.headRefOid !== "string" || view.headRefOid === "") return null;
  const rollup = Array.isArray(view.statusCheckRollup) ? view.statusCheckRollup : [];
  return {
    ...identityOf(view),
    state: view.state,
    headCommit: view.headRefOid,
    mergeable: typeof view.mergeable === "string" ? view.mergeable : "UNKNOWN",
    mergeStateStatus: typeof view.mergeStateStatus === "string" ? view.mergeStateStatus : "UNKNOWN",
    checks: rollup.filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null).map(checkOf),
  };
}

/** What went wrong in a gh run, as one line; null when it exited 0. */
function ghFailure(result: ReturnType<typeof spawnSync>): string | null {
  if (result.error) return result.error.message;
  if (result.status === 0) return null;
  const said = `${result.stderr ?? ""}\n${result.stdout ?? ""}`.replace(/\s+/g, " ").trim();
  return said === "" ? `gh exited ${result.status}` : said;
}

/** Reads the pull request at `url` with the GitHub command line. */
export function readPullRequestStatus(projectDir: string, url: string): ReadPullRequest {
  const result = spawnSync("gh", statusArguments(url), ghOptions(projectDir));
  const failed = ghFailure(result);
  if (failed !== null) return { ok: false, why: failed };
  const status = parsedPullRequestStatus(result.stdout ?? "");
  return status === null ? { ok: false, why: `gh printed no pull request state: ${(result.stdout ?? "").trim().slice(0, 200)}` } : { ok: true, status };
}

/** Squash-merges the pull request at `url` with the GitHub command line, at `headCommit` only. */
export function squashPullRequest(projectDir: string, url: string, headCommit: string): MergedPullRequest {
  const result = spawnSync("gh", squashArguments(url, headCommit), ghOptions(projectDir));
  const failed = ghFailure(result);
  if (failed !== null) return { ok: false, why: failed };
  return { ok: true };
}

/** The GitHub command line's reads and merges for feature_merge. */
export const GH_PULL_REQUEST_MERGES: PullRequestMerges = { status: readPullRequestStatus, squash: squashPullRequest };

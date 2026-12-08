// The workflow scan's reading: the branching facts of one repo, from git (branches, remotes,
// tags, environment branches) and, with a GitHub origin and the Human's gh signed in, from GitHub
// (the last merged pull requests, and whether the repo is a fork). It only reads. A source it
// cannot read, such as gh absent or signed out, is no error: it is listed in `unread` with why.
import { ghApi, type GhResult, type GithubRepo, githubRepoOf, runGit } from "../platform/index.ts";
import { branchNames, ENVIRONMENT_BRANCH_NAMES, type EnvironmentBranch, type MergedPullRequest, recommendWorkflow, type UnreadSource, type WorkflowEvidence, type WorkflowRecommendation } from "./workflow-presets.ts";

/** How many of the last merged pull requests GitHub is asked for. */
export const MERGED_PULL_REQUESTS_READ = 30;
/** How many tags are listed; the count names them all. */
export const TAGS_LISTED = 50;
/** How many of an environment branch's latest merge commits are checked for merges of the base. */
const ENVIRONMENT_MERGES_READ = 20;

/** Sends one GraphQL query to GitHub through gh; a test passes a fake. */
export type GithubQuery = (dir: string, repo: GithubRepo, query: string, variables: Record<string, string>) => GhResult;

const GH_GRAPHQL: GithubQuery = (dir, repo, query, variables) => ghApi(dir, repo, "POST", "graphql", { query, ...variables });

const MERGED_PULLS_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    isFork
    pullRequests(states: MERGED, first: ${MERGED_PULL_REQUESTS_READ}, orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes { number baseRefName headRefName createdAt mergedAt additions deletions closingIssuesReferences { totalCount } }
    }
  }
}`;

function gitLines(dir: string, args: string[]): string[] | null {
  const result = runGit(dir, args);
  if (!result.ok) return null;
  return result.stdout === "" ? [] : result.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "");
}

function isAncestor(dir: string, commit: string, of: string): boolean {
  return runGit(dir, ["merge-base", "--is-ancestor", commit, of]).ok;
}

/** origin's default branch, else main or master where one exists, else the current branch. */
function baseBranchOf(dir: string, localBranches: string[], branchNames: Set<string>): string | null {
  const originHead = runGit(dir, ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]);
  if (originHead.ok && originHead.stdout.startsWith("refs/remotes/origin/")) return originHead.stdout.slice("refs/remotes/origin/".length);
  for (const name of ["main", "master"]) if (branchNames.has(name)) return name;
  const current = runGit(dir, ["symbolic-ref", "-q", "--short", "HEAD"]);
  return current.ok && localBranches.includes(current.stdout) ? current.stdout : null;
}

/** The ref of a branch by name: the local branch, else the first remote's. */
function refOf(name: string, localBranches: string[], remoteBranches: string[], remotes: string[]): string | null {
  if (localBranches.includes(name)) return `refs/heads/${name}`;
  for (const remote of remotes) if (remoteBranches.includes(`${remote}/${name}`)) return `refs/remotes/${remote}/${name}`;
  return null;
}

function environmentBranches(dir: string, baseRef: string | null, branchNames: Set<string>, refFor: (name: string) => string | null): EnvironmentBranch[] {
  const found: EnvironmentBranch[] = [];
  for (const name of ENVIRONMENT_BRANCH_NAMES) {
    const ref = branchNames.has(name) ? refFor(name) : null;
    if (ref === null) continue;
    if (baseRef === null) {
      found.push({ branch: name, mergesFromBase: 0, atBaseCommit: false });
      continue;
    }
    const merges = gitLines(dir, ["rev-list", "--merges", "--parents", "-n", String(ENVIRONMENT_MERGES_READ), ref]) ?? [];
    // A merge line is "<merge> <first parent> <merged-in parent>...": the merged-in side is base's when base holds it.
    const mergesFromBase = merges.filter((line) => line.split(" ").slice(2).some((parent) => isAncestor(dir, parent, baseRef))).length;
    found.push({ branch: name, mergesFromBase, atBaseCommit: isAncestor(dir, ref, baseRef) });
  }
  return found;
}

type PullNode = {
  number: number;
  baseRefName: string;
  headRefName: string;
  createdAt: string;
  mergedAt: string;
  additions: number;
  deletions: number;
  closingIssuesReferences?: { totalCount: number };
};

/** GitHub's facts, or why they could not be read. */
function readGithub(dir: string, query: GithubQuery): { github: WorkflowEvidence["github"] } | { unread: UnreadSource } {
  const repo = githubRepoOf(dir);
  if (repo === null) return { unread: { source: "github", why: "origin names no GitHub repository (no origin, or a local path)" } };
  if (!/(^|\.)github\./.test(repo.host)) return { unread: { source: "github", why: `origin is on ${repo.host}, not GitHub` } };
  const answer = query(dir, repo, MERGED_PULLS_QUERY, { owner: repo.owner, name: repo.name });
  if (!answer.ok) return { unread: { source: "github", why: `gh could not read ${repo.owner}/${repo.name}: ${answer.why}` } };
  try {
    const body = JSON.parse(answer.stdout) as { data?: { repository?: { isFork: boolean; pullRequests: { nodes: PullNode[] } } | null } };
    const repository = body.data?.repository;
    if (repository === undefined || repository === null) return { unread: { source: "github", why: `GitHub returned no repository ${repo.owner}/${repo.name}` } };
    const mergedPullRequests: MergedPullRequest[] = repository.pullRequests.nodes
      .map((node) => ({
        number: node.number,
        baseBranch: node.baseRefName,
        headBranch: node.headRefName,
        createdAt: node.createdAt,
        mergedAt: node.mergedAt,
        additions: node.additions,
        deletions: node.deletions,
        closesIssues: node.closingIssuesReferences?.totalCount ?? 0,
      }))
      .sort((a, b) => b.number - a.number);
    return { github: { repo: `${repo.owner}/${repo.name}`, isFork: repository.isFork, mergedPullRequests } };
  } catch {
    return { unread: { source: "github", why: "GitHub's answer was not JSON" } };
  }
}

/** Reads the branching facts of the repo at `dir`. `query` sends GitHub's query; gh by default. */
export function collectWorkflowEvidence(dir: string, query: GithubQuery = GH_GRAPHQL): WorkflowEvidence {
  const evidence: WorkflowEvidence = { hasHistory: false, baseBranch: null, localBranches: [], remoteBranches: [], remotes: [], tags: [], tagCount: 0, environmentBranches: [], github: null, unread: [] };
  const inside = runGit(dir, ["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok || inside.stdout !== "true") {
    evidence.unread.push({ source: "git", why: `${dir} is not in a git work tree` }, { source: "github", why: "no git repo to find a GitHub remote in" });
    return evidence;
  }
  const refs = gitLines(dir, ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes", "refs/tags"]);
  const remotes = gitLines(dir, ["remote"]);
  if (refs === null || remotes === null) {
    evidence.unread.push({ source: "git", why: "git could not list the repo's refs or remotes" });
  }
  evidence.remotes = [...(remotes ?? [])].sort();
  for (const ref of refs ?? []) {
    if (ref.startsWith("refs/heads/")) evidence.localBranches.push(ref.slice("refs/heads/".length));
    else if (ref.startsWith("refs/tags/")) evidence.tags.push(ref.slice("refs/tags/".length));
    else if (ref.startsWith("refs/remotes/") && !ref.endsWith("/HEAD")) evidence.remoteBranches.push(ref.slice("refs/remotes/".length));
  }
  evidence.localBranches.sort();
  evidence.remoteBranches.sort();
  evidence.tags.sort();
  evidence.tagCount = evidence.tags.length;
  evidence.tags = evidence.tags.slice(0, TAGS_LISTED);

  const hasCommit = runGit(dir, ["rev-parse", "--verify", "-q", "HEAD"]).ok;
  evidence.hasHistory = hasCommit || evidence.localBranches.length > 0 || evidence.remoteBranches.length > 0 || evidence.remotes.length > 0;
  if (!evidence.hasHistory) {
    evidence.unread.push({ source: "github", why: "the repo has no commit, branch or remote" });
    return evidence;
  }

  const names = new Set(branchNames(evidence));
  const refFor = (name: string) => refOf(name, evidence.localBranches, evidence.remoteBranches, evidence.remotes);
  evidence.baseBranch = baseBranchOf(dir, evidence.localBranches, names);
  const baseRef = evidence.baseBranch === null ? null : refFor(evidence.baseBranch);
  evidence.environmentBranches = environmentBranches(dir, baseRef, names, refFor);

  const github = readGithub(dir, query);
  if ("github" in github) evidence.github = github.github;
  else evidence.unread.push(github.unread);
  return evidence;
}

/** Scans the repo at `dir`: its evidence, and the preset the evidence points to. */
export function scanWorkflow(dir: string, query?: GithubQuery): { evidence: WorkflowEvidence } & WorkflowRecommendation {
  const evidence = collectWorkflowEvidence(dir, query);
  return { evidence, ...recommendWorkflow(evidence) };
}

// A pull request's commits. The record keeps only its head, its merge commit and their count, so the list is
// read from the repo's local clone, by git commands that change nothing and never reach the remote.
import type { Database } from "bun:sqlite";
import { execFile } from "node:child_process";
import { repoDirOf, withoutHandOverVariables } from "../../engine/index.ts";
import { PULL_REQUEST_STATE_SQL } from "./pull-request-reads.ts";

/** The most commits one answer lists, the number GitHub's own list stops at. */
export const PULL_REQUEST_COMMITS_CAP = 250;

export type PullRequestCommit = {
  sha: string;
  subject: string;
  author: string;
  committed_at: string;
  /** The task the record ties the commit to; null when it ties it to none. */
  task_id: string | null;
  task_title: string | null;
};

/** GET /api/pull-requests/:id/commits. */
export type PullRequestCommits = {
  /** Oldest first, at most `PULL_REQUEST_COMMITS_CAP`. */
  commits: PullRequestCommit[];
  /** How many the clone holds, those past the cap included. */
  total: number;
  /** How many the remote counts; null when not recorded. */
  stored_count: number | null;
  /** Why there is no list: the record lacks what names the commits, or the clone lacks them; null when it was read. */
  missing: "not_stored" | "not_in_clone" | null;
};

/** Runs one git command in a folder and gives what it printed; null when it failed. */
export type GitReader = (dir: string, args: readonly string[]) => Promise<string | null>;

const GIT_TIMEOUT_MS = 10_000;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
/** A partial clone fetches an object it lacks when a read asks for it: no lazy fetch, and no transport for a git too old to know that. */
const LOCAL_ONLY_ENV = { GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "none", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };

/** The git on this machine, without blocking the server's other answers as the engine's runGit would. */
export const readGit: GitReader = (dir, args) =>
  new Promise((resolve) => {
    execFile(
      "git",
      [...args],
      { cwd: dir, encoding: "utf8", timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true, env: { ...withoutHandOverVariables(process.env), ...LOCAL_ONLY_ENV } },
      (error, stdout) => resolve(error === null ? stdout.trim() : null),
    );
  });

const FULL_HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const fullHash = (value: string | null): string | null => {
  const hash = value?.toLowerCase() ?? "";
  return FULL_HASH.test(hash) ? hash : null;
};

type StoredPull = { state: string; head_commit: string | null; merge_commit: string | null; base_branch: string | null; commit_count: number | null; repo: string };
type Graph = ReadonlyMap<string, readonly string[]>;

const linesOf = (output: string): string[] => (output === "" ? [] : output.split("\n"));

/**
 * The commits whose history the pull request's commits are not in; none when the clone cannot tell. An open pull
 * request leaves out what the local base branch or origin's fetched copy of it holds: the newer of the two holds
 * the other, and two that have diverged are both left out.
 */
async function basesOf(pull: StoredPull, head: string, git: (...args: string[]) => Promise<string | null>): Promise<string[]> {
  const merged = pull.state === "merged";
  const merge = merged ? fullHash(pull.merge_commit) : null;
  if (merge !== null) {
    const [, first, second] = ((await git("rev-list", "--parents", "--max-count=1", merge, "--")) ?? "").split(" ");
    if (first !== undefined && second !== undefined) return [first];
  }
  if (pull.base_branch === null) return [];
  const commitOf = (ref: string) => git("rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
  const local = await commitOf(`refs/heads/${pull.base_branch}`);
  if (merged) {
    const tip = local ?? (await commitOf(`refs/remotes/origin/${pull.base_branch}`));
    const fork = tip === null ? null : await git("merge-base", head, tip);
    return fork === null ? [] : [fork];
  }
  const fetched = await commitOf(`refs/remotes/origin/${pull.base_branch}`);
  return [...new Set([local, fetched].filter((tip) => tip !== null))];
}

type TaskRange = { id: string; title: string; tip: string; from: string | null };

/** Every commit the record holds as a task's, with the commit its branch then stood on: the feature branch's tip it was folded onto, else the base it was cut from. */
const TASK_RANGES_SQL = `
WITH listed AS (SELECT value AS sha FROM json_each(?1))
SELECT t.id, t.title, json_extract(e.data, '$.commit_sha') AS tip, COALESCE(json_extract(e.data, '$.from'), t.base_commit) AS "from"
FROM events e JOIN tasks t ON t.id = e.record_id
WHERE e.record_kind = 'task' AND json_extract(e.data, '$.commit_sha') IN (SELECT sha FROM listed)
UNION SELECT t.id, t.title, t.commit_sha, t.base_commit FROM tasks t WHERE t.commit_sha IN (SELECT sha FROM listed)
ORDER BY 1`;

function reachableFrom(start: string, graph: Graph): Set<string> {
  const reached = new Set<string>();
  const waiting = [start];
  for (let sha = waiting.pop(); sha !== undefined; sha = waiting.pop()) {
    const parents = graph.get(sha);
    if (parents === undefined || reached.has(sha)) continue;
    reached.add(sha);
    waiting.push(...parents);
  }
  return reached;
}

/**
 * The commits from a task's base to its tip, less those another task's tip already held, as when the task was
 * rebased onto it; none when the tip does not descend from that base.
 */
function commitsInRange({ id, tip, from }: TaskRange, ranges: readonly TaskRange[], graph: Graph): string[] {
  if (from === null) return [];
  const ofTip = reachableFrom(tip, graph);
  const descends = ofTip.has(from) || [...ofTip].some((sha) => graph.get(sha)!.includes(from));
  if (!descends) return [];
  const earlier = ranges.filter((other) => other.id !== id && other.tip !== tip && ofTip.has(other.tip)).map((other) => other.tip);
  const before = [from, ...earlier].map((sha) => reachableFrom(sha, graph));
  return [...ofTip].filter((sha) => !before.some((held) => held.has(sha)));
}

/** The task of each commit, by what the record holds: a task that recorded the commit itself goes before one whose branch only contains it. */
function tasksByCommit(db: Database, graph: Graph): Map<string, TaskRange> {
  const ranges = db.query(TASK_RANGES_SQL).all(JSON.stringify([...graph.keys()])) as TaskRange[];
  const tasks = new Map<string, TaskRange>();
  for (const range of ranges) if (!tasks.has(range.tip)) tasks.set(range.tip, range);
  for (const range of ranges) for (const sha of commitsInRange(range, ranges, graph)) if (!tasks.has(sha)) tasks.set(sha, range);
  return tasks;
}

/** The commits reachable from the pull request's head and not from its base, each with its task; null when the record holds no such pull request. */
export async function pullRequestCommits(db: Database, projectDir: string, id: string, read: GitReader = readGit): Promise<PullRequestCommits | null> {
  const pull = db
    .query(
      `SELECT ${PULL_REQUEST_STATE_SQL} AS state, p.head_commit, p.merge_commit, p.base_branch, p.commit_count, r.path AS repo
       FROM pull_requests p JOIN repos r ON r.id = p.repo_id LEFT JOIN features f ON f.id = p.feature_id WHERE p.id = ?`,
    )
    .get(id) as StoredPull | null;
  if (pull === null) return null;
  const without = (missing: PullRequestCommits["missing"]): PullRequestCommits => ({ commits: [], total: 0, stored_count: pull.commit_count, missing });

  const head = fullHash(pull.head_commit);
  if (head === null) return without("not_stored");
  const git = (...args: string[]) => read(repoDirOf(projectDir, pull.repo), args);
  if ((await git("cat-file", "-e", `${head}^{commit}`)) === null) return without("not_in_clone");
  const bases = await basesOf(pull, head, git);
  if (bases.length === 0) return without(pull.base_branch === null ? "not_stored" : "not_in_clone");

  const range = [head, ...bases.map((base) => `^${base}`), "--"];
  const listed = await git("rev-list", "--topo-order", "--reverse", "--parents", ...range);
  if (listed === null) return without("not_in_clone");
  const graph: Graph = new Map(linesOf(listed).map((line): [string, string[]] => {
    const [sha, ...parents] = line.split(" ");
    return [sha!, parents];
  }));
  // git cuts a list before it reverses it, so the newest are skipped to keep the oldest.
  const newest = Math.max(0, graph.size - PULL_REQUEST_COMMITS_CAP);
  const log = await git("-c", "log.showSignature=false", "log", "--topo-order", "--reverse", "--no-color", "--encoding=UTF-8", `--skip=${newest}`, `--max-count=${PULL_REQUEST_COMMITS_CAP}`, "--format=%H%x00%an%x00%cI%x00%s", ...range);
  if (log === null) return without("not_in_clone");
  const tasks = tasksByCommit(db, graph);
  const commits = linesOf(log).map((line): PullRequestCommit => {
    const [sha, author, committed_at, subject] = line.split("\0") as [string, string, string, string];
    const task = tasks.get(sha);
    return { sha, subject, author, committed_at, task_id: task?.id ?? null, task_title: task?.title ?? null };
  });
  return { commits, total: graph.size, stored_count: pull.commit_count, missing: null };
}

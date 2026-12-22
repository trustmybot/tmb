import { emptySyncRow, type Store } from "../engine/index.ts";
import { syncerActor } from "./fold.ts";
import { type Repo, remoteName } from "./github.ts";
import { type Ask, nextPage, waitAsked } from "./transport.ts";

const CHECKS_ROW = "failed_checks";
const REQUESTS_PER_POLL = 12;
const FAILURES = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure", "stale"]);

type Target = {
  id: string;
  number: number;
  commitPage: number;
  commitIndex: number;
  checkPage: number;
  headSha?: string;
  headPage?: number;
};

export type CheckTarget = Pick<Target, "id" | "number">;

/** Resume each PR independently; completed open PRs can be added again on the next poll. */
export async function refreshFailedChecks(options: {
  store: Store;
  repo: Repo;
  ask: Ask;
  targets: readonly CheckTarget[];
  priority?: readonly CheckTarget[];
  restart?: readonly CheckTarget[];
  now: () => Date;
}): Promise<void> {
  const { store, repo, ask, targets, now } = options;
  const remote = remoteName(repo);
  const rows = store.mirror.syncRows(remote);
  const row = rows.find((entry) => entry.list === CHECKS_ROW) ?? emptySyncRow(remote, CHECKS_ROW);
  let queue: Target[] = [];
  try {
    const parsed: unknown = JSON.parse(row.resume ?? "[]");
    if (Array.isArray(parsed)) queue = parsed.filter((entry): entry is Target =>
      typeof entry?.id === "string" && Number.isSafeInteger(entry.number) && entry.number > 0 &&
      Number.isSafeInteger(entry.commitPage) && entry.commitPage > 0 &&
      Number.isSafeInteger(entry.commitIndex) && entry.commitIndex >= 0 &&
      Number.isSafeInteger(entry.checkPage) && entry.checkPage > 0);
  } catch {}
  const queued = new Set(queue.map((entry) => entry.id));
  for (const target of targets) {
    if (queued.has(target.id)) continue;
    queue.push({ ...target, commitPage: 1, commitIndex: 0, checkPage: 1 });
    queued.add(target.id);
  }
  const restart = new Set(options.restart?.map((target) => target.id));
  for (const target of queue) {
    if (restart.has(target.id)) Object.assign(target, { commitPage: 1, commitIndex: 0, checkPage: 1 });
  }
  if (queue.length === 0) return;
  const priority = new Set(options.priority?.map((target) => target.id));
  queue = [...queue.filter((target) => priority.has(target.id)), ...queue.filter((target) => !priority.has(target.id))];
  const wait = rows.flatMap((entry) => entry.waitUntil === null ? [] : [entry.waitUntil]).sort().at(-1) ?? null;
  if (wait !== null && Date.parse(wait) > now().getTime()) {
    store.mirror.putSyncRow({ ...row, resume: JSON.stringify(queue) });
    return;
  }

  let remaining = REQUESTS_PER_POLL;
  let waitUntil: string | null = null;
  let error: string | null = null;
  const get = async (path: string): Promise<{ body: any; next: boolean } | null> => {
    if (remaining === 0) return null;
    remaining--;
    try {
      const answer = await ask({ host: repo.host, path });
      if (!answer.sent) { error = answer.said; return null; }
      waitUntil = waitAsked(answer, now());
      if (answer.status !== 200) { error = `check read returned HTTP ${answer.status}`; return null; }
      return { body: JSON.parse(answer.body), next: nextPage(answer.headers) !== null };
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
      return null;
    }
  };
  const root = `repos/${repo.owner}/${repo.name}`;
  const commitPages = new Map<string, { body: any; next: boolean }>();
  const headsChecked = new Set<string>();
  const failedHeads = new Set<string>();
  const retryHeads: Target[] = [];
  const completeTarget = () => {
    const completed = queue.shift()!;
    if (failedHeads.has(completed.id)) retryHeads.push(completed);
  };
  const ingest = (target: Target, sha: string, runs: any[]) => {
    for (const run of runs) {
      const conclusion = typeof run?.conclusion === "string" ? run.conclusion.toLowerCase() : "";
      if (run?.head_sha !== sha || !FAILURES.has(conclusion) || !Number.isSafeInteger(run.id) ||
        [run.completed_at, run.name, run.html_url].some((value) => typeof value !== "string" || !value.trim())) continue;
      if (Array.isArray(run.pull_requests) && run.pull_requests.length > 0 &&
        run.pull_requests.every((pr: any) => Number.isSafeInteger(pr?.number) && pr.number !== target.number)) continue;
      store.ingestFailedPullRequestCheck(syncerActor(null), {
        pullRequestId: target.id,
        remoteRunId: String(run.id),
        attempt: Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0 ? run.run_attempt : 1,
        headCommit: sha,
        name: run.name,
        conclusion,
        endedAt: run.completed_at,
        url: run.html_url,
      });
    }
  };
  while (queue.length > 0 && remaining > 0) {
    const target = queue[0]!;
    const head = store.mirror.rowOf("pull_request", target.id)?.head_commit;
    if (typeof head === "string" && head && !headsChecked.has(target.id)) {
      if (target.headSha !== head) { target.headSha = head; target.headPage = 1; }
      const page = target.headPage ?? 1;
      const checks = await get(`${root}/commits/${encodeURIComponent(head)}/check-runs?filter=all&per_page=100&page=${page}`);
      if (checks === null || !Array.isArray(checks.body?.check_runs)) {
        error ??= "invalid head check runs response";
        if (waitUntil !== null || remaining === 0) break;
        failedHeads.add(target.id);
        headsChecked.add(target.id);
        continue;
      }
      ingest(target, head, checks.body.check_runs);
      if (checks.next) target.headPage = page + 1;
      else { target.headPage = 1; headsChecked.add(target.id); }
      continue;
    }
    const pageKey = `${target.number}:${target.commitPage}`;
    let commits = commitPages.get(pageKey);
    if (!commits) {
      const fetched = await get(`${root}/pulls/${target.number}/commits?per_page=100&page=${target.commitPage}`);
      if (fetched !== null && Array.isArray(fetched.body)) {
        commits = fetched;
        commitPages.set(pageKey, fetched);
      }
    }
    if (!commits) {
      error ??= "invalid pull request commits response";
      if (waitUntil === null) queue.push(queue.shift()!);
      break;
    }
    if (target.commitIndex >= commits.body.length) {
      if (commits.next) { target.commitPage++; target.commitIndex = 0; continue; }
      completeTarget();
      continue;
    }
    const sha = commits.body[target.commitIndex]?.sha;
    if (typeof sha !== "string" || !sha) { error = "commit has no SHA"; break; }
    if (sha === head && headsChecked.has(target.id)) {
      target.checkPage = 1;
      target.commitIndex++;
      if (target.commitIndex >= commits.body.length) {
        if (commits.next) { target.commitPage++; target.commitIndex = 0; }
        else completeTarget();
      }
      continue;
    }
    const checks = await get(`${root}/commits/${encodeURIComponent(sha)}/check-runs?filter=all&per_page=100&page=${target.checkPage}`);
    if (checks === null || !Array.isArray(checks.body?.check_runs)) {
      error ??= "invalid check runs response";
      if (waitUntil === null) queue.push(queue.shift()!);
      break;
    }
    ingest(target, sha, checks.body.check_runs);
    if (checks.next) target.checkPage++;
    else {
      target.checkPage = 1;
      target.commitIndex++;
      if (target.commitIndex >= commits.body.length) {
        if (commits.next) { target.commitPage++; target.commitIndex = 0; }
        else completeTarget();
      }
    }
    if (queue[0] === target) queue.push(queue.shift()!);
  }
  queue.push(...retryHeads);
  store.mirror.putSyncRow({ ...row, resume: JSON.stringify(queue), syncedAt: error === null ? now().toISOString() : row.syncedAt, waitUntil, lastError: error, claimedBy: null, claimUntil: null });
}

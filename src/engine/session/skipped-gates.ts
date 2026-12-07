// A review gate that was skipped (trustmybot/tmb#70): a pull request the record holds as merged into
// a repo's base branch whose head commit no passing review and no waiver names. Read from the
// record's mirrored pull requests alone: no table of its own, and no call to the remote. The health
// check names the newest few and counts the rest; the session start names each once, at the first start after its merge.
import { sessionOfActor, type StoredEvent, type Store, type UngatedPullRequest } from "../record/index.ts";
import { detectBaseBranch, repoDirOf, type Settings } from "../workspace/index.ts";

/** A pull request that skipped the review gate, with the base branch it merged into. */
export type SkippedGate = UngatedPullRequest & { base: string };

/** The base branch of a repo: its setting, else the one git shows; null when neither names one. */
export function repoBaseBranch(projectDir: string, settings: Settings, repo: string | null): string | null {
  const set = repo === null ? settings.base_branch : (settings.repos?.[repo]?.base_branch ?? null);
  return set ?? detectBaseBranch(repoDirOf(projectDir, repo));
}

/**
 * Every merged pull request whose head holds no passing review and no waiver and that merged into
 * its repo's base branch, oldest first. One whose base branch the record does not hold, as a truest
 * task's that tmb opened, targets the base. A pull request merged into another branch is not named.
 * `baseOf` is asked once per repo, since it may run git when the repo's base branch is not set.
 */
export function skippedGates(store: Store, baseOf: (repo: string | null) => string | null): SkippedGate[] {
  const gates: SkippedGate[] = [];
  const bases = new Map<string | null, string | null>();
  for (const pullRequest of store.ungatedMergedPullRequests()) {
    if (!bases.has(pullRequest.repo)) bases.set(pullRequest.repo, baseOf(pullRequest.repo));
    const base = bases.get(pullRequest.repo) ?? null;
    if (base === null || (pullRequest.baseBranch !== null && pullRequest.baseBranch !== base)) continue;
    gates.push({ ...pullRequest, base });
  }
  return gates;
}

/** One line naming a skipped gate by its address and its head commit. */
export function skippedGateLine(gate: SkippedGate): string {
  const repo = gate.repo === null ? "" : `${gate.repo}: `;
  return `${repo}${gate.url} merged into ${gate.base} at head ${gate.headCommit} with no passing review or waiver in the record: a skipped review gate`;
}

/** Which ends a session start tells: after `since`, up to the event `through`, and not those the session `exceptSession` wrote. */
export type SkippedGateWindow = { since: string | null; through: string | null; exceptSession: string | null };

/** The newest event that recorded the pull request `id` as merged, whether it came in merged or moved there. */
function mergedEvent(store: Store, id: string): StoredEvent | null {
  return store.history(id).findLast((event) => event.data.state === "merged") ?? null;
}

/**
 * The skipped gates whose merge the record learned of inside `window`, as lines: the session start
 * names each once, at the first planner session after the merge.
 */
export function skippedGatesEnded(store: Store, projectDir: string, settings: Settings, window: SkippedGateWindow): string[] {
  if (window.through === null) return [];
  const lines: string[] = [];
  for (const gate of skippedGates(store, (repo) => repoBaseBranch(projectDir, settings, repo))) {
    const event = mergedEvent(store, gate.id);
    if (event === null || event.id > window.through) continue;
    if (window.since !== null && event.at <= window.since) continue;
    if (window.exceptSession !== null && sessionOfActor(event.actor) === window.exceptSession) continue;
    lines.push(skippedGateLine(gate));
  }
  return lines;
}

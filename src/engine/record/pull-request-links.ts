// The rule that links a pull request tmb did not link itself to the work it belongs to, by what the
// record holds: no git command and no request, so it gives the same answer on any machine
// (docs/architecture/TRAJECTORY.md, "A pull request is linked to its work by evidence").
import type { EventLog } from "./event-log.ts";
import { DONE, type PullRequestLinkSource } from "./values.ts";

/** What of a pull request's row the rule reads. */
export type LinkCandidate = { repo_id: string; head_commit: string | null; head_branch: string | null; head_remote: string | null };
export type LinkEvidenceSource = Exclude<PullRequestLinkSource, "tmb">;
/** A link by evidence, or the several tasks or feature branches one piece of evidence names, by their ids and names. */
export type EvidenceMatch =
  | { by: LinkEvidenceSource; link: { feature_id: string } | { task_id: string } }
  | { by: LinkEvidenceSource; ambiguous: { tasks: string[]; features: string[] } };

/** The tasks and feature branches one commit or branch name names. */
type Named = { tasks: Set<string>; features: Set<string> };
type TaskRow = { id: string; repo_id: string; branch: string | null; commit_sha: string | null; feature_id: string | null };

const keyOf = (repoId: string, name: string): string => `${repoId} ${name}`;

/** What the record holds that ties a commit or a branch name to work, read once for all the pull requests judged with it. */
export class LinkEvidence {
  private readonly commits = new Map<string, Named>();
  private readonly branches = new Map<string, Named>();
  private readonly remotes: ReadonlySet<string>;
  private readonly featureNames: ReadonlyMap<string, string>;
  private readonly featureOf: ReadonlyMap<string, string | null>;

  constructor(log: EventLog) {
    const all = <T>(sql: string, ...params: string[]): T[] => log.db.query(sql).all(...params) as T[];
    const tasks = all<TaskRow>("SELECT id, repo_id, branch, commit_sha, feature_id FROM tasks");
    const features = all<{ id: string; name: string; repo_id: string }>("SELECT id, name, repo_id FROM features");
    this.featureOf = new Map(tasks.map((task) => [task.id, task.feature_id]));
    this.featureNames = new Map(features.map((feature) => [feature.id, feature.name]));
    this.remotes = new Set(all<{ repo_id: string; url: string }>("SELECT repo_id, url FROM remotes").map((row) => keyOf(row.repo_id, row.url.toLowerCase())));
    const add = (to: Map<string, Named>, repoId: string, name: string | null, kind: keyof Named, id: string): void => {
      if (name === null || name === "") return;
      const key = keyOf(repoId, name);
      if (!to.has(key)) to.set(key, { tasks: new Set(), features: new Set() });
      to.get(key)![kind].add(id);
    };
    for (const task of tasks) {
      add(this.commits, task.repo_id, task.commit_sha, "tasks", task.id);
      add(this.branches, task.repo_id, task.branch, "tasks", task.id);
    }
    for (const feature of features) add(this.branches, feature.repo_id, feature.name, "features", feature.id);
    // Each fold of a task, one of a task reopened since included.
    for (const fold of all<{ id: string; repo_id: string; commit_sha: string }>(
      `SELECT tasks.id, tasks.repo_id, json_extract(events.data, '$.commit_sha') AS commit_sha FROM events JOIN tasks ON tasks.id = events.record_id
       WHERE events.record_kind = 'task' AND tasks.feature_id IS NOT NULL AND json_extract(events.data, '$.state') = ? AND json_type(events.data, '$.commit_sha') = 'text'`,
      DONE,
    ))
      add(this.commits, fold.repo_id, fold.commit_sha, "tasks", fold.id);
    for (const review of all<{ id: string; repo_id: string; commit_sha: string }>("SELECT features.id, features.repo_id, reviews.commit_sha FROM reviews JOIN features ON features.id = reviews.feature_id"))
      add(this.commits, review.repo_id, review.commit_sha, "features", review.id);
    // The merge commit that brought the base branch in is the feature branch's own; any other move may leave its tip on a commit of the base's.
    for (const tip of all<{ id: string; repo_id: string; commit_sha: string }>(
      `SELECT features.id, features.repo_id, json_extract(events.data, '$.to') AS commit_sha FROM events JOIN features ON features.id = events.record_id
       WHERE events.record_kind = 'feature' AND json_extract(events.data, '$.how') = 'merged' AND json_type(events.data, '$.to') = 'text'`,
    ))
      add(this.commits, tip.repo_id, tip.commit_sha, "features", tip.id);
  }

  /** What the pull request's head commit names, else its head branch, the first that names anything; null when neither does. */
  matchOf({ repo_id, head_commit, head_branch, head_remote }: LinkCandidate): EvidenceMatch | null {
    const byCommit = head_commit === null ? undefined : this.commits.get(keyOf(repo_id, head_commit));
    if (byCommit !== undefined) return this.workOf("commit", byCommit);
    // A fork's branch may have any name, so only a branch of the repo's own remotes says whose it is.
    if (head_branch === null || head_remote === null || !this.remotes.has(keyOf(repo_id, head_remote.toLowerCase()))) return null;
    const byBranch = this.branches.get(keyOf(repo_id, head_branch));
    return byBranch === undefined ? null : this.workOf("branch_name", byBranch);
  }

  /** The one work these name: a commit or name of a task and of its own feature branch is one match, the feature branch's. */
  private workOf(by: LinkEvidenceSource, { tasks, features }: Named): EvidenceMatch {
    const [task] = tasks;
    const own = task === undefined ? null : this.featureOf.get(task)!;
    // A commit of a task on a feature branch is on that branch; a task's branch name holds that task alone.
    const named = new Set(by === "commit" && own !== null ? [...features, own] : features);
    const separate = named.size === 1 && task !== undefined && !named.has(own ?? "");
    if (tasks.size > 1 || named.size > 1 || separate) return { by, ambiguous: { tasks: [...tasks], features: [...named].map((id) => this.featureNames.get(id)!) } };
    const [feature] = named;
    return { by, link: feature !== undefined ? { feature_id: feature } : { task_id: task! } };
  }
}

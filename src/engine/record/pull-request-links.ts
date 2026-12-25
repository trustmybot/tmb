// The rule that links a pull request tmb did not link itself to the work it belongs to, by what the
// record holds: no git command and no request, so it gives the same answer on any machine
// (docs/architecture/TRAJECTORY.md, "A pull request is linked to its work by evidence").
import type { EventLog } from "./event-log.ts";
import type { LinkedTask } from "./pull-request-tasks.ts";
import { DONE, MERGED, type PullRequestLinkSource, RENAMED_STATES } from "./values.ts";

/** What of a pull request's row the rule reads. */
export type LinkCandidate = { repo_id: string; head_commit: string | null; head_branch: string | null; head_remote: string | null };
/** What of it the links to its tasks need more: its link, its base branch, and when it was opened and ended, null while open or when the remote gave no time. */
export type TaskLinkCandidate = LinkCandidate & {
  id: string;
  feature_id: string | null;
  task_id: string | null;
  link_source: PullRequestLinkSource | null;
  base_branch: string | null;
  opened_at: string;
  ended_at: string | null;
};
export type LinkEvidenceSource = Exclude<PullRequestLinkSource, "tmb">;
/** A link by evidence, or the several tasks or feature branches one piece of evidence names, by their ids and names. */
export type EvidenceMatch =
  | { by: LinkEvidenceSource; link: { feature_id: string } | { task_id: string } }
  | { by: LinkEvidenceSource; ambiguous: { tasks: string[]; features: string[] } };

/** The tasks and feature branches one commit or branch name names. */
type Named = { tasks: Set<string>; features: Set<string> };
type TaskRow = { id: string; repo_id: string; branch: string | null; commit_sha: string | null; feature_id: string | null };

/** The state of a folded task, as events of any age name it. */
const DONE_AS_WRITTEN = JSON.stringify([DONE, ...Object.entries(RENAMED_STATES.task).filter(([, now]) => now === DONE).map(([old]) => old)]);

/** A time to the whole second, as the remote keeps it. */
const secondOf = (at: string): number => Math.floor(Date.parse(at) / 1000);

/** Puts `value` under `key`, after those already there. */
function addTo<T>(map: Map<string, T[]>, key: string, value: T): void {
  const held = map.get(key);
  if (held === undefined) map.set(key, [value]);
  else held.push(value);
}

const keyOf = (repoId: string, name: string): string => `${repoId} ${name}`;

/** What the record holds that ties a commit or a branch name to work, read once for all the pull requests judged with it. */
export class LinkEvidence {
  private readonly commits = new Map<string, Named>();
  private readonly branches = new Map<string, Named>();
  private readonly remotes: ReadonlySet<string>;
  private readonly featureNames: ReadonlyMap<string, string>;
  private readonly featureOf: ReadonlyMap<string, string | null>;
  /** Each fold into a feature branch, by the branch's id. */
  private readonly folds = new Map<string, { task: string; at: number }[]>();
  /** When each feature branch was started again after a merge, oldest first. */
  private readonly newRounds = new Map<string, number[]>();
  private bases: ReadonlyMap<string, { at: number; pullRequestId: string | null }[]> | null = null;

  constructor(private readonly log: EventLog) {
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
    for (const fold of all<{ id: string; repo_id: string; feature_id: string; commit_sha: string; at: string }>(
      `SELECT tasks.id, tasks.repo_id, tasks.feature_id, events.at, json_extract(events.data, '$.commit_sha') AS commit_sha FROM events JOIN tasks ON tasks.id = events.record_id
       WHERE events.record_kind = 'task' AND tasks.feature_id IS NOT NULL AND json_extract(events.data, '$.state') IN (SELECT value FROM json_each(?)) AND json_type(events.data, '$.commit_sha') = 'text'`,
      DONE_AS_WRITTEN,
    )) {
      add(this.commits, fold.repo_id, fold.commit_sha, "tasks", fold.id);
      addTo(this.folds, fold.feature_id, { task: fold.id, at: Date.parse(fold.at) });
    }
    for (const { id, at } of all<{ id: string; at: string }>("SELECT record_id AS id, at FROM events WHERE record_kind = 'feature' AND json_extract(data, '$.reopened_from') = ? ORDER BY id", MERGED)) addTo(this.newRounds, id, Date.parse(at));
    // A panel report names a commit of the branch as a verdict does.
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

  /**
   * The tasks a pull request is linked to, oldest first: each one it delivers, as the pull request tmb linked to the
   * task or to its feature branch, and each one with a commit among `commits` or as its head commit. A commit the
   * record holds as one of its base branch names none.
   */
  tasksOf(pullRequest: TaskLinkCandidate, commits: readonly string[]): LinkedTask[] {
    const links = new Map<string, LinkedTask>();
    for (const commit of new Set([...commits, pullRequest.head_commit ?? ""])) {
      const tasks = this.commits.get(keyOf(pullRequest.repo_id, commit))?.tasks;
      if (tasks === undefined || tasks.size === 0 || this.isOnBase(pullRequest, commit)) continue;
      for (const task of tasks) links.set(task, { task, linkSource: "commit" });
    }
    for (const task of this.deliveredBy(pullRequest)) links.set(task, { task, linkSource: "tmb" });
    return [...links.values()].sort((a, b) => (a.task < b.task ? -1 : 1));
  }

  /** The tasks of the pull request tmb linked: its own, else those folded into its feature branch in the round it was opened in, up to its end. */
  private deliveredBy({ link_source, feature_id, task_id, opened_at, ended_at }: TaskLinkCandidate): string[] {
    if (link_source !== "tmb") return [];
    if (task_id !== null) return [task_id];
    const starts = this.newRounds.get(feature_id!) ?? [];
    const started = starts.findLast((at) => Math.floor(at / 1000) <= secondOf(opened_at)) ?? -Infinity;
    const next = starts.find((at) => Math.floor(at / 1000) > secondOf(opened_at)) ?? Infinity;
    return (this.folds.get(feature_id!) ?? []).filter(({ at }) => at >= started && at < next && (ended_at === null || Math.floor(at / 1000) <= secondOf(ended_at))).map(({ task }) => task);
  }

  /**
   * Whether the record held the commit as one of the pull request's base branch before the pull request ended: where a
   * feature branch of that base started or took it in, or what another pull request merged into it.
   */
  private isOnBase({ id, repo_id, base_branch, ended_at }: TaskLinkCandidate, commit: string): boolean {
    if (base_branch === null) return false;
    this.bases ??= this.readBases();
    const held = this.bases.get(keyOf(repo_id, `${base_branch} ${commit}`)) ?? [];
    return held.some(({ at, pullRequestId }) => pullRequestId !== id && (ended_at === null || at < Date.parse(ended_at)));
  }

  /** Read only once a commit names a task, so after the fold wrote every pull request it brings. */
  private readBases(): Map<string, { at: number; pullRequestId: string | null }[]> {
    const rows = this.log.db
      .query(
        `SELECT features.repo_id, features.base_branch, commits.value AS commit_sha, events.at, NULL AS pullRequestId
           FROM events JOIN features ON features.id = events.record_id
           JOIN json_each(json_array(json_extract(events.data, '$.base_commit'), json_extract(events.data, '$.base_merged_commit'))) commits
          WHERE events.record_kind = 'feature' AND commits.value IS NOT NULL
         UNION ALL
         SELECT repo_id, base_branch, merge_commit, coalesce(remote_merged_at, updated_at), id FROM pull_requests WHERE state = 'merged' AND merge_commit IS NOT NULL AND base_branch IS NOT NULL`,
      )
      .all() as { repo_id: string; base_branch: string; commit_sha: string; at: string; pullRequestId: string | null }[];
    const bases = new Map<string, { at: number; pullRequestId: string | null }[]>();
    for (const { repo_id, base_branch, commit_sha, at, pullRequestId } of rows) addTo(bases, keyOf(repo_id, `${base_branch} ${commit_sha}`), { at: Date.parse(at), pullRequestId });
    return bases;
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

// Feature branches: one topic's work, cut from the base branch, that its tasks fold into.
import type { Actor } from "./actor.ts";
import { type EntryDetail, type EventLog, actorOf } from "./event-log.ts";
import { linkedPullRequestUrl, recordOpenedPullRequest } from "./pull-requests.ts";
import { repoIdOfName, selectWithRepoName } from "./repos.ts";

export type NewFeature = {
  name: string;
  baseBranch: string;
  baseCommit: string;
  repo?: string | null;
  /** The code graph area it belongs to, by its name in the repo's graph; null or absent for none. */
  area?: string | null;
};
export type FeatureChanges = {
  state?: string;
  /** The pull request tmb opened for the feature branch: recorded as its `pull_requests` row (trustmybot/tmb#405); null records none. */
  prUrl?: string | null;
  /** The commit the pull request opened at, when known. */
  prHeadCommit?: string | null;
  /** On a fork, the head's repository as host/owner/name: origin's, recorded as the pull request's head_remote. */
  prHeadRepository?: string | null;
  abandonReason?: string | null;
  baseMergedCommit?: string | null;
  /** The base branch's commit a reopened feature branch starts its new round from. */
  baseCommit?: string;
  /** The area a reopen gives a branch that had none. */
  area?: string;
};
export type Feature = {
  id: string;
  name: string;
  baseBranch: string;
  baseCommit: string;
  state: string;
  /** The pull request the engine opened for it, read from its linked `pull_requests` row; null until then. */
  prUrl: string | null;
  /** The repo the feature branch was cut in, by its name in the workspace; null for the project folder itself. */
  repo: string | null;
  /** Why the feature branch was abandoned; null unless it is. */
  abandonReason: string | null;
  /** The base branch's commit last brought into the branch; null until one is. */
  baseMergedCommit: string | null;
  /** The code graph area it belongs to; null for one started before areas, or where the repo had none. */
  area: string | null;
  createdBy: Actor;
  createdAt: string;
  updatedAt: string;
};

type FeatureRow = {
  id: string;
  name: string;
  base_branch: string;
  base_commit: string;
  state: string;
  pr_url: string | null;
  repo?: string | null;
  abandon_reason?: string | null;
  base_merged_commit?: string | null;
  area?: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

function toFeature(row: FeatureRow): Feature {
  return {
    id: row.id,
    name: row.name,
    baseBranch: row.base_branch,
    baseCommit: row.base_commit,
    state: row.state,
    prUrl: row.pr_url,
    repo: row.repo ?? null,
    abandonReason: row.abandon_reason ?? null,
    baseMergedCommit: row.base_merged_commit ?? null,
    area: row.area ?? null,
    createdBy: actorOf(row.created_by),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const FEATURE_SELECT = selectWithRepoName("features", `${linkedPullRequestUrl("features")} AS pr_url`);

export class FeatureRepository {
  constructor(private readonly log: EventLog) {}

  createFeature(actor: Actor, feature: NewFeature): string {
    return this.log.transaction(() =>
      this.log.create(actor, "feature", {
        name: feature.name,
        base_branch: feature.baseBranch,
        base_commit: feature.baseCommit,
        repo_id: repoIdOfName(this.log, actor, feature.repo ?? null),
        ...(feature.area == null ? {} : { area: feature.area }),
      }),
    );
  }

  updateFeature(actor: Actor, id: string, changes: FeatureChanges, detail?: EntryDetail): void {
    // Only what changes: a key with no value would clear its column.
    const columns = {
      ...(changes.baseMergedCommit === undefined ? {} : { base_merged_commit: changes.baseMergedCommit }),
      ...(changes.baseCommit === undefined ? {} : { base_commit: changes.baseCommit }),
      ...(changes.state === undefined ? {} : { state: changes.state }),
      ...(changes.abandonReason === undefined ? {} : { abandon_reason: changes.abandonReason }),
      ...(changes.area === undefined ? {} : { area: changes.area }),
    };
    const prUrl = changes.prUrl ?? null;
    this.log.transaction(() => {
      if (Object.keys(columns).length > 0 || prUrl === null) this.log.update(actor, "feature", id, { ...detail, ...columns });
      if (prUrl === null) return;
      const row = this.log.db.query("SELECT repo_id FROM features WHERE id = ?").get(id) as { repo_id: string | null } | null;
      if (row === null) throw new Error(`no feature ${id}`);
      const repoId = row.repo_id ?? repoIdOfName(this.log, actor, null);
      recordOpenedPullRequest(this.log, actor, { featureId: id, repoId }, prUrl, changes.prHeadCommit ?? null, changes.prHeadRepository ?? null);
    });
  }

  getFeature(id: string): Feature | null {
    const row = this.log.db.query(`${FEATURE_SELECT} WHERE features.id = ?`).get(id) as FeatureRow | null;
    return row ? toFeature(row) : null;
  }

  findFeature(name: string): Feature | null {
    const row = this.log.db.query(`${FEATURE_SELECT} WHERE features.name = ?`).get(name) as FeatureRow | null;
    return row ? toFeature(row) : null;
  }

  /** Feature branches in one state, or in any state when none is given, oldest first. */
  listFeatures(state?: string): Feature[] {
    const rows = (
      state === undefined
        ? this.log.db.query(`${FEATURE_SELECT} ORDER BY features.id`).all()
        : this.log.db.query(`${FEATURE_SELECT} WHERE features.state = ? ORDER BY features.id`).all(state)
    ) as FeatureRow[];
    return rows.map(toFeature);
  }
}

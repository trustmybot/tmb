// Feature branches: one topic's work, cut from the base branch, that its tasks fold into.
import { newId } from "../platform/index.ts";
import type { Actor } from "./actor.ts";
import { type EntryDetail, type EventLog, actorOf } from "./event-log.ts";
import { linkedPullRequestUrl, recordOpenedPullRequest } from "./pull-requests.ts";
import { repoIdOfName, selectWithRepoName } from "./repos.ts";
import type { ReviewStrategy } from "./values.ts";

/** A panel review of a feature branch: one reviewer from each host judges the same commit and answers the others, and the planner rules. */
export type Panel = {
  /** The tip it judges; the panel holds at this commit only. */
  commit: string;
  /** The ids of the hosts whose reviewers report, in order. */
  hosts: string[];
  /** The Human's yes, as the planner words it. */
  approval: string;
  at: string;
  /** The commit of the base branch it is judged against, wherever the base goes meanwhile; absent on one recorded before tmb kept it. */
  base?: string;
};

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
  /** The address of the feature branch's pull request: recorded as its `pull_requests` row (trustmybot/tmb#405); null records none. */
  prUrl?: string | null;
  /** The commit the pull request opened at, when known. */
  prHeadCommit?: string | null;
  /** On a fork, the repository its branch is in, origin, as host/owner/name: the pull request's head_remote. */
  prHeadRemote?: string | null;
  abandonReason?: string | null;
  baseMergedCommit?: string | null;
  /** The base branch's commit a reopened feature branch starts its new round from. */
  baseCommit?: string;
  /** The area a reopen gives a branch that had none. */
  area?: string;
  /** The panel review opened at the branch's tip; null records none. */
  panel?: Panel | null;
  /** The ordinary review the planner opens on it, in place of the one before. */
  openedReview?: ReviewStrategy;
};
export type Feature = {
  id: string;
  name: string;
  baseBranch: string;
  baseCommit: string;
  state: string;
  /** The feature branch's pull request, read from its linked `pull_requests` row; null until then. */
  prUrl: string | null;
  /** The repo the feature branch was cut in, by its name in the workspace; null for the project folder itself. */
  repo: string | null;
  /** Why the feature branch was abandoned; null unless it is. */
  abandonReason: string | null;
  /** The base branch's commit last brought into the branch; null until one is. */
  baseMergedCommit: string | null;
  /** The code graph area it belongs to; null for one started before areas, or where the repo had none. */
  area: string | null;
  /** The last panel review opened on it, whatever commit it is at: `panelAt` says whether it holds at one. */
  panel: Panel | null;
  /** The ordinary review the planner last asked to open on it, at whatever tip; null before the first. */
  openedReview: ReviewStrategy | null;
  createdBy: Actor;
  createdAt: string;
  updatedAt: string;
};

/** What one run of a review's suite is: the strategy that adds the suite, and the commit it runs at, the branch's tip or the base it is compared with. */
export type NewSuiteRun = { strategy: string; commit: string; at: "tip" | "base" };
/** A recorded run of a review's suite. `endedAt` is null while it runs, or when its process died; `problem` says why it gave no report that counts, null when it gave one. */
export type RecordedSuiteRun = NewSuiteRun & { id: string; startedAt: string; endedAt: string | null; problem: string | null };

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
  panel?: string | null;
  opened_review?: string | null;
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
    panel: row.panel == null ? null : (JSON.parse(row.panel) as Panel),
    openedReview: (row.opened_review ?? null) as ReviewStrategy | null,
    createdBy: actorOf(row.created_by),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** The feature branch's panel when it judges the commit `tip`; null when it has none, or one at another commit. */
export function panelAt(feature: Feature, tip: string): Panel | null {
  return feature.panel?.commit === tip ? feature.panel : null;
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
      ...(changes.panel === undefined ? {} : { panel: changes.panel }),
      ...(changes.openedReview === undefined ? {} : { opened_review: changes.openedReview }),
    };
    const prUrl = changes.prUrl ?? null;
    this.log.transaction(() => {
      if (Object.keys(columns).length > 0 || prUrl === null) this.log.update(actor, "feature", id, { ...detail, ...columns });
      if (prUrl === null) return;
      const row = this.log.db.query("SELECT repo_id FROM features WHERE id = ?").get(id) as { repo_id: string | null } | null;
      if (row === null) throw new Error(`no feature ${id}`);
      const repoId = row.repo_id ?? repoIdOfName(this.log, actor, null);
      recordOpenedPullRequest(this.log, actor, { featureId: id, repoId }, prUrl, changes.prHeadCommit ?? null, changes.prHeadRemote ?? null);
    });
  }

  /** Records that a run of a review's suite began, before it does any work; returns the run's id, which its end names. */
  startSuiteRun(actor: Actor, featureId: string, run: NewSuiteRun): string {
    const id = newId();
    this.log.update(actor, "feature", featureId, { suite_run: { id, ...run } });
    return id;
  }

  /** Records that the run `id` ended: with a report, or with the `problem` that kept it from giving one that counts. */
  endSuiteRun(actor: Actor, featureId: string, id: string, problem: string | null): void {
    this.log.update(actor, "feature", featureId, { suite_run: { id, problem } });
  }

  /** The recorded runs of a branch's review suites, oldest start first, read from its events. */
  listSuiteRuns(featureId: string): RecordedSuiteRun[] {
    const runs = new Map<string, RecordedSuiteRun>();
    for (const { data, at } of this.log.history(featureId)) {
      const event = data.suite_run as ({ id: string } & (NewSuiteRun | { problem: string | null })) | undefined;
      if (event === undefined) continue;
      if ("strategy" in event) runs.set(event.id, { ...event, startedAt: at, endedAt: null, problem: null });
      else Object.assign(runs.get(event.id) ?? {}, { endedAt: at, problem: event.problem });
    }
    return [...runs.values()];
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

// A repo's releases and tags on the remote: one row per release, and one per tag no release is made for, written by the
// syncer and never removed; and the trace from a merged pull request to the first of them that holds its merge commit.
import type { Actor } from "./actor.ts";
import type { EventLog } from "./event-log.ts";
import { flagOf, type Given, given } from "./remote-fields.ts";

/** One release, as the remote gives it. */
export type RemoteRelease = {
  /** The remote's own id for it. */
  remoteId: string;
  tagName: string;
  name: string | null;
  /** The branch, or the commit, its tag is made from when the tag does not exist yet. */
  targetBranch: string | null;
  draft: boolean;
  prerelease: boolean;
  createdAt: string | null;
  /** When it was published; null for a draft. */
  publishedAt: string | null;
  url: string | null;
  /** The remote account that made it. */
  author: string | null;
  remoteUpdatedAt: string | null;
};

/** One tag and the commit it is on. */
export type RemoteTag = { name: string; commit: string };

/** What one read gave of a list; `whole` when it read the list from its start to its end, so what it lacks is gone. */
type ListRead<T> = { items: readonly T[]; whole: boolean };
/** One read of a repo's releases and tags; null for a list not read, as when the remote said it had not changed. */
export type ReleaseLists = { releases: ListRead<RemoteRelease> | null; tags: ListRead<RemoteTag> | null };

/** The release or the tag that first holds a pull request's merge commit; a field a plain tag lacks is left out. */
export type FirstRelease = { tag: string; commit: string } & Given<{ name: string | null; publishedAt: string | null; prerelease: boolean | null; url: string | null }>;

type ReleaseRow = Record<string, string | number | null> & { id: string; tag_name: string; commit_sha: string | null };

/** Rows that hold their tag: still on the remote, and no draft, whose tag may not exist yet. */
const HOLDS_TAG = "releases.remote_gone_at IS NULL AND releases.draft IS NOT 1";
/** The first published first; tags with no release last, in the order the record first held them. */
const FIRST_PUBLISHED = "releases.published_at IS NULL, releases.published_at, releases.id";

export class ReleaseRepository {
  constructor(private readonly log: EventLog) {}

  /**
   * Keeps what one read gave of a repo's releases and tags: a new one is a row, a release's made as `authored`
   * says for its author, and a held one takes only what changed, by one event of `actor`. A release published for
   * a tag held with none takes that tag's row. Returns how many rows it made and how many it changed.
   */
  recordLists(actor: Actor, place: { repoId: string; remoteId: string }, { releases, tags }: ReleaseLists, authored: (author: string | null) => Actor): { created: number; updated: number } {
    return this.log.transaction(() => {
      const count = { created: 0, updated: 0 };
      const change = (row: ReleaseRow, next: Record<string, string | number | null>): void => {
        const changed = Object.fromEntries(Object.entries(next).filter(([column, value]) => row[column] !== value));
        if (Object.keys(changed).length === 0) return;
        this.log.update(actor, "release", row.id, changed);
        count.updated += 1;
      };
      const create = (by: Actor, data: Record<string, unknown>): void => {
        this.log.create(by, "release", { repo_id: place.repoId, remote: place.remoteId, ...data });
        count.created += 1;
      };
      const live = (where: string, ...values: string[]): ReleaseRow[] =>
        this.log.db.query(`SELECT * FROM releases WHERE remote = ? AND remote_gone_at IS NULL AND ${where} ORDER BY id`).all(place.remoteId, ...values) as ReleaseRow[];
      const gone = { remote_gone_at: this.log.now() };

      // The remote lists the newest first, so both go in from the end, the oldest first.
      const commits = new Map(tags?.items.map((tag) => [tag.name, tag.commit]));
      for (const release of releases?.items.toReversed() ?? []) {
        const held = this.log.db.query("SELECT * FROM releases WHERE remote_id = ? ORDER BY id LIMIT 1").get(release.remoteId) as ReleaseRow | null;
        const tagRow = release.draft ? undefined : live("tag_name = ? AND remote_id IS NULL", release.tagName)[0];
        const known = tagRow?.commit_sha ?? (held?.tag_name === release.tagName ? held.commit_sha : null);
        const next = {
          remote: place.remoteId,
          remote_id: release.remoteId,
          tag_name: release.tagName,
          name: release.name,
          commit_sha: release.draft ? null : (commits.get(release.tagName) ?? known),
          target_branch: release.targetBranch,
          draft: Number(release.draft),
          prerelease: Number(release.prerelease),
          remote_created_at: release.createdAt,
          published_at: release.publishedAt,
          url: release.url,
          remote_author: release.author,
          remote_updated_at: release.remoteUpdatedAt,
          remote_gone_at: null,
        };
        const row = held ?? tagRow;
        if (row === undefined) create(authored(release.author), next);
        else change(row, next);
        if (held !== null && tagRow !== undefined) change(tagRow, gone);
      }
      if (releases?.whole) {
        const listed = new Set(releases.items.map((release) => release.remoteId));
        for (const row of live("remote_id IS NOT NULL")) if (!listed.has(String(row.remote_id))) change(row, gone);
      }

      for (const tag of tags?.items.toReversed() ?? []) {
        const holders = live("draft IS NOT 1 AND tag_name = ?", tag.name);
        if (holders.length === 0) create(actor, { tag_name: tag.name, commit_sha: tag.commit });
        for (const row of holders) change(row, { commit_sha: tag.commit });
      }
      if (tags?.whole) for (const row of live("remote_id IS NULL")) if (!commits.has(row.tag_name)) change(row, gone);
      return count;
    });
  }

  /**
   * The first release or tag that holds a merged pull request: the first published on its merge commit, else the one on
   * the earliest later merge into the same base, by the merge times the remote gave. Two merges of one second have no
   * known order, so neither stands for the other. Null when the record cannot tell; no git is run.
   */
  firstOf(pullRequestId: string): FirstRelease | null {
    const pullRequest = this.log.db.query("SELECT remote, base_branch, merge_commit, remote_merged_at FROM pull_requests WHERE id = ? AND state = 'merged' AND remote IS NOT NULL AND merge_commit IS NOT NULL").get(pullRequestId) as
      | { remote: string; base_branch: string | null; merge_commit: string; remote_merged_at: string | null }
      | null;
    if (pullRequest === null) return null;
    const { remote, base_branch, merge_commit, remote_merged_at } = pullRequest;
    const row = (this.log.db.query(`SELECT * FROM releases WHERE remote = ? AND commit_sha = ? AND ${HOLDS_TAG} ORDER BY ${FIRST_PUBLISHED} LIMIT 1`).get(remote, merge_commit) ??
      this.log.db
        .query(
          `SELECT releases.* FROM pull_requests later JOIN releases ON releases.remote = later.remote AND releases.commit_sha = later.merge_commit
           WHERE later.remote = ? AND later.base_branch = ? AND later.state = 'merged' AND later.remote_merged_at > ? AND ${HOLDS_TAG}
           ORDER BY later.remote_merged_at, ${FIRST_PUBLISHED} LIMIT 1`,
        )
        .get(remote, base_branch, remote_merged_at)) as (Record<"name" | "published_at" | "url", string | null> & { tag_name: string; commit_sha: string; prerelease: number | null }) | null;
    if (row === null) return null;
    return { tag: row.tag_name, commit: row.commit_sha, ...given({ name: row.name, publishedAt: row.published_at, prerelease: flagOf(row.prerelease), url: row.url }) };
  }
}

// The record's releases and tags: each follows the remote through events, and a merged pull request is traced to
// the first of them that holds its merge commit, or to none when the record cannot tell.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Actor, ReleaseLists, RemoteRelease, RemoteTag, Store } from "../../../../src/engine/record/index.ts";
import { eventCount, expectRebuildEqual, openTestStore, peek, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/o/r";

const release = (tagName: string, given: Partial<RemoteRelease> = {}): RemoteRelease => ({
  remoteId: `R_${tagName}`, tagName, name: `Release ${tagName}`, targetBranch: "main", draft: false, prerelease: false,
  createdAt: "2026-12-01T00:00:00Z", publishedAt: "2026-12-01T00:00:00Z", url: `https://${REMOTE}/releases/tag/${tagName}`, author: "ann", remoteUpdatedAt: "2026-12-01T00:00:00Z", ...given,
});
const tag = (name: string, commit: string): RemoteTag => ({ name, commit });
const whole = <T>(items: T[]) => ({ items, whole: true });

/** Records what one read of the lists gave; a list left out was not read. */
function record(lists: Partial<ReleaseLists>): { created: number; updated: number } {
  store ??= openTestStore();
  const place = { repoId: store.mirror.repoId(SYNCER, "."), remoteId: store.mirror.remoteOf(SYNCER, REMOTE, ".") };
  return store.releases.recordLists(SYNCER, place, { releases: null, tags: null, ...lists }, (author) => (author === null ? SYNCER : { kind: "tmb", source: "syncer", remote: author }));
}
const rows = () => peek((db) => db.query("SELECT tag_name, name, commit_sha, draft, prerelease, published_at, remote_id, remote_gone_at IS NOT NULL AS gone FROM releases ORDER BY tag_name, id").all() as Record<string, unknown>[]);

describe("what a read of the lists writes", () => {
  test("a release is a row with its tag's commit, a tag with no release one with only name and commit, and a rebuild gives the same rows", () => {
    expect(record({ releases: whole([release("v2", { prerelease: true }), release("v1")]), tags: whole([tag("v2", "c2"), tag("v1", "c1"), tag("v0", "c0")]) })).toEqual({ created: 3, updated: 0 });
    expect(rows()).toEqual([
      { tag_name: "v0", name: null, commit_sha: "c0", draft: null, prerelease: null, published_at: null, remote_id: null, gone: 0 },
      { tag_name: "v1", name: "Release v1", commit_sha: "c1", draft: 0, prerelease: 0, published_at: "2026-12-01T00:00:00Z", remote_id: "R_v1", gone: 0 },
      { tag_name: "v2", name: "Release v2", commit_sha: "c2", draft: 0, prerelease: 1, published_at: "2026-12-01T00:00:00Z", remote_id: "R_v2", gone: 0 },
    ]);
    expectRebuildEqual(store!);
  });

  test("the same lists again write no event, and an edit writes only what changed", () => {
    const lists = { releases: whole([release("v1")]), tags: whole([tag("v1", "c1")]) };
    record(lists);
    const before = eventCount();
    expect(record(lists)).toEqual({ created: 0, updated: 0 });
    expect(eventCount()).toBe(before);
    expect(record({ releases: whole([release("v1", { name: "One" })]) })).toEqual({ created: 0, updated: 1 });
    expect(rows()).toMatchObject([{ name: "One", commit_sha: "c1" }]);
    const id = peek((db) => (db.query("SELECT id FROM releases").get() as { id: string }).id);
    expect(store!.history(id).at(-1)!.data).toEqual({ name: "One" });
    expectRebuildEqual(store!);
  });

  test("a release made for a tag already held takes that tag's row and its commit", () => {
    record({ releases: whole([]), tags: whole([tag("v1", "c1")]) });
    expect(record({ releases: whole([release("v1")]) })).toEqual({ created: 0, updated: 1 });
    expect(rows()).toMatchObject([{ tag_name: "v1", remote_id: "R_v1", commit_sha: "c1" }]);
  });

  test("a draft holds no commit; published for a tag held apart, it takes the commit and the tag's row goes", () => {
    record({ releases: whole([release("v1", { draft: true, publishedAt: null })]), tags: whole([tag("v1", "c1")]) });
    expect(rows()).toMatchObject([{ remote_id: "R_v1", draft: 1, commit_sha: null }, { remote_id: null, commit_sha: "c1", gone: 0 }]);
    record({ releases: whole([release("v1")]) });
    expect(rows()).toMatchObject([{ remote_id: "R_v1", draft: 0, commit_sha: "c1", gone: 0 }, { remote_id: null, gone: 1 }]);
  });

  test("a deleted release is marked gone and its tag, still there, is a row of its own; one that comes back is live again", () => {
    const tags = whole([tag("v1", "c1")]);
    record({ releases: whole([release("v1")]), tags });
    record({ releases: whole([]), tags });
    expect(rows()).toMatchObject([{ remote_id: "R_v1", gone: 1 }, { remote_id: null, commit_sha: "c1", gone: 0 }]);
    record({ releases: whole([release("v1")]), tags });
    expect(rows()).toMatchObject([{ remote_id: "R_v1", gone: 0 }, { remote_id: null, gone: 1 }]);
    expectRebuildEqual(store!);
  });

  test("a list read in part marks nothing gone; a tag deleted or moved follows", () => {
    record({ releases: whole([release("v1")]), tags: whole([tag("v1", "c1"), tag("v0", "c0")]) });
    expect(record({ releases: { items: [], whole: false }, tags: { items: [], whole: false } })).toEqual({ created: 0, updated: 0 });
    record({ tags: whole([tag("v1", "c9")]) });
    expect(rows()).toMatchObject([{ tag_name: "v0", gone: 1 }, { tag_name: "v1", commit_sha: "c9", gone: 0 }]);
  });
});

describe("the first release that holds a merged pull request", () => {
  /** A pull request merged into `base` on this day of December, whose merge made the commit `m<number>`. */
  function merged(number: number, day: number | null, given: Record<string, unknown> = {}): string {
    store ??= openTestStore();
    const at = day === null ? null : `2026-12-${String(day).padStart(2, "0")}T00:00:00Z`;
    return store.mirror.createMirrored(SYNCER, "pull_request", {
      url: `https://${REMOTE}/pull/${number}`, repo_id: store.mirror.repoId(SYNCER, "."), state: "merged", base_branch: "main", merge_commit: `m${number}`, remote_merged_at: at, remote: REMOTE, remote_id: `P${number}`, ...given,
    });
  }
  const first = (id: string) => store!.releases.firstOf(id)?.tag ?? null;

  test("is the one on its merge commit, the first published of several", () => {
    const id = merged(1, 2);
    record({
      releases: whole([release("late", { publishedAt: "2026-12-09T00:00:00Z" }), release("early", { publishedAt: "2026-12-03T00:00:00Z", prerelease: true })]),
      tags: whole([tag("plain", "m1"), tag("late", "m1"), tag("early", "m1")]),
    });
    expect(store!.releases.firstOf(id)).toEqual({ tag: "early", name: "Release early", commit: "m1", publishedAt: "2026-12-03T00:00:00Z", prerelease: true, url: `https://${REMOTE}/releases/tag/early` });
  });

  test("is a tag with no release when only that is on it", () => {
    const id = merged(1, 2);
    record({ tags: whole([tag("v1", "m1")]) });
    expect(store!.releases.firstOf(id)).toEqual({ tag: "v1", commit: "m1" });
  });

  test("is else the earliest on a later merge into the same base, and never one on an earlier merge", () => {
    const [one, two, three, four] = [merged(1, 1), merged(2, 2), merged(3, 3), merged(4, 4)] as const;
    record({ tags: whole([tag("v0", "m1"), tag("v2", "m4"), tag("v1", "m3")]) });
    expect([one, two, three, four].map(first)).toEqual(["v0", "v1", "v1", "v2"]);
  });

  test("is none when the record cannot tell", () => {
    const last = merged(1, 9);
    const otherBase = merged(2, 1, { base_branch: "next" });
    const open = merged(3, null, { state: "open", merge_commit: null });
    const noTime = merged(4, null);
    const sameSecond = merged(6, 5);
    merged(5, 5);
    // One on a commit no merge made, a draft, and one gone say nothing.
    record({ releases: whole([release("draft", { draft: true }), release("gone")]), tags: whole([tag("gone", "m1"), tag("v1", "m5"), tag("stray", "zz")]) });
    record({ releases: whole([release("draft", { draft: true })]), tags: whole([tag("v1", "m5"), tag("stray", "zz")]) });
    expect([last, otherBase, open, noTime, sameSecond].map(first)).toEqual([null, null, null, null, null]);
  });

  test("is none for a release of another remote", () => {
    const id = merged(1, 1, { remote: "github.com/o/other" });
    record({ tags: whole([tag("v1", "m1")]) });
    expect(first(id)).toBeNull();
  });
});

// Schema version 60: the word search finds a pull request review by its body, on a fresh record, after the upgrade
// and after a rebuild from the events. A version-59 record opens upgraded equal to a fresh one.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { dbPath, downgradeReviewSearchToV59, expectRebuildEqual, HUMAN, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER = { kind: "tmb", source: "syncer" } as const;
const REMOTE = { remote: "github.com/o/r", remote_updated_at: "2026-12-21T10:00:00Z", remote_gone_at: null };
const review = (remoteId: string, body: string, author: string | null = "ann", authorAssociation: string | null = "MEMBER") => ({ remoteId, state: "commented", body, author, authorAssociation, commit: null, submittedAt: "2026-12-21T11:00:00Z", url: null });

/** A mirrored issue that pull request 2 closes, pull request 3 tied to no issue, and a review on each. */
function seed(current: Store): { issue: string; closing: string; alone: string } {
  const repoId = current.mirror.repoId(SYNCER, ".");
  const issue = current.mirror.createMirrored(SYNCER, "issue", { title: "Remote", body: "", state: "open", repo_id: repoId, remote_url: "https://github.com/o/r/issues/1", remote_id: "I1", ...REMOTE });
  const closing = current.mirror.createMirrored(SYNCER, "pull_request", { url: "https://github.com/o/r/pull/2", repo_id: repoId, state: "open", closes: [1], remote_id: "P2", ...REMOTE });
  const alone = current.mirror.createMirrored(SYNCER, "pull_request", { url: "https://github.com/o/r/pull/3", repo_id: repoId, state: "merged", remote_id: "P3", ...REMOTE });
  current.pullRequestReviews.recordReviews(SYNCER, closing, [review("R1", "the zeppelin case is not handled")], false, () => SYNCER);
  current.pullRequestReviews.recordReviews(SYNCER, alone, [review("R2", "a quokka of a change"), review("R3", "")], false, () => SYNCER);
  return { issue, closing, alone };
}

/** What a search for one word answers, without its snippet. */
const found = (current: Store, word: string) => current.search(word).map(({ snippet: _snippet, ...hit }) => hit);

function expectFound(current: Store, { issue, closing, alone }: ReturnType<typeof seed>): void {
  const [onIssue] = current.search("zeppelin");
  expect(onIssue).toMatchObject({ kind: "pull_request_review", issueId: issue, ref: "o/r#1", title: "Remote", state: "open", pullRequestId: closing, remoteAuthor: "ann", authorAssociation: "MEMBER", more: 0 });
  expect(onIssue!.snippet).toContain("zeppelin");
  expect(found(current, "quokka")).toEqual([{ kind: "pull_request_review", id: expect.any(String), issueId: null, pullRequestId: alone, title: "https://github.com/o/r/pull/3", state: "merged", remoteAuthor: "ann", authorAssociation: "MEMBER", more: 0 }]);
}

test("a word only in a review's body is found on a fresh record and after a rebuild: with the issue its pull request is on, else with its pull request", () => {
  store = openTestStore();
  const ids = seed(store);
  expectFound(store, ids);
  expectRebuildEqual(store);
  expectFound(store, ids);
});

test("a v59 record upgraded equals a fresh one, in its rows, its search index and its events, and finds the reviews it held", () => {
  const current = openTestStore();
  const ids = seed(current);
  current.close();
  const read = (db: Database) => ({ rows: snapshot(db), events: db.query("SELECT * FROM events ORDER BY id").all() });
  const fresh = peek(read);
  expect((fresh.rows.search as { record_kind: string }[]).filter((row) => row.record_kind === "pull_request_review")).toHaveLength(3);
  const db = new Database(dbPath);
  try {
    downgradeReviewSearchToV59(db);
    expect(snapshot(db).search).not.toEqual(fresh.rows.search);
    db.run(`PRAGMA user_version = ${SCHEMA_VERSION - 1}`);
  } finally {
    db.close();
  }
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  expect(peek(read)).toEqual(fresh);
  expect(peek((now) => now.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  expectFound(store, ids);
  expectRebuildEqual(store);
  expectFound(store, ids);
});

test("an edited review is found by its new words only, and one marked gone or re-read unchanged keeps its entry", () => {
  store = openTestStore();
  const { alone } = seed(store);
  store.pullRequestReviews.recordReviews(SYNCER, alone, [review("R2", "an axolotl of a change")], true, () => SYNCER);
  expect(store.search("quokka")).toEqual([]);
  expect(store.search("axolotl")).toHaveLength(1);
  expectRebuildEqual(store);
});

test("a review on a pull request linked to its issue after the review was written leads to that issue", () => {
  store = openTestStore();
  const { alone } = seed(store);
  const issue = store.createIssue(HUMAN, { title: "Local work" });
  const task = store.appendTask(HUMAN, { issueId: issue, title: "t", state: "in_progress", featureId: null });
  store.mirror.updateMirrored(SYNCER, "pull_request", alone, { task_id: task, link_source: "commit" });
  expect(found(store, "quokka")).toMatchObject([{ kind: "pull_request_review", issueId: issue, ref: null, title: "Local work", state: "open", pullRequestId: alone }]);
});

test("an issue answers one hit for its own text and its pull request's review, counting the other", () => {
  store = openTestStore();
  const { issue, closing } = seed(store);
  store.pullRequestReviews.recordReviews(SYNCER, closing, [review("R9", "remote zeppelin")], false, () => SYNCER);
  const hits = store.search("zeppelin");
  expect(hits).toHaveLength(1);
  expect(hits[0]).toMatchObject({ issueId: issue, more: 1 });
});

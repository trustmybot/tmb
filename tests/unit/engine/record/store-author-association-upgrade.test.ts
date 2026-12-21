// Schema version 42: a mirrored comment keeps its author's role on the remote in the nullable
// `comments.author_association`. A version-41 record opens upgraded with every row kept and each older
// comment's role NULL (unknown), keeps its events as written, and a rebuild from them gives the same rows.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { HUMAN, dbPath, downgradeAuthorAssociationToV41, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER = { kind: "tmb", source: "syncer" } as const;
const REMOTE = "github.com/o/r";

describe("an upgrade from v41 to comments.author_association", () => {
  test("a v41 record opens at v42 with every row kept and each comment's role NULL; its events stay as written and a rebuild gives the same rows", () => {
    expect(SCHEMA_VERSION).toBe(42);
    const current = openTestStore();
    const issueId = current.createIssue(HUMAN, { title: "t" });
    current.appendComment(HUMAN, { issueId, kind: "note", body: "a note" });
    current.mirror.createMirrored(SYNCER, "comment", { issue_id: issueId, kind: "comment", body: "from the remote", remote_author: "octocat", remote: REMOTE, remote_id: "C1" });
    current.close();

    const db = new Database(dbPath);
    try {
      downgradeAuthorAssociationToV41(db);
      db.run("PRAGMA user_version = 41");
    } finally {
      db.close();
    }
    const v41 = peek((old) => ({
      columns: (old.query("PRAGMA table_info(comments)").all() as { name: string }[]).map((column) => column.name),
      events: old.query("SELECT * FROM events ORDER BY id").all(),
    }));
    expect(v41.columns).not.toContain("author_association");

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    peek((upgraded) => {
      expect(upgraded.query("PRAGMA user_version").get()).toEqual({ user_version: 42 });
      expect(upgraded.query("SELECT body, remote_author, author_association FROM comments ORDER BY id").all()).toEqual([
        { body: "a note", remote_author: null, author_association: null },
        { body: "from the remote", remote_author: "octocat", author_association: null },
      ]);
      expect(upgraded.query("SELECT * FROM events ORDER BY id").all()).toEqual(v41.events);
    });
    expect(s.listComments(s.listIssues()[0]!.id).map((comment) => comment.authorAssociation)).toEqual([null, null]);

    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("a comment mirrored now keeps its role, and a rebuild from events gives the same row", () => {
    const s = (store = openTestStore());
    const issueId = s.createIssue(HUMAN, { title: "t" });
    s.mirror.createMirrored(SYNCER, "comment", { issue_id: issueId, kind: "comment", body: "hi", remote_author: "octocat", author_association: "MEMBER", remote: REMOTE, remote_id: "C1" });
    expect(s.listComments(issueId).map((comment) => comment.authorAssociation)).toEqual(["MEMBER"]);
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
    expect(s.listComments(issueId).map((comment) => comment.authorAssociation)).toEqual(["MEMBER"]);
  });
});

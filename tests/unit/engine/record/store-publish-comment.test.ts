// A note or a decision the Human publishes as a comment on its published issue (trustmybot/tmb#409):
// the record fills its remote and remote id once, keeps the comment's address in that event, and
// keeps the comment's kind and text.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Store, ValueError } from "../../../../src/engine/record/index.ts";
import { HUMAN, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const REMOTE = "github.com/acme/web";
const ISSUE_URL = "https://github.com/acme/web/issues/3";
const COMMENT_URL = `${ISSUE_URL}#issuecomment-11`;
const published = { remote: REMOTE, remoteId: "IC_11", remoteUrl: COMMENT_URL };

/** A note on a published issue, with the store open. */
function noteOnPublishedIssue(kind: "note" | "decision" = "note"): { store: Store; noteId: string; issueId: string } {
  store = openTestStore();
  const issueId = store.createIssue(HUMAN, { title: "Published" });
  store.publishIssue(HUMAN, issueId, { remote: REMOTE, remoteId: "I_3", remoteUrl: ISSUE_URL });
  const noteId = store.appendComment(HUMAN, { issueId, kind, body: "the record's words" });
  return { store, noteId, issueId };
}

const eventCount = (): number => peek((db) => (db.query("SELECT count(*) AS n FROM events").get() as { n: number }).n);

describe("publishComment", () => {
  test.each(["note", "decision"] as const)("a %s: fills the remote and remote id once, with one updated event that keeps the address, and keeps the kind and text", (kind) => {
    const { store, noteId } = noteOnPublishedIssue(kind);
    const before = eventCount();
    store.publishComment(HUMAN, noteId, published);
    expect(eventCount()).toBe(before + 1);
    const last = store.history(noteId).at(-1)!;
    expect(last).toMatchObject({ type: "updated", actor: HUMAN, data: { remote_id: "IC_11", remote_url: COMMENT_URL } });
    expect(store.mirror.rowOf("comment", noteId)).toMatchObject({ kind, body: "the record's words", remote: REMOTE, remote_id: "IC_11" });
    expect(store.mirror.commentUrl(noteId)).toBe(COMMENT_URL);
    expect(store.mirror.findMirrored("comment", "IC_11")?.id).toBe(noteId);
  });

  test("a rebuild from the events gives the same tables", () => {
    const { store, noteId } = noteOnPublishedIssue();
    store.publishComment(HUMAN, noteId, published);
    const before = peek(snapshot);
    store.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
    expect(store.mirror.commentUrl(noteId)).toBe(COMMENT_URL);
  });

  test("an unpublished comment has no address", () => {
    const { store, noteId } = noteOnPublishedIssue();
    expect(store.mirror.commentUrl(noteId)).toBeNull();
  });

  test("refuses a comment already published, naming its address, and writes nothing", () => {
    const { store, noteId } = noteOnPublishedIssue();
    store.publishComment(HUMAN, noteId, published);
    const before = eventCount();
    expect(() => store.publishComment(HUMAN, noteId, { ...published, remoteId: "IC_12", remoteUrl: `${ISSUE_URL}#issuecomment-12` })).toThrow(
      new ValueError(`the note ${noteId} is published already, as ${COMMENT_URL}: it is published once`),
    );
    expect(eventCount()).toBe(before);
  });

  test("refuses a remote id or an address another comment holds", () => {
    const { store, noteId, issueId } = noteOnPublishedIssue();
    store.publishComment(HUMAN, noteId, published);
    const other = store.appendComment(HUMAN, { issueId, kind: "decision", body: "another" });
    const before = eventCount();
    expect(() => store.publishComment(HUMAN, other, { ...published, remoteUrl: `${ISSUE_URL}#issuecomment-99` })).toThrow(`comment ${noteId} holds`);
    expect(() => store.publishComment(HUMAN, other, { ...published, remoteId: "IC_99" })).toThrow(`comment ${noteId} holds ${COMMENT_URL} already`);
    expect(eventCount()).toBe(before);
    expect(store.mirror.rowOf("comment", other)?.remote_id).toBeNull();
  });

  test("refuses an id not in the record and a blank value", () => {
    const { store, noteId } = noteOnPublishedIssue();
    expect(() => store.publishComment(HUMAN, "01KA0000000000000000000000", published)).toThrow("no comment 01KA0000000000000000000000 in the record");
    expect(() => store.publishComment(HUMAN, noteId, { ...published, remoteUrl: " " })).toThrow("a published comment's remoteUrl must be a non-blank text");
  });
});

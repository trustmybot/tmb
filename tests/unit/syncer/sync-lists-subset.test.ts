// A poll of some lists only, as the listener's tick reads the comments (trustmybot/tmb#70): the
// other lists are neither asked, claimed nor kept. Recorded answers, no network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { emptySyncRow } from "../../../src/engine/index.ts";
import { type Answer, Folder, syncProject } from "../../../src/syncer/index.ts";
import { DETAILS_ROW } from "../../../src/syncer/sync.ts";
import { changes, dir, recordedAsk, REMOTE, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const COMMENT_LISTS = ["comments", "review_comments"] as const;
const NOW = () => new Date("2026-12-06T10:00:00.000Z");

const list = (raws: unknown[]): Answer => ({ sent: true, status: 200, headers: { etag: `"${raws.length}"` }, body: JSON.stringify(raws) });
const rawComment = (id: number, on: string, body: string, updatedAt = "2026-12-06T09:00:00Z") => ({
  html_url: `https://github.com/trustmybot/tmb/${on}#issuecomment-${id}`,
  node_id: `IC${id}`,
  id,
  user: { login: "reviewer" },
  body,
  created_at: updatedAt,
  updated_at: updatedAt,
});
const rows = () => withStore((store) => store.mirror.syncRows(REMOTE));
const rowOf = (name: string) => rows().find((row) => row.list === name);

describe("syncProject with lists", () => {
  test("reads, claims and keeps only the named lists, and folds a new comment on a held issue", async () => {
    withStore((store) => new Folder(store, ".").fold(changes()));
    const asked = recordedAsk([
      ["/issues/comments", list([rawComment(11, "issues/1", "a reply in the issue")])],
      ["/pulls/comments", list([])],
    ]);
    const [outcome] = await syncProject(dir, { askFor: () => asked.ask, lists: COMMENT_LISTS, now: NOW });
    expect(outcome).toMatchObject({ ok: true, fullPass: false, count: { created: 1 } });
    expect(asked.asked.map((request) => request.path.split("?")[0]!.split("/").slice(3).join("/"))).toEqual(["issues/comments", "pulls/comments"]);
    withStore((store) => expect(store.mirror.findMirrored("comment", "IC11")).toMatchObject({ body: "a reply in the issue" }));
    expect(rows().map((row) => row.list).sort()).toEqual(["comments", "review_comments"]);
    expect(rowOf("comments")).toMatchObject({ since: "2026-12-06T09:00:00Z", claimedBy: null, lastError: null });
    expect(rowOf("issues")).toBeUndefined();
  });

  test("a recent read's floor holds a second one back, and a live claim on a comment list holds it too, without asking", async () => {
    const first = recordedAsk([["/issues/comments", list([])], ["/pulls/comments", list([])]]);
    await syncProject(dir, { askFor: () => first.ask, lists: COMMENT_LISTS, now: NOW });
    const second = recordedAsk([]);
    const [floor] = await syncProject(dir, { askFor: () => second.ask, lists: COMMENT_LISTS, now: NOW });
    expect(floor).toMatchObject({ ok: false, cannot: "held" });
    withStore((store) => store.mirror.claim(REMOTE, ["comments"], "other@host", new Date(Date.now() + 60_000).toISOString(), new Date().toISOString(), false));
    const [claimed] = await syncProject(dir, { askFor: () => second.ask, lists: COMMENT_LISTS, force: true });
    expect(claimed).toMatchObject({ ok: false, cannot: "held", why: expect.stringContaining("claimed") });
    expect(second.asked).toEqual([]);
  });

  test("a comment whose issue is not held is skipped and the lists keep their old place, so a whole read finds it", async () => {
    const asked = recordedAsk([["/issues/comments", list([rawComment(12, "issues/77", "a reply to an unknown issue")])], ["/pulls/comments", list([])]]);
    const [outcome] = await syncProject(dir, { askFor: () => asked.ask, lists: COMMENT_LISTS, now: NOW });
    expect(outcome).toMatchObject({ ok: true, count: { created: 0, skipped: 1 } });
    withStore((store) => expect(store.mirror.findMirrored("comment", "IC12")).toBeNull());
    expect(rowOf("comments")).toMatchObject({ since: null, tag: null });
  });

  test("it leaves the details row and the other lists' rows as they were", async () => {
    withStore((store) => {
      store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, DETAILS_ROW), resume: JSON.stringify([{ kind: "issue", remoteId: "I9", close: true }]), lastError: "too_soon: kept", waitUntil: null });
      store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, "issues"), tag: "t", since: "2026-12-01T00:00:00Z" });
    });
    const asked = recordedAsk([["/issues/comments", list([])], ["/pulls/comments", list([])]]);
    await syncProject(dir, { askFor: () => asked.ask, lists: COMMENT_LISTS, now: NOW });
    expect(rowOf(DETAILS_ROW)).toMatchObject({ resume: JSON.stringify([{ kind: "issue", remoteId: "I9", close: true }]), lastError: "too_soon: kept" });
    expect(rowOf("issues")).toMatchObject({ tag: "t", since: "2026-12-01T00:00:00Z" });
  });

  test("a failed read is reported and keeps the lists' places", async () => {
    const asked = recordedAsk([["/issues/comments", () => { throw new Error("boom"); }]]);
    const [outcome] = await syncProject(dir, { askFor: () => asked.ask, lists: COMMENT_LISTS, now: NOW });
    expect(outcome).toMatchObject({ ok: false, cannot: "failed" });
    expect(rowOf("comments")).toMatchObject({ lastError: expect.stringContaining("boom"), claimedBy: null });
  });
});

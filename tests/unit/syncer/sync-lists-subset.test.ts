// A poll of some lists only, as the listener's tick reads the comments (trustmybot/tmb#70): the
// other lists are neither asked, claimed nor kept. Recorded answers, no network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Answer, Folder, syncProject } from "../../../src/syncer/index.ts";
import { DETAILS_ROW } from "../../../src/syncer/sync.ts";
import { changes, dir, everyList, recordedAsk, REMOTE, setUpEachTest, withStore, emptySyncRow } from "./sync-fixtures.ts";
import { jsonAnswer } from "../../lib/sync-answer.ts";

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

  test("a comment whose issue is not held is skipped and the lists keep their old place, so a whole read finds it", async () => {
    const asked = recordedAsk([["/issues/comments", list([rawComment(12, "issues/77", "a reply to an unknown issue")])], ["/pulls/comments", list([])]]);
    const [outcome] = await syncProject(dir, { askFor: () => asked.ask, lists: COMMENT_LISTS, now: NOW });
    expect(outcome).toMatchObject({ ok: true, count: { created: 0, skipped: 1 } });
    withStore((store) => expect(store.mirror.findMirrored("comment", "IC12")).toBeNull());
    expect(rowOf("comments")).toMatchObject({ since: null, tag: null });
  });

  describe("with the issues read to their end before", () => {
    const issue = (number: number, state: string) => jsonAnswer({ html_url: `https://github.com/trustmybot/tmb/issues/${number}`, node_id: `I${number}`, number, title: "New", body: "", state, user: { login: "octo" }, labels: [], assignees: [], created_at: "2026-12-06T08:30:00Z", updated_at: "2026-12-06T09:00:00Z" });
    const on77 = rawComment(12, "issues/77", "a reply to an issue opened since");
    const lists = [["repos/trustmybot/tmb/issues/comments", list([on77])], ["repos/trustmybot/tmb/pulls/comments", list([])]] as [string, Answer][];
    const unchanged: Answer = { sent: true, status: 304, headers: {}, body: "" };
    const read = async (answers: [string, Answer][], minutes = 0) => {
      const asked = recordedAsk([...answers, ...lists]);
      const [outcome] = await syncProject(dir, { askFor: () => asked.ask, lists: COMMENT_LISTS, now: () => new Date(NOW().getTime() + minutes * 60_000), by: "reader" });
      return { outcome, items: asked.asked.map(({ path }) => path.split("?")[0]!).filter((path) => path.includes("/issues/77")) };
    };
    const issuesRead = () => withStore((store) => store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, "issues"), since: "2026-12-06T08:00:00Z", syncedAt: "2026-12-06T08:00:00.000Z" }));

    test("a comment on an issue the record lacks brings the issue and the comment in", async () => {
      issuesRead();
      const { outcome, items } = await read([["issues/77/comments", jsonAnswer([on77])], ["issues/77", issue(77, "open")]]);
      expect(outcome).toMatchObject({ ok: true });
      expect(items).toEqual(["repos/trustmybot/tmb/issues/77", "repos/trustmybot/tmb/issues/77/comments"]);
      withStore((store) => expect(store.mirror.findMirrored("comment", "IC12")).toMatchObject({ body: "a reply to an issue opened since" }));
      expect(rowOf("comments")).toMatchObject({ since: "2026-12-06T09:00:00Z", claimedBy: null });
    });

    test("one the setting leaves out is asked for once, not at every read", async () => {
      issuesRead();
      expect((await read([["issues/77", issue(77, "closed")]])).items).toEqual(["repos/trustmybot/tmb/issues/77"]);
      expect((await read([["repos/trustmybot/tmb/issues/comments", unchanged]], 3)).items).toEqual([]);
      withStore((store) => expect(store.mirror.findMirrored("issue", "I77")).toBeNull());
    });

    test("a failed ask is made again at the next read", async () => {
      issuesRead();
      await read([["issues/77", { sent: true, status: 500, headers: {}, body: "{}" }]]);
      withStore((store) => expect(store.mirror.findMirrored("issue", "I77")).toBeNull());
      await read([["issues/77/comments", jsonAnswer([on77])], ["issues/77", issue(77, "open")]], 3);
      withStore((store) => expect(store.mirror.findMirrored("comment", "IC12")).not.toBeNull());
    });
  });

  test("it gives back the claims of its own lists alone", async () => {
    const claimUntil = "2026-12-06T11:00:00.000Z";
    withStore((store) => store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, "listener"), claimedBy: "reader", claimUntil }));
    const asked = recordedAsk(everyList());
    for (const lists of [COMMENT_LISTS, undefined]) {
      const [outcome] = await syncProject(dir, { askFor: () => asked.ask, ...(lists === undefined ? {} : { lists }), now: NOW, by: "reader", force: true });
      expect(outcome).toMatchObject({ ok: true });
      expect(rowOf("listener")).toMatchObject({ claimedBy: "reader", claimUntil });
      expect(rows().filter((row) => row.list !== "listener" && row.claimedBy !== null)).toEqual([]);
    }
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
});

// When the syncer runs, and what a poll that could not read the remote leaves in the record; no real `gh`.
import { describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { type Ask, LISTS, listsSynced, syncProject, syncTrigger, unreadReason } from "../../../src/syncer/index.ts";
import { dir, emptySyncRow, everyList, listRows, recordedAsk, REMOTE, set, settings, setUpEachTest, withStore } from "./sync-fixtures.ts";
import { SYNC_OFF } from "../../lib/values.ts";

setDefaultTimeout(30_000);
setUpEachTest();

describe("when the syncer runs", () => {
  test("a session started inside another's floor polls once that floor ends, not a floor after its own start", async () => {
    // The remote's answer to every list of a new repository whose issues the remote does not list yet.
    const empty = 'HTTP/2.0 200 OK\r\nEtag: "47df56b9c7de2ab750dadaa2936448fa8f7c58b2742726f48e60bfb2ab4468eb"\r\n\r\n[]';
    const t0 = Date.parse("2026-11-28T09:00:00Z");
    const syncedAt = () => withStore((store) => listRows(store).map((row) => row.syncedAt).sort().at(-1));
    try {
      setSystemTime(new Date(t0));
      // The first session's poll: every list is empty, and its tag is kept.
      await syncTrigger({ askFor: () => recordedAsk([["repos/", empty]]).ask })(dir);
      const first = syncedAt();
      const second = recordedAsk(everyList());
      const trigger = syncTrigger({ askFor: () => second.ask });
      // A new session starts a minute later, inside the floor: held, nothing asked, last synced unmoved.
      setSystemTime(new Date(t0 + 60_000));
      await trigger(dir);
      expect(second.asked).toEqual([]);
      expect(syncedAt()).toBe(first);
      // Its planner lists the issues a minute and a half later: past the floor, so the poll runs.
      setSystemTime(new Date(t0 + 150_000));
      await trigger(dir);
      expect(second.asked.find((request) => request.path.includes("/issues?"))?.tag).toBe('"47df56b9c7de2ab750dadaa2936448fa8f7c58b2742726f48e60bfb2ab4468eb"');
      expect(withStore((store) => store.listIssues().length)).toBe(2);
      expect(syncedAt()).toBe(new Date(t0 + 150_000).toISOString());
      // And that poll keeps a floor of its own in this session.
      const asked = second.asked.length;
      setSystemTime(new Date(t0 + 160_000));
      await trigger(dir);
      expect(second.asked.length).toBe(asked);
    } finally {
      setSystemTime();
    }
  });

  test("a poll whose ask throws keeps the failure on each list's row, never synced and unclaimed, and throws nothing", async () => {
    const failing: Ask = async () => {
      throw new Error("the remote answered nonsense");
    };
    expect(await syncProject(dir, { askFor: () => failing })).toMatchObject([{ ok: false, cannot: "failed" }]);
    const rows = withStore((store) => store.mirror.syncRows(REMOTE));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row).toMatchObject({ lastError: "failed: the remote answered nonsense", syncedAt: null, claimedBy: null });
  });

  test("a poll leaves another poll's claim alone and asks nothing", async () => {
    withStore((store) => store.mirror.claim(REMOTE, ["issues"], "other@host", new Date(Date.now() + 60_000).toISOString(), new Date().toISOString(), false));
    const asked = recordedAsk(everyList());
    expect(await syncProject(dir, { askFor: () => asked.ask })).toMatchObject([{ ok: false, cannot: "held" }]);
    expect(asked.asked).toEqual([]);
    expect(withStore((store) => store.mirror.syncRows(REMOTE).map((row) => row.claimedBy))).toEqual(["other@host"]);
  });

  test("with issue sync off a poll asks nothing", async () => {
    set("sync", SYNC_OFF);
    const asked = recordedAsk(everyList());
    expect(await syncProject(dir, { askFor: () => asked.ask })).toMatchObject([{ ok: false, cannot: "off" }]);
    expect(asked.asked).toEqual([]);
  });
});

describe("why the last poll could not read the remote", () => {
  const reason = () => withStore((store) => unreadReason(store.mirror.syncRows(REMOTE), listsSynced(settings(), LISTS)));
  const offline: Ask = async () => ({ sent: false, why: "no_network", said: "offline" });

  test("is what a failed poll kept, until one reads it again", async () => {
    expect(reason()).toBeNull();
    await syncProject(dir, { askFor: () => recordedAsk(everyList()).ask, now: () => new Date("2026-11-28T09:00:00Z") });
    expect(reason()).toBeNull();
    await syncProject(dir, { askFor: () => offline, now: () => new Date("2026-11-28T10:00:00Z") });
    expect(reason()).toStartWith("no_network: ");
    await syncProject(dir, { askFor: () => recordedAsk(everyList()).ask, now: () => new Date("2026-11-28T11:00:00Z") });
    expect(reason()).toBeNull();
  });

  test("is none for one list's failed read, or for a poll that read the lists and was refused one ask after them", () => {
    withStore((store) => {
      const row = (list: string) => ({ ...emptySyncRow(REMOTE, list), lastError: "failed: refused", claimUntil: "2026-11-28T10:02:00.000Z" });
      store.mirror.remoteOf({ kind: "tmb", source: "syncer" }, REMOTE, ".");
      store.mirror.putSyncRow(row("comments"));
      expect(unreadReason(store.mirror.syncRows(REMOTE), LISTS)).toBeNull();
      for (const list of LISTS) store.mirror.putSyncRow({ ...row(list), syncedAt: "2026-11-28T10:00:01.000Z" });
      expect(unreadReason(store.mirror.syncRows(REMOTE), LISTS)).toBeNull();
      for (const list of LISTS) store.mirror.putSyncRow({ ...row(list), syncedAt: "2026-11-28T09:00:00.000Z" });
      expect(unreadReason(store.mirror.syncRows(REMOTE), LISTS)).toBe("failed: refused");
    });
  });
});

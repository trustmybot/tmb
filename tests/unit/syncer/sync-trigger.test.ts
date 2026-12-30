// When the syncer runs, and what a poll that could not read the remote leaves in the record; no real `gh`.
import { describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { type Ask, briefSyncedAt, type ListName, LISTS, listsSynced, pollRunsOrIsDue, syncProject, syncTrigger, unreadReason } from "../../../src/syncer/index.ts";
import { dir, emptySyncRow, everyList, listRows, recordedAsk, REMOTE, set, settings, setUpEachTest, withStore } from "../../lib/sync-fixtures.ts";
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

describe("a read while another process polls", () => {
  const claimFor = (ms: number, force = false) => withStore((store) => store.mirror.claim(REMOTE, LISTS, "other@host", new Date(Date.now() + ms).toISOString(), new Date().toISOString(), force));
  /** Whether the trigger's wait ends within a time well past its own look at the claim. */
  const endsSoon = (wait: Promise<void>): Promise<boolean> => Promise.race([wait.then(() => true), Bun.sleep(1_000).then(() => false)]);
  /** Ends the other process's poll, whose floor of two minutes stays. */
  const endPoll = () =>
    withStore((store) => {
      for (const row of listRows(store)) store.mirror.putSyncRow({ ...row, claimedBy: null, claimUntil: new Date(Date.now() + 120_000).toISOString() });
    });

  test("waits while the claim is held, and no longer once that poll ends", async () => {
    expect(claimFor(60_000)).toBeNull();
    const asked = recordedAsk(everyList());
    const trigger = syncTrigger({ askFor: () => asked.ask });
    expect(await endsSoon(trigger(dir))).toBe(false);
    const waiting = trigger(dir);
    endPoll();
    expect(await endsSoon(waiting)).toBe(true);
    expect(asked.asked).toEqual([]);
  });

  test("waits for a claim taken after this process's own poll too, and one that died ends with its claim", async () => {
    const trigger = syncTrigger({ askFor: () => recordedAsk(everyList()).ask });
    await trigger(dir);
    // As the user's own tmb sync, which skips the floor.
    expect(claimFor(60_000, true)).toBeNull();
    expect(await endsSoon(trigger(dir))).toBe(false);
    for (const row of withStore(listRows)) withStore((store) => store.mirror.putSyncRow({ ...row, claimUntil: new Date(Date.now() - 1).toISOString() }));
    expect(await endsSoon(trigger(dir))).toBe(true);
  });

  test("does not wait in a finished poll's floor", async () => {
    claimFor(60_000);
    endPoll();
    const trigger = syncTrigger({ askFor: () => recordedAsk(everyList()).ask });
    // The first is held by the floor; the second does not even try.
    expect(await endsSoon(trigger(dir))).toBe(true);
    expect(await endsSoon(trigger(dir))).toBe(true);
  });
});

describe("the age of a brief from the record", () => {
  const NOW = new Date("2026-11-28T09:00:00.000Z");
  const row = (list: ListName, syncedAt: string | null, fields = {}) => ({ ...emptySyncRow(REMOTE, list), syncedAt, ...fields });

  test("is the oldest read of the issues and pull requests, never synced when one was not read, and that of the other lists with neither synced", () => {
    const rows = [row("issues", "2026-11-28T08:00:00.000Z"), row("pull_requests", "2026-11-28T07:00:00.000Z"), row("comments", "2026-11-28T08:50:00.000Z"), row("releases", "2026-11-28T05:00:00.000Z"), row("tags", "2026-11-28T06:00:00.000Z")];
    expect(briefSyncedAt(rows, LISTS)).toBe("2026-11-28T07:00:00.000Z");
    expect(briefSyncedAt(rows, ["issues", "comments"])).toBe("2026-11-28T08:00:00.000Z");
    expect(briefSyncedAt(rows.filter(({ list }) => list !== "pull_requests"), LISTS)).toBeNull();
    expect(briefSyncedAt(rows, ["releases", "tags"])).toBe("2026-11-28T05:00:00.000Z");
  });

  test("goes with a poll that runs or can start, which another list's floor, claim or wait holds back", () => {
    const later = "2026-11-28T09:01:00.000Z";
    const due = (list: ListName, fields = {}) => pollRunsOrIsDue([row(list, null, fields)], LISTS, NOW);
    expect(due("comments")).toBe(true);
    expect(due("comments", { claimUntil: NOW.toISOString() })).toBe(true);
    expect(due("comments", { claimUntil: later })).toBe(false);
    expect(due("comments", { claimUntil: later, claimedBy: "listener@host" })).toBe(false);
    expect(due("comments", { waitUntil: later })).toBe(false);
    expect(due("issues", { claimUntil: later, claimedBy: "other@host" })).toBe(true);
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

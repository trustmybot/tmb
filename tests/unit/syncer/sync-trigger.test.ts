// When the syncer runs, and how it waits, with no `gh` but a stand-in that hangs.
import { describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Answer, type Ask, syncBriefly, syncTrigger } from "../../../src/syncer/index.ts";
import { dir, everyList, listRows, recordedAsk, REMOTE, set, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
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

  test("a short-lived process's poll that ends within its wait brings the changes in, and there is nothing to give up", async () => {
    const quick = recordedAsk(everyList());
    const sync = await syncBriefly(dir, 5_000, { askFor: () => quick.ask });
    expect(sync.ended()).toBe(true);
    expect(sync.giveUp()).toBe(false);
    expect(withStore((store) => store.listIssues().length)).toBe(2);
    // It kept the floor like any other poll: a trigger right after it asks nothing.
    const next = recordedAsk(everyList());
    await syncTrigger({ askFor: () => next.ask })(dir);
    expect(next.asked).toEqual([]);
  });

  test("a short-lived process's poll still running at its wait is given up with its claim, so the next trigger polls at once", async () => {
    const never: Ask = () => new Promise<Answer>(() => {});
    const started = Date.now();
    const sync = await syncBriefly(dir, 100, { askFor: () => never, by: "hook@host" });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(sync.ended()).toBe(false);
    expect(withStore((store) => store.mirror.syncRows(REMOTE).map((row) => row.claimedBy))).toContain("hook@host");
    expect(sync.giveUp()).toBe(true);
    expect(withStore((store) => store.mirror.syncRows(REMOTE).every((row) => row.claimedBy === null && row.claimUntil === null && row.lastError === null))).toBe(true);
    // Nothing was folded in: the only events made the remote's row, which its sync_state rows name (trustmybot/tmb#467).
    expect(withStore((store) => store.recentEventKinds(10_000))).toEqual(["repo created", "remote created"]);
    const next = recordedAsk(everyList());
    await syncTrigger({ askFor: () => next.ask })(dir);
    expect(withStore((store) => store.listIssues().length)).toBe(2);
  });

  test("a short-lived process's poll whose ask throws keeps the failure on each list's row, never synced and unclaimed, and throws nothing", async () => {
    const failing: Ask = async () => {
      throw new Error("the remote answered nonsense");
    };
    const sync = await syncBriefly(dir, 5_000, { askFor: () => failing });
    expect(sync.ended()).toBe(true);
    const rows = withStore((store) => store.mirror.syncRows(REMOTE));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row).toMatchObject({ lastError: "failed: the remote answered nonsense", syncedAt: null, claimedBy: null });
  });

  test("giving up a poll leaves another poll's claim alone", async () => {
    withStore((store) => store.mirror.claim(REMOTE, ["issues"], "other@host", new Date(Date.now() + 60_000).toISOString(), new Date().toISOString(), false));
    const asked = recordedAsk(everyList());
    const sync = await syncBriefly(dir, 5_000, { askFor: () => asked.ask, by: "hook@host" });
    expect(sync.ended()).toBe(true);
    expect(asked.asked).toEqual([]);
    withStore((store) => store.mirror.releaseClaims("hook@host"));
    expect(withStore((store) => store.mirror.syncRows(REMOTE).map((row) => row.claimedBy))).toEqual(["other@host"]);
  });

  test("with issue sync off a short-lived process's poll asks nothing", async () => {
    set("sync", { issues: { enabled: false }, pull_requests: { enabled: false }, labels: { enabled: false }, milestones: { enabled: false } });
    const asked = recordedAsk(everyList());
    const sync = await syncBriefly(dir, 5_000, { askFor: () => asked.ask });
    expect(sync.ended()).toBe(true);
    expect(asked.asked).toEqual([]);
  });

  test.skipIf(process.platform === "win32")("giving up a poll stops the gh it was waiting on", async () => {
    // A `gh` on PATH that names its process, then hangs as a remote out of reach would.
    const bin = join(dir, "hung-gh");
    const pidFile = join(dir, "gh.pid");
    mkdirSync(bin);
    writeFileSync(join(bin, "gh"), `#!/bin/sh\necho $$ > '${pidFile}'\nexec sleep 30\n`, { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      const sync = await syncBriefly(dir, 1_000);
      expect(sync.ended()).toBe(false);
      const pid = Number(readFileSync(pidFile, "utf8"));
      expect(sync.giveUp()).toBe(true);
      const running = () => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      for (let i = 0; i < 50 && running(); i++) await Bun.sleep(100);
      expect(running()).toBe(false);
      // The poll given up writes nothing after it: no error for tmb doctor, no claim, no floor.
      await Bun.sleep(200);
      expect(withStore((store) => store.mirror.syncRows(REMOTE).every((row) => row.claimedBy === null && row.claimUntil === null && row.lastError === null))).toBe(true);
    } finally {
      process.env.PATH = path;
    }
  });
});

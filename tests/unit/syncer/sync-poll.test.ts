// The syncer's polls of the remote, on recorded answers: no network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { writeSetting } from "../../../src/engine/index.ts";
import { type Ask, syncProject } from "../../../src/syncer/index.ts";
import { dir, eventCount, everyList, nothingChanged, onePage, recorded, recordedAsk, REMOTE, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

describe("polling the remote", () => {
  test("the recorded answers come in, and a second poll with nothing changed writes no event", async () => {
    const first = recordedAsk(everyList());
    const [outcome] = await syncProject(dir, { askFor: () => first.ask, force: true });
    expect(outcome).toMatchObject({ ok: true, remote: REMOTE, fullPass: true });
    withStore((store) => {
      expect(store.listIssues().map((issue) => issue.title)).toEqual([expect.stringContaining("mirror docs"), expect.stringContaining("hardcode")]);
      expect(store.mirror.findMirrored("milestone", "MI_kwDOVzoTK84BLK3l")).toMatchObject({ title: "v1.x", state: "open" });
      expect(store.mirror.findMirrored("pull_request", "PR_kwDOVzoTK88AAAABQ3OThw")).toMatchObject({ url: "https://github.com/trustmybot/tmb/pull/299", author: "Zax-TMB" });
      expect(store.mirror.syncRows(REMOTE).every((row) => row.syncedAt !== null && row.claimedBy === null && row.lastError === null)).toBe(true);
    });
    const before = eventCount();
    const second = recordedAsk(nothingChanged());
    const [again] = await syncProject(dir, { askFor: () => second.ask, force: true });
    expect(again).toMatchObject({ ok: true, changed: false, count: { created: 0, updated: 0 } });
    expect(second.asked.every((request) => request.tag !== undefined && request.tag !== null)).toBe(true);
    expect(eventCount()).toBe(before);
  });

  test("the floor holds a second poll back unless it is forced", async () => {
    const first = recordedAsk(everyList());
    await syncProject(dir, { askFor: () => first.ask, force: true });
    const second = recordedAsk(nothingChanged());
    const [held] = await syncProject(dir, { askFor: () => second.ask });
    expect(held).toMatchObject({ ok: false, cannot: "held" });
    expect(second.asked).toEqual([]);
  });

  test("another poll's live claim holds this one back, forced or not", async () => {
    withStore((store) => store.mirror.claim(REMOTE, ["issues"], "other@host", new Date(Date.now() + 60_000).toISOString(), new Date().toISOString(), false));
    const asked = recordedAsk(everyList());
    const [held] = await syncProject(dir, { askFor: () => asked.ask, force: true });
    expect(held).toMatchObject({ ok: false, cannot: "held", why: expect.stringContaining("claimed") });
    expect(asked.asked).toEqual([]);
  });

  test("issue sync off: the syncer does nothing", async () => {
    withStore((store) => writeSetting(store, { kind: "human" }, "issue_sync", "off"));
    const asked = recordedAsk(everyList());
    const [outcome] = await syncProject(dir, { askFor: () => asked.ask, force: true });
    expect(outcome).toMatchObject({ ok: false, cannot: "off" });
    expect(asked.asked).toEqual([]);
    withStore((store) => expect(store.listIssues()).toEqual([]));
  });

  test("no gh, or an origin that is not on GitHub, leaves the record as it is and says why", async () => {
    const noClient: Ask = async () => ({ sent: false, why: "no_client", said: "gh is not installed" });
    const [outcome] = await syncProject(dir, { askFor: () => noClient, force: true });
    expect(outcome).toMatchObject({ ok: false, cannot: "no_client" });
    withStore((store) => {
      expect(store.listIssues()).toEqual([]);
      expect(store.mirror.syncRows(REMOTE)[0]!.lastError).toStartWith("no_client");
    });
    spawnSync("git", ["-C", dir, "remote", "set-url", "origin", "/somewhere/local"]);
    const [local] = await syncProject(dir, { askFor: () => noClient, force: true });
    expect(local).toMatchObject({ ok: false, cannot: "not_github" });
  });

  test("issue_remote set to another remote: the poll asks for that remote's owner/name; unset, origin's", async () => {
    const asked: string[] = [];
    const noClient: Ask = async (request) => (asked.push(request.path), { sent: false, why: "no_client", said: "gh is not installed" });
    const [fromOrigin] = await syncProject(dir, { askFor: () => noClient, force: true });
    expect(fromOrigin).toMatchObject({ remote: REMOTE });
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((path) => path.includes("repos/trustmybot/tmb/"))).toBe(true);
    asked.length = 0;
    spawnSync("git", ["-C", dir, "remote", "add", "upstream", "https://github.com/upstream-org/tmb.git"]);
    withStore((store) => writeSetting(store, { kind: "human" }, "issue_remote", "upstream"));
    const [fromUpstream] = await syncProject(dir, { askFor: () => noClient, force: true });
    expect(fromUpstream).toMatchObject({ remote: "github.com/upstream-org/tmb" });
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((path) => path.includes("repos/upstream-org/tmb/"))).toBe(true);
  });

  test("issue_remote naming a remote that does not exist leaves the repo unread, never falling back to origin", async () => {
    withStore((store) => writeSetting(store, { kind: "human" }, "issue_remote", "upstream"));
    const asked = recordedAsk(everyList());
    const [outcome] = await syncProject(dir, { askFor: () => asked.ask, force: true });
    expect(outcome).toMatchObject({ ok: false, cannot: "not_github", remote: null, why: "issue_remote upstream names no GitHub repository" });
    expect(asked.asked).toEqual([]);
    withStore((store) => expect(store.listIssues()).toEqual([]));
  });

  test("after a whole read, a held issue the remote no longer has is marked gone, never deleted", async () => {
    const first = recordedAsk(everyList());
    await syncProject(dir, { askFor: () => first.ask, force: true });
    // A week on, the full pass reads everything again; issue 306 is gone from the remote.
    const issues = onePage(recorded("issues"));
    const only304 = issues.replace(/,\s*\{\s*"url": "https:\/\/api\.github\.com\/repos\/trustmybot\/tmb\/issues\/306"[\s\S]*\]\s*$/, "\n]\n");
    const later = recordedAsk([["/issues/306", recorded("not-found")], ["/issues?", only304], ...everyList()]);
    const week = new Date(Date.now() + 8 * 24 * 60 * 60_000);
    const [outcome] = await syncProject(dir, { askFor: () => later.ask, force: true, now: () => week });
    expect(outcome).toMatchObject({ ok: true, fullPass: true });
    withStore((store) => {
      const gone = store.listIssues().map((summary) => store.getIssue(summary.id)!).filter((issue) => issue.remoteGoneAt !== null);
      expect(gone.map((issue) => issue.remoteUrl)).toEqual(["https://github.com/trustmybot/tmb/issues/306"]);
      expect(store.listIssues()).toHaveLength(2);
    });
  });
});

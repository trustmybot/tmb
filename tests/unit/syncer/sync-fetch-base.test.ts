// After a poll that records a merge into the base branch, the syncer fetches that branch from
// origin once, so the code graph follows the remote (trustmybot/tmb#70). Git is stood in for: no network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { FETCH_ROW, type FetchGit, syncProject } from "../../../src/syncer/index.ts";
import { recordTexts } from "../../lib/record-texts.ts";
import { dir, everyList, listRows, onePage, recorded, type Recording, recordedAsk, REMOTE, setUpEachTest, withStore, set } from "../../lib/sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

type GitCall = { cwd: string; args: readonly string[] };

/** A git that records each call and answers with `ok`, never running git. */
function standInGit(ok = true, said = ""): { git: FetchGit; calls: GitCall[] } {
  const calls: GitCall[] = [];
  const git: FetchGit = async (cwd, args) => {
    calls.push({ cwd, args });
    return { ok, stdout: "", stderr: said, status: ok ? 0 : 128 };
  };
  return { git, calls };
}

/** The recorded lists, with the one pull request (into `dev`) merged on the remote. */
function listsWithMerge(): [string, Recording][] {
  const pulls = onePage(recorded("pulls")).replace('"state": "open"', '"state": "closed"').replace('"merged_at": null', '"merged_at": "2026-11-27T02:08:56Z"');
  return [["/pulls?", pulls], ...everyList()];
}

const setBase = (branch: string): void => void set("base_branch", branch);
const fetchRow = () => withStore((store) => store.mirror.syncRows(REMOTE).find((row) => row.list === FETCH_ROW));

describe("fetching the base branch after a poll that records a merge", () => {
  test("a poll that records a merge into the base branch fetches it from origin exactly once", async () => {
    setBase("dev");
    const { git, calls } = standInGit();
    const [outcome] = await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, fetchGit: git });
    expect(outcome).toMatchObject({ ok: true });
    withStore((store) => expect(store.mirror.findMirrored("pull_request", "PR_kwDOVzoTK88AAAABQ3OThw")).toMatchObject({ state: "merged" }));
    expect(calls).toEqual([{ cwd: dir, args: ["fetch", "origin", "dev"] }]);
    expect(fetchRow()).toBeUndefined();
  });

  test("a failed fetch is kept without the credentials of the address git names", async () => {
    setBase("dev");
    const secret = "made-up-secret";
    const { git } = standInGit(false, `fatal: 'https://ana:${secret}@example.com/o/r.git' does not appear to be a git repository`);
    await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, fetchGit: git });
    expect(fetchRow()!.lastError).toContain("'https://example.com/o/r.git' does not appear");
    withStore((store) => expect(recordTexts(store["log"].db)).not.toContain(secret));
  });

  test("a poll with no merge runs no git", async () => {
    setBase("dev");
    const { git, calls } = standInGit();
    const [outcome] = await syncProject(dir, { askFor: () => recordedAsk(everyList()).ask, force: true, fetchGit: git });
    expect(outcome).toMatchObject({ ok: true });
    expect(calls).toEqual([]);
  });

  test("a merge already in the record is not fetched for again", async () => {
    setBase("dev");
    const first = standInGit();
    await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, fetchGit: first.git });
    expect(first.calls).toHaveLength(1);
    const again = standInGit();
    const later = new Date(Date.now() + 60 * 60_000);
    await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, fetchGit: again.git, now: () => later });
    expect(again.calls).toEqual([]);
  });

  test("a merge into another branch than the base runs no git", async () => {
    setBase("main");
    const { git, calls } = standInGit();
    const [outcome] = await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, fetchGit: git });
    expect(outcome).toMatchObject({ ok: true });
    expect(calls).toEqual([]);
  });

  test("a failing fetch is recorded, and the poll still completes with its fold written", async () => {
    setBase("dev");
    const { git, calls } = standInGit(false, "fatal: unable to access 'https://github.com/trustmybot/tmb.git/': Could not resolve host");
    const [outcome] = await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, fetchGit: git });
    expect(outcome).toMatchObject({ ok: true, remote: REMOTE });
    expect(calls).toHaveLength(1);
    withStore((store) => {
      expect(store.mirror.findMirrored("pull_request", "PR_kwDOVzoTK88AAAABQ3OThw")).toMatchObject({ state: "merged" });
      expect(listRows(store).every((row) => row.syncedAt !== null && row.claimedBy === null && row.lastError === null)).toBe(true);
    });
    expect(fetchRow()?.lastError).toMatch(/^fetch_failed at \d{4}-\d\d-\d\dT[\d:.]+Z: git fetch origin dev: fatal: unable to access/);
    expect(fetchRow()).toMatchObject({ claimedBy: null, claimUntil: null, waitUntil: null });
  });

  test("a later fetch that works clears the error a failed one kept", async () => {
    setBase("dev");
    await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, fetchGit: standInGit(false, "no network").git });
    expect(fetchRow()?.lastError).toContain("no network");
    // A newer merge comes in: the record's pull request is put back open so the next poll records the merge again.
    withStore((store) => {
      const held = store.mirror.findMirrored("pull_request", "PR_kwDOVzoTK88AAAABQ3OThw")!;
      store.mirror.updateMirrored({ kind: "tmb", source: "syncer" }, "pull_request", held.id, { state: "open", remote_updated_at: "2026-11-01T00:00:00Z" });
    });
    const { git, calls } = standInGit();
    const later = new Date(Date.now() + 60 * 60_000);
    await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, fetchGit: git, now: () => later });
    expect(calls).toHaveLength(1);
    expect(fetchRow()?.lastError).toBeNull();
  });

  test("a fetch that never answers is given up after the timeout, the event loop runs meanwhile, and the failure is kept with its time", async () => {
    setBase("dev");
    let signalled: AbortSignal | null = null;
    const never: FetchGit = (_cwd, _args, signal) => ((signalled = signal), new Promise(() => {}));
    let ticks = 0;
    const ticker = setInterval(() => ticks++, 10);
    const startedAt = Date.now();
    try {
      const [outcome] = await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, fetchGit: never, fetchTimeoutMs: 200 });
      expect(outcome).toMatchObject({ ok: true });
    } finally {
      clearInterval(ticker);
    }
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(200);
    expect(ticks).toBeGreaterThan(0);
    expect(signalled!.aborted).toBe(true);
    expect(fetchRow()?.lastError).toMatch(/^fetch_failed at \d{4}-\d\d-\d\dT[\d:.]+Z: git fetch origin dev: timed out after 200 ms, so git was stopped$/);
  });

  test("a real git fetch that hangs is stopped at the timeout, without blocking the event loop", async () => {
    setBase("dev");
    // origin's URL is rewritten to a command that waits 5s, standing in for a slow network: no network is used.
    spawnSync("git", ["-C", dir, "config", "protocol.ext.allow", "always"]);
    spawnSync("git", ["-C", dir, "config", "url.ext::sh -c sleep% 5;: .insteadOf", "https://github.com/"]);
    let ticks = 0;
    const ticker = setInterval(() => ticks++, 10);
    const startedAt = Date.now();
    try {
      const [outcome] = await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, fetchTimeoutMs: 300 });
      expect(outcome).toMatchObject({ ok: true });
    } finally {
      clearInterval(ticker);
    }
    expect(Date.now() - startedAt).toBeLessThan(4_000);
    expect(ticks).toBeGreaterThan(0);
    expect(fetchRow()?.lastError).toContain("git fetch origin dev: timed out after 300 ms");
  });

  test("a runner that throws is kept as a failed fetch with its time", async () => {
    setBase("dev");
    const broken: FetchGit = async () => {
      throw new Error("spawn git ENOENT");
    };
    const [outcome] = await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, fetchGit: broken });
    expect(outcome).toMatchObject({ ok: true });
    expect(fetchRow()?.lastError).toMatch(/^fetch_failed at \S+Z: git fetch origin dev: spawn git ENOENT$/);
  });
});

describe("the fetch after a merge on a fork whose issue_remote names another repository", () => {
  const UPSTREAM = "github.com/upstream-org/tmb";
  const rowOf = (remote: string) => withStore((store) => store.mirror.syncRows(remote).find((row) => row.list === FETCH_ROW));

  test("issue_remote naming the upstream by remote: the merge is recorded, but no fetch runs and no fetch row is written", async () => {
    setBase("dev");
    spawnSync("git", ["-C", dir, "remote", "add", "upstream", "https://github.com/upstream-org/tmb.git"]);
    set("issue_remote", "upstream");
    const { git, calls } = standInGit(false, "would fail");
    const [outcome] = await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, fetchGit: git });
    expect(outcome).toMatchObject({ ok: true, remote: UPSTREAM });
    withStore((store) => expect(store.mirror.findMirrored("pull_request", "PR_kwDOVzoTK88AAAABQ3OThw")).toMatchObject({ state: "merged" }));
    expect(calls).toEqual([]);
    expect(rowOf(UPSTREAM)).toBeUndefined();
    expect(rowOf(REMOTE)).toBeUndefined();
  });

  test("issue_remote naming another owner/name: no fetch runs", async () => {
    setBase("dev");
    set("issue_remote", "upstream-org/tmb");
    const { git, calls } = standInGit();
    const [outcome] = await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, fetchGit: git });
    expect(outcome).toMatchObject({ ok: true, remote: UPSTREAM });
    expect(calls).toEqual([]);
    expect(rowOf(UPSTREAM)).toBeUndefined();
  });

  test("issue_remote naming origin's own repository, in another case: the fetch runs as before", async () => {
    setBase("dev");
    set("issue_remote", "TrustMyBot/TMB");
    const { git, calls } = standInGit();
    const [outcome] = await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, fetchGit: git });
    expect(outcome).toMatchObject({ ok: true });
    expect(calls).toEqual([{ cwd: dir, args: ["fetch", "origin", "dev"] }]);
  });

  test("issue_remote naming origin itself: the fetch runs as before", async () => {
    setBase("dev");
    set("issue_remote", "origin");
    const { git, calls } = standInGit();
    await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, fetchGit: git });
    expect(calls).toEqual([{ cwd: dir, args: ["fetch", "origin", "dev"] }]);
  });
});

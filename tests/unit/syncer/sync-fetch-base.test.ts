// After a poll that records a merge into the base branch, the syncer fetches that branch from
// origin once, so the code graph follows the remote (trustmybot/tmb#70). Git is stood in for: no network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { runGit, writeSetting } from "../../../src/engine/index.ts";
import { FETCH_ROW, syncProject } from "../../../src/syncer/index.ts";
import { dir, everyList, onePage, recorded, recordedAsk, REMOTE, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

type GitCall = { cwd: string; args: readonly string[] };

/** A git that records each call and answers with `ok`, never running git. */
function standInGit(ok = true, said = ""): { git: typeof runGit; calls: GitCall[] } {
  const calls: GitCall[] = [];
  const git: typeof runGit = (cwd, args) => {
    calls.push({ cwd, args });
    return { ok, stdout: "", stderr: said, status: ok ? 0 : 128 };
  };
  return { git, calls };
}

/** The recorded lists, with the one pull request (into `dev`) merged on the remote. */
function listsWithMerge(): [string, string][] {
  const pulls = onePage(recorded("pulls")).replace('"state": "open"', '"state": "closed"').replace('"merged_at": null', '"merged_at": "2026-11-27T02:08:56Z"');
  return [["/pulls?", pulls], ...everyList()];
}

const setBase = (branch: string): void => void withStore((store) => writeSetting(store, { kind: "human" }, "base_branch", branch));
const fetchRow = () => withStore((store) => store.mirror.syncRows(REMOTE).find((row) => row.list === FETCH_ROW));

describe("fetching the base branch after a poll that records a merge", () => {
  test("a poll that records a merge into the base branch fetches it from origin exactly once", async () => {
    setBase("dev");
    const { git, calls } = standInGit();
    const [outcome] = await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, runGit: git });
    expect(outcome).toMatchObject({ ok: true });
    withStore((store) => expect(store.mirror.findMirrored("pull_request", "PR_kwDOVzoTK88AAAABQ3OThw")).toMatchObject({ state: "merged" }));
    expect(calls).toEqual([{ cwd: dir, args: ["fetch", "origin", "dev"] }]);
    expect(fetchRow()).toBeUndefined();
  });

  test("a poll with no merge runs no git", async () => {
    setBase("dev");
    const { git, calls } = standInGit();
    const [outcome] = await syncProject(dir, { askFor: () => recordedAsk(everyList()).ask, force: true, runGit: git });
    expect(outcome).toMatchObject({ ok: true });
    expect(calls).toEqual([]);
  });

  test("a merge already in the record is not fetched for again", async () => {
    setBase("dev");
    const first = standInGit();
    await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, runGit: first.git });
    expect(first.calls).toHaveLength(1);
    const again = standInGit();
    const later = new Date(Date.now() + 60 * 60_000);
    await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, runGit: again.git, now: () => later });
    expect(again.calls).toEqual([]);
  });

  test("a merge into another branch than the base runs no git", async () => {
    setBase("main");
    const { git, calls } = standInGit();
    const [outcome] = await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, runGit: git });
    expect(outcome).toMatchObject({ ok: true });
    expect(calls).toEqual([]);
  });

  test("a failing fetch is recorded, and the poll still completes with its fold written", async () => {
    setBase("dev");
    const { git, calls } = standInGit(false, "fatal: unable to access 'https://github.com/trustmybot/tmb.git/': Could not resolve host");
    const [outcome] = await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, runGit: git });
    expect(outcome).toMatchObject({ ok: true, remote: REMOTE });
    expect(calls).toHaveLength(1);
    withStore((store) => {
      expect(store.mirror.findMirrored("pull_request", "PR_kwDOVzoTK88AAAABQ3OThw")).toMatchObject({ state: "merged" });
      const lists = store.mirror.syncRows(REMOTE).filter((row) => row.list !== FETCH_ROW);
      expect(lists.every((row) => row.syncedAt !== null && row.claimedBy === null && row.lastError === null)).toBe(true);
    });
    expect(fetchRow()?.lastError).toStartWith("fetch_failed: git fetch origin dev: fatal: unable to access");
    expect(fetchRow()).toMatchObject({ claimedBy: null, claimUntil: null, waitUntil: null });
  });

  test("a later fetch that works clears the error a failed one kept", async () => {
    setBase("dev");
    await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, runGit: standInGit(false, "no network").git });
    expect(fetchRow()?.lastError).toContain("no network");
    // A newer merge comes in: the record's pull request is put back open so the next poll records the merge again.
    withStore((store) => {
      const held = store.mirror.findMirrored("pull_request", "PR_kwDOVzoTK88AAAABQ3OThw")!;
      store.mirror.updateMirrored({ kind: "tmb", source: "syncer" }, "pull_request", held.id, { state: "open", remote_updated_at: "2026-11-01T00:00:00Z" });
    });
    const { git, calls } = standInGit();
    const later = new Date(Date.now() + 60 * 60_000);
    await syncProject(dir, { askFor: () => recordedAsk(listsWithMerge()).ask, force: true, runGit: git, now: () => later });
    expect(calls).toHaveLength(1);
    expect(fetchRow()?.lastError).toBeNull();
  });
});

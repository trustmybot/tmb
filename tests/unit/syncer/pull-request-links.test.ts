// A synced pull request with no link gets one by the record's evidence: at the fold that brings it in or changes it, and,
// for those held from before, by the pull-request-links backfill, which runs only when asked. No network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Store } from "../../../src/engine/index.ts";
import { type BackfillOptions, type BackfillOutcome, Folder, listBackfills, PULL_REQUEST_LINKS_ROW, type RemoteDetails, runBackfill, syncProject } from "../../../src/syncer/index.ts";
import { changes, dir, eventCount, queryRecord, recordedAsk, REMOTE, set, settings, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const KIND = "pull-request-links";
const PLANNER = { kind: "agent", role: "planner", host: "h" } as const;
const SYNCER = { kind: "tmb", source: "syncer" } as const;
const AT = "2026-11-26T00:00:00Z";

/** A merged pull request of the repo, into a branch no feature branch targets, so none delivers one. */
const pull = (number: number, fields: Record<string, unknown> = {}) => ({
  ...changes().pullRequests[0]!,
  remoteId: `P${number}`,
  number,
  url: `https://${REMOTE}/pull/${number}`,
  state: "merged" as const,
  headCommit: `c${number}`.padEnd(7, "0"),
  baseBranch: "release",
  headBranch: `x${number}`,
  ...fields,
});
const fold = (...pullRequests: ReturnType<typeof pull>[]) => withStore((store) => new Folder(store, ".").fold({ issues: [], comments: [], milestones: [], pullRequests }));
/** Holds pull requests as a record from before the rule does. */
const holdBefore = (rows: { number: number; author?: string; head_commit?: string; head_branch?: string; closes?: number[] }[]) =>
  withStore((store) => {
    for (const { number, author = "ann", ...row } of rows) {
      store.mirror.createMirrored(SYNCER, "pull_request", { repo_id: store.mirror.repoId(SYNCER, "."), url: `https://${REMOTE}/pull/${number}`, state: "merged", remote: REMOTE, remote_id: `P${number}`, remote_updated_at: AT, head_remote: REMOTE, author, ...row });
    }
  });
const feature = (store: Store, name: string): string => store.createFeature(PLANNER, { name, baseBranch: "dev", baseCommit: "ba5e000" });
/** A feature branch with one task folded into it at `commitSha`. */
const work = (name: string, commitSha: string): string =>
  withStore((store) => {
    const featureId = feature(store, name);
    const id = store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: name }), title: name, featureId });
    store.updateTask(PLANNER, id, { state: "done", move: { cause: "folded", causeRef: null }, commitSha });
    return featureId;
  });
const links = () => queryRecord("SELECT remote_id, feature_id, task_id, link_source FROM pull_requests ORDER BY url");
const nolink = (id: string) => ({ remote_id: id, feature_id: null, task_id: null, link_source: null });
const run = async (options: BackfillOptions = {}): Promise<BackfillOutcome> => {
  const asks = recordedAsk([]);
  const outcome = await runBackfill(dir, dir, KIND, { askFor: () => asks.ask, ...options });
  if ("refused" in outcome) throw new Error(outcome.refused);
  expect(asks.asked).toEqual([]);
  return outcome;
};
/** What the batched ask says of a pull request's commits. */
const commitsOf = (number: number, items: string[], cut = false): [string, RemoteDetails] => [`P${number}`, { remoteId: `P${number}`, closedBy: null, commits: { items, cut } }];
const foldWith = (details: [string, RemoteDetails][], ...pullRequests: ReturnType<typeof pull>[]) =>
  withStore((store) => new Folder(store, ".", false, settings()).fold({ issues: [], comments: [], milestones: [], pullRequests }, new Map(details)));
const settleWith = (...details: [string, RemoteDetails][]) =>
  withStore((store) => new Folder(store, ".", false, settings()).settle(details.map(([remoteId]) => ({ kind: "pull_request", remoteId, close: false })), new Map(details)));
const taskLinks = () => queryRecord("SELECT p.remote_id AS pull, t.title AS task, l.link_source AS by FROM pull_request_tasks l JOIN pull_requests p ON p.id = l.pull_request_id JOIN tasks t ON t.id = l.task_id ORDER BY p.url, t.title");
const taskLink = (number: number, task: string, by = "commit") => ({ pull: `P${number}`, task, by });
const owed = async () => ((await listBackfills(dir, dir)) as { kind: string; owed: number; requests: number }[]).find((each) => each.kind === KIND)!;

describe("a fold", () => {
  test("links by commit, else by branch name, else not, whoever opened it, and moves no work", () => {
    const [a, b] = [work("feat/a", "aaa1111"), work("feat/b", "bbb2222")];
    fold(pull(1, { headCommit: "aaa1111", headBranch: "feat/b" }), pull(2, { headBranch: "feat/b", author: "stranger" }), pull(3));
    expect(links()).toEqual([
      { remote_id: "P1", feature_id: a, task_id: null, link_source: "commit" },
      { remote_id: "P2", feature_id: b, task_id: null, link_source: "branch_name" },
      nolink("P3"),
    ]);
    expect(queryRecord("SELECT DISTINCT state FROM features")).toEqual([{ state: "open" }]);
    expect(queryRecord("SELECT DISTINCT actor_source FROM events WHERE json_type(data, '$.link_source') IS NOT NULL")).toEqual([{ actor_source: "syncer" }]);
    const before = links();
    withStore((store) => store.rebuildProjections());
    expect(links()).toEqual(before);
  });

  test("links none when two tasks are named, or when only the issue it closes ties it", () => {
    const issueId = withStore((store) => {
      const id = store.createIssue(PLANNER, { title: "goal" });
      for (const title of ["one", "two"]) store.appendTask(PLANNER, { issueId: id, title, branch: "old/b" });
      return id;
    });
    fold(pull(1, { headBranch: "old/b" }), pull(2, { body: `Closes #${issueId}` }));
    expect(links()).toEqual([nolink("P1"), nolink("P2")]);
  });

  test("links a held one that changed, and leaves one the lists show unchanged and one already linked", () => {
    fold(pull(1), pull(2));
    const a = work("feat/a", pull(1).headCommit);
    work("feat/b", pull(2).headCommit);
    fold(pull(1, { title: "New", remoteUpdatedAt: "2026-11-27T00:00:00Z" }), pull(2));
    expect(links()).toEqual([{ remote_id: "P1", feature_id: a, task_id: null, link_source: "commit" }, nolink("P2")]);
    work("feat/c", "ccc3333");
    fold(pull(1, { headCommit: "ccc3333", remoteUpdatedAt: "2026-11-28T00:00:00Z" }));
    expect(links()[0]).toMatchObject({ feature_id: a, link_source: "commit" });
  });

  test("never changes a link tmb made", () => {
    const [a] = [work("feat/a", "aaa1111"), work("feat/b", "bbb2222")];
    withStore((store) => store.updateFeature(PLANNER, a!, { state: "pr_open", prUrl: `https://${REMOTE}/pull/1` }));
    fold(pull(1, { headCommit: "bbb2222", headBranch: "feat/b", state: "open" }));
    expect(links()).toEqual([{ remote_id: "P1", feature_id: a, task_id: null, link_source: "tmb" }]);
  });
});

describe("a fold links a pull request to each task whose commit it holds", () => {
  test("two tasks of two feature branches, by commit, moving nothing and telling nothing, and a rebuild gives the same rows", () => {
    work("feat/a", "aaa1111");
    work("feat/b", "bbb2222");
    const states = () => queryRecord("SELECT state FROM tasks UNION ALL SELECT state FROM features UNION ALL SELECT state FROM issues");
    const before = states();
    fold(pull(1));
    settleWith(commitsOf(1, ["zzz", "aaa1111", "bbb2222"]));
    // The one key of its event, which outside-changes keeps quiet.
    expect(queryRecord("SELECT DISTINCT key FROM events, json_each(events.data) WHERE json_type(events.data, '$.linked_tasks') IS NOT NULL")).toEqual([{ key: "linked_tasks" }]);
    expect(taskLinks()).toEqual([taskLink(1, "feat/a"), taskLink(1, "feat/b")]);
    expect(links()).toEqual([nolink("P1")]);
    expect(states()).toEqual(before);
    withStore((store) => {
      for (const { id } of queryRecord("SELECT id FROM features")) expect(store.mirror.currentPullRequestOf(id)).toBeNull();
      expect(store.mirror.openPullRequestsOfOpenWork()).toEqual([]);
      store.rebuildProjections();
    });
    expect(taskLinks()).toEqual([taskLink(1, "feat/a"), taskLink(1, "feat/b")]);
  });

  test("with the list read in the fold itself, replaced after a force-push, and by the head commit when it is cut", () => {
    for (const [name, commit] of [["a", "aaa1111"], ["b", "bbb2222"], ["c", "ccc3333"]] as const) work(name, commit);
    foldWith([commitsOf(1, ["aaa1111", "bbb2222"])], pull(1));
    expect(taskLinks()).toEqual([taskLink(1, "a"), taskLink(1, "b")]);
    foldWith([commitsOf(1, ["bbb2222"], true)], pull(1, { headCommit: "ccc3333", remoteUpdatedAt: "2026-11-27T00:00:00Z" }));
    expect(taskLinks()).toEqual([taskLink(1, "b"), taskLink(1, "c")]);
    const events = eventCount();
    settleWith(commitsOf(1, ["bbb2222"], true));
    expect(eventCount()).toBe(events);
  });

  test("the pull request tmb linked keeps its tasks as tmb's when the list no longer holds them, and gets the others by commit", () => {
    const a = work("feat/a", "aaa1111");
    work("feat/b", "bbb2222");
    withStore((store) => store.updateFeature(PLANNER, a, { state: "pr_open", prUrl: `https://${REMOTE}/pull/1` }));
    foldWith([commitsOf(1, ["aaa1111", "bbb2222"])], pull(1, { state: "open", baseBranch: "dev" }));
    expect(taskLinks()).toEqual([taskLink(1, "feat/a", "tmb"), taskLink(1, "feat/b")]);
    settleWith(commitsOf(1, ["zzz"]));
    expect(taskLinks()).toEqual([taskLink(1, "feat/a", "tmb")]);
  });

  test("none while pull requests are not synced, nor when nothing matches", () => {
    work("feat/a", "aaa1111");
    foldWith([commitsOf(1, ["zzz"])], pull(1));
    holdBefore([{ number: 2 }]);
    set("sync", { pull_requests: { enabled: false } });
    foldWith([commitsOf(2, ["aaa1111"])], pull(2, { headCommit: "aaa1111", remoteUpdatedAt: "2026-11-28T00:00:00Z" }));
    settleWith(commitsOf(2, ["aaa1111"]));
    expect(taskLinks()).toEqual([]);
    expect(links()).toEqual([nolink("P1"), nolink("P2")]);
  });
});

describe("the backfill", () => {
  const poll = async () => {
    const empty = { sent: true as const, status: 200, headers: {}, body: "[]" };
    const asks = recordedAsk([["graphql", { ...empty, body: '{"data":{"nodes":[]}}' }], ["comments", empty], ["/issues?", empty], ["/pulls?", empty], ["/milestones", empty], ["pulls/", { ...empty, status: 500, body: "{}" }]]);
    expect(await syncProject(dir, { askFor: () => asks.ask, force: true })).toMatchObject([{ ok: true }]);
  };

  test("never runs on its own: a poll links none it does not change, and counts them at zero requests", async () => {
    set("account", "ann");
    holdBefore([{ number: 1, head_branch: "feat/a" }, { number: 2 }, { number: 3, author: "bob" }]);
    work("feat/a", "aaa1111");
    await poll();
    await poll();
    expect(links()).toEqual([nolink("P1"), nolink("P2"), nolink("P3")]);
    expect(await owed()).toMatchObject({ owed: 2, requests: 0 });
  });

  test("links and reports by commit, by branch name, ambiguous and unlinked, for the account and each author named, once", async () => {
    set("account", "ann");
    const [a, b] = [work("feat/a", "aaa1111"), work("feat/b", "bbb2222")];
    withStore((store) => {
      const issueId = store.createIssue(PLANNER, { title: "goal" });
      for (const title of ["one", "two"]) store.appendTask(PLANNER, { issueId, title, branch: "old/b" });
    });
    holdBefore([{ number: 1, head_commit: "aaa1111" }, { number: 2, head_branch: "feat/b" }, { number: 3, head_branch: "old/b" }, { number: 4, closes: [7] }, { number: 5, author: "bob", head_commit: "aaa1111" }]);
    const ambiguous = [{ url: `https://${REMOTE}/pull/3`, by: "branch_name", ambiguous: { tasks: [expect.any(String), expect.any(String)], features: [] } }];
    const found = { tmb: 0, commit: 1, branchName: 1, ambiguous, unlinked: 1, unreadLists: 4 };
    const events = eventCount();
    expect(await run({ dryRun: true })).toMatchObject({ read: 0, requests: 0, owed: 4, left: 1, links: found });
    expect(eventCount()).toBe(events);
    expect(await run()).toEqual({ remote: REMOTE, read: 4, requests: 0, left: 1, owed: 0, everyAuthor: false, stopped: null, links: found as never });
    const linked = [{ remote_id: "P1", feature_id: a, task_id: null, link_source: "commit" }, { remote_id: "P2", feature_id: b, task_id: null, link_source: "branch_name" }, nolink("P3"), nolink("P4")];
    expect(links()).toEqual([...linked, nolink("P5")]);
    expect(await owed()).toMatchObject({ owed: 0 });

    const after = eventCount();
    expect(await run()).toMatchObject({ owed: 0, links: found });
    expect(eventCount()).toBe(after);
    expect(await run({ authors: ["BOB"] })).toMatchObject({ left: 0, links: { commit: 2 } });
    const rows = links();
    withStore((store) => store.rebuildProjections());
    expect(links()).toEqual(rows);
  });

  test("owes one judged before again only once the record holds evidence that links it, and none a fold judged", async () => {
    set("account", "ann");
    holdBefore([{ number: 1, head_commit: "aaa1111" }, { number: 2 }]);
    expect(await owed()).toMatchObject({ owed: 2 });
    fold(pull(2, { author: "ann", remoteUpdatedAt: "2026-11-27T00:00:00Z" }), pull(3, { author: "ann" }));
    expect(await owed()).toMatchObject({ owed: 1 });
    await run();
    expect(await owed()).toMatchObject({ owed: 0 });
    expect(withStore((store) => store.mirror.syncRows(REMOTE).find((row) => row.list === PULL_REQUEST_LINKS_ROW))).toMatchObject({ resume: null });
    work("feat/a", "aaa1111");
    expect(await owed()).toMatchObject({ owed: 1 });
    expect(await run()).toMatchObject({ links: { commit: 1 } });
  });

  test("runs during the remote's wait, as it asks nothing, and owes nothing while pull requests are not synced", async () => {
    set("account", "ann");
    holdBefore([{ number: 1 }]);
    withStore((store) => {
      store.mirror.claim(REMOTE, ["issues"], "x", "2026-01-01T00:00:00Z", "2025-01-01T00:00:00Z", false);
      store.mirror.putSyncRow({ ...store.mirror.syncRows(REMOTE)[0]!, waitUntil: "2999-01-01T00:00:00Z" });
    });
    set("sync", { pull_requests: { enabled: false } });
    expect(await owed()).toMatchObject({ owed: 0 });
    set("sync", {});
    expect(await run()).toMatchObject({ read: 1, links: { unlinked: 1 } });
  });

  test("links held pull requests to their tasks, tmb's own included, reports each by its surest link, and says the same again", async () => {
    set("account", "ann");
    const a = work("feat/a", "aaa1111");
    work("feat/b", "bbb2222");
    holdBefore([{ number: 1 }, { number: 2 }, { number: 3 }, { number: 4, head_branch: "feat/b" }]);
    withStore((store) => {
      const idOf = (number: number) => store.mirror.pullRequestAt(`https://${REMOTE}/pull/${number}`)!.id;
      store.pullRequestCommits.recordCommits(SYNCER, idOf(1), ["aaa1111", "bbb2222"], false);
      store.pullRequestCommits.recordCommits(SYNCER, idOf(3), ["zzz"], false);
      store.mirror.updateMirrored(SYNCER, "pull_request", idOf(2), { feature_id: a, link_source: "tmb", author: null });
    });
    const found = { tmb: 1, commit: 1, branchName: 1, ambiguous: [], unlinked: 1, unreadLists: 2 };
    const events = eventCount();
    expect(await run({ dryRun: true })).toMatchObject({ owed: 4, links: found });
    expect(eventCount()).toBe(events);
    expect(await run()).toMatchObject({ read: 4, owed: 0, left: 0, links: found });
    const rows = [taskLink(1, "feat/a"), taskLink(1, "feat/b"), taskLink(2, "feat/a", "tmb")];
    expect(taskLinks()).toEqual(rows);
    const after = eventCount();
    expect(await run()).toMatchObject({ read: 4, owed: 0, links: found });
    expect(eventCount()).toBe(after);
    withStore((store) => store.rebuildProjections());
    expect(taskLinks()).toEqual(rows);
  });

  test("says that pull requests are not synced and changes nothing, in its dry run too", async () => {
    set("account", "ann");
    work("feat/a", "aaa1111");
    holdBefore([{ number: 1, head_commit: "aaa1111" }]);
    set("sync", { pull_requests: { enabled: false } });
    const state = () => ({ events: eventCount(), rows: withStore((store) => store.mirror.syncRows(REMOTE)) });
    const before = state();
    for (const dryRun of [true, false]) expect(await runBackfill(dir, dir, KIND, { dryRun })).toEqual({ refused: expect.stringContaining("pull request sync is off") });
    expect(state()).toEqual(before);
    expect(await runBackfill(dir, dir, "github-fields", { askFor: () => recordedAsk([]).ask })).toMatchObject({ read: 0, requests: 0, skipped: expect.stringContaining("pull request sync is off") });
    expect(links()).toEqual([nolink("P1")]);
  });
});

// The failed checks of tmb's own pull requests (trustmybot/tmb#864): rows only added, found by the attempt's
// remote id, read by id and by pull request. A version-46 record upgrades unchanged, with an empty table.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { type NewFailedCheck, SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { atV52, NO_COMMITS, NO_LABELS, EVENTS_SQL, HUMAN, dbPath, downgradeFailedChecksToV46, openTestStore, peek, snapshot, useStoreFixture, UNREAD_ATTRIBUTION } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER = { kind: "tmb", source: "syncer" } as const;
const jobUrl = (run: number, job: number): string => `https://github.com/o/r/actions/runs/${run}/job/${job}`;
/** A failed job, each in an Actions run of its own unless `url` says otherwise. */
const check = (remoteId: string, fields: Partial<NewFailedCheck> = {}): NewFailedCheck => ({
  remoteId,
  name: "test",
  headCommit: "aaa1111",
  conclusion: "failure",
  endedAt: "2026-12-21T10:00:00Z",
  url: jobUrl(Number(remoteId.replace(/\D/g, "")), 1),
  ...fields,
});
const pullRequest = (s: Store, number: number): string =>
  s.mirror.createMirrored(SYNCER, "pull_request", { url: `https://github.com/o/r/pull/${number}`, repo_id: s.mirror.repoId(SYNCER, "."), state: "open", remote: "github.com/o/r", remote_id: `P${number}` });

describe("failed checks", () => {
  test("each attempt is its own row, read by id and by pull request, and one already held writes nothing", () => {
    const s = (store = openTestStore());
    const [first, second] = [pullRequest(s, 1), pullRequest(s, 2)];
    expect(s.recordFailedChecks(SYNCER, first, [check("CR1"), check("CR2"), check("CR3", { headCommit: "bbb2222", conclusion: "timed_out", endedAt: null, url: null })])).toBe(3);
    expect(s.recordFailedChecks(SYNCER, second, [check("CR4", { name: "lint" })])).toBe(1);

    const held = s.listFailedChecks(first);
    expect(held.map((each) => each.remoteId)).toEqual(["CR1", "CR2", "CR3"]);
    expect(held[2]).toMatchObject({ pullRequestId: first, name: "test", headCommit: "bbb2222", conclusion: "timed_out", endedAt: null, url: null, createdBy: SYNCER });
    expect(s.listFailedChecks(first, "aaa1111").map((each) => each.remoteId)).toEqual(["CR1", "CR2"]);
    expect(s.getFailedCheck(held[0]!.id)).toEqual(held[0]!);
    expect(s.getFailedCheck("01MAFG9WFZ5FGJYHVSPT5Q06W4")).toBeNull();

    const newest = s.newestEventId();
    expect(s.recordFailedChecks(SYNCER, first, [check("CR1"), check("CR2")])).toBe(0);
    expect(s.recordFailedChecks(SYNCER, first, [])).toBe(0);
    expect(s.newestEventId()).toBe(newest);
  });

  test("a failed job copied into a later attempt of its run is no new row, in the same call or a later one, and writes nothing", () => {
    const s = (store = openTestStore());
    const id = pullRequest(s, 1);
    const [job, copy, later] = [check("CR1", { url: jobUrl(7, 1) }), check("CR2", { url: jobUrl(7, 2) }), check("CR3", { url: jobUrl(7, 3) })];
    expect(s.recordFailedChecks(SYNCER, id, [job, copy])).toBe(1);
    const newest = s.newestEventId();
    expect(s.recordFailedChecks(SYNCER, id, [job, copy, later])).toBe(0);
    expect(s.recordFailedChecks(SYNCER, id, [later])).toBe(0);
    expect(s.newestEventId()).toBe(newest);
    expect(s.listFailedChecks(id).map((each) => each.remoteId)).toEqual(["CR1"]);
    expect(s.failedChecks.unreadFailures("github.com/o/r").map((each) => each.remoteId)).toEqual(["CR1"]);
  });

  test("a failure that differs from a held one in its run, name, commit or end, or that names no end or no run, is a row of its own", () => {
    const s = (store = openTestStore());
    const id = pullRequest(s, 1);
    const url = (job: number) => jobUrl(7, job);
    const checks = [
      check("CR1", { url: url(1) }),
      check("CR2", { url: url(2), endedAt: "2026-12-21T10:05:00Z" }),
      check("CR3", { url: jobUrl(70, 3) }),
      check("CR4", { url: url(4), name: "lint" }),
      check("CR5", { url: url(5), headCommit: "bbb2222" }),
      check("CR6", { url: url(6), endedAt: null }),
      check("CR7", { url: url(7), endedAt: null }),
      check("CR8", { url: "https://ci.example/7" }),
      check("CR9", { url: "https://ci.example/7" }),
      check("CR10", { url: null }),
      check("CR11", { url: null }),
    ];
    expect(s.recordFailedChecks(SYNCER, id, checks)).toBe(checks.length);
    expect(s.listFailedChecks(id).map((each) => each.remoteId)).toEqual(checks.map((each) => each.remoteId));
  });

  test("the same run number, name, commit and end in another repo is a row of its own", () => {
    const s = (store = openTestStore());
    const urls = [jobUrl(7, 1), "https://github.com/o/fork/actions/runs/7/job/2", "https://github.com/other/r/actions/runs/7/job/3"];
    const added = urls.map((url, index) => s.recordFailedChecks(SYNCER, pullRequest(s, index + 1), [check(`CR${index + 1}`, { url })]));
    expect(added).toEqual([1, 1, 1]);
  });

  test("an attempt on a commit two pull requests hold is one row, on the one tied closest to local work, whichever is read first", () => {
    const s = (store = openTestStore());
    const planner = { kind: "agent", role: "planner", host: "h" } as const;
    const [other, upper, lower] = [pullRequest(s, 1), pullRequest(s, 2), pullRequest(s, 3)];
    const feature = (name: string, number: number): string => {
      const id = s.createFeature(planner, { name, baseBranch: "dev", baseCommit: "abc1234" });
      s.updateFeature(planner, id, { prUrl: `https://github.com/o/r/pull/${number}`, state: "pr_open" });
      return id;
    };
    feature("feat/upper", 2);
    const below = feature("feat/lower", 3);
    const task = s.appendTask(planner, { issueId: s.createIssue(HUMAN, { title: "i" }), title: "t", featureId: below });
    s.updateTask(planner, task, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: "aaa1111" });

    const holders = () => [other, upper, lower].map((id) => s.listFailedChecks(id).length);
    s.recordFailedChecks(SYNCER, other, [check("CR1")]);
    const { id } = s.listFailedChecks(other)[0]!;
    expect(s.recordFailedChecks(SYNCER, upper, [check("CR1")])).toBe(0);
    expect(holders()).toEqual([0, 1, 0]);
    s.recordFailedChecks(SYNCER, lower, [check("CR1")]);
    expect(holders()).toEqual([0, 0, 1]);
    expect(s.listFailedChecks(lower)[0]!.id).toBe(id);

    const newest = s.newestEventId();
    for (const each of [other, upper, lower]) s.recordFailedChecks(SYNCER, each, [check("CR1")]);
    expect(s.newestEventId()).toBe(newest);
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);

    // A copy of a failed job, under an id not held, is that same failure whichever pull request it is read through.
    const job = (remoteId: string, n: number) => check(remoteId, { name: "copied", url: jobUrl(50, n) });
    const copied = () => [other, upper, lower].map((each) => s.listFailedChecks(each).filter((held) => held.name === "copied").map((held) => held.remoteId));
    expect(s.recordFailedChecks(SYNCER, other, [job("CR50", 1)])).toBe(1);
    expect(s.recordFailedChecks(SYNCER, upper, [job("CR51", 2)])).toBe(0);
    expect(copied()).toEqual([[], ["CR50"], []]);
    expect(s.recordFailedChecks(SYNCER, lower, [job("CR52", 3)])).toBe(0);
    expect(copied()).toEqual([[], [], ["CR50"]]);
    const settled = s.newestEventId();
    for (const each of [other, upper, lower]) expect(s.recordFailedChecks(SYNCER, each, [job("CR53", 4)])).toBe(0);
    expect(s.newestEventId()).toBe(settled);
  });

  test("the passes around a failure are kept, written once, never taken back, and a rebuild gives them back", () => {
    const s = (store = openTestStore());
    const id = pullRequest(s, 1);
    s.recordFailedChecks(SYNCER, id, [check("CR1"), check("CR2")]);
    const [first, second] = s.listFailedChecks(id);
    expect(first).toMatchObject({ nextPass: null, lastPass: null, noPass: false });
    const lastPass = { commit: "000", at: "2026-12-20T00:00:00Z" };
    const nextPass = { commit: "bbb", at: "2026-12-22T00:00:00Z" };
    s.failedChecks.recordPasses(SYNCER, first!.id, { nextPass: null, lastPass, noPass: false });
    s.failedChecks.recordPasses(SYNCER, first!.id, { nextPass, lastPass: null, noPass: false });
    expect(s.getFailedCheck(first!.id)).toMatchObject({ nextPass, lastPass, noPass: false });
    const newest = s.newestEventId();
    s.failedChecks.recordPasses(SYNCER, first!.id, { nextPass, lastPass, noPass: false });
    s.failedChecks.recordPasses(SYNCER, second!.id, { nextPass: null, lastPass: null, noPass: false });
    expect(s.newestEventId()).toBe(newest);

    // One with a pass is ended; one without is ended once its pull request is, and not while it is open.
    const unended = () => s.failedChecks.unendedFailedChecks(id).map((each) => each.remoteId);
    expect(unended()).toEqual(["CR2"]);
    s.failedChecks.recordPasses(SYNCER, second!.id, { nextPass: null, lastPass: null, noPass: true });
    expect(unended()).toEqual(["CR2"]);
    s.mirror.updateMirrored(SYNCER, "pull_request", id, { state: "closed" });
    expect(unended()).toEqual([]);
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("the names of what failed inside are null until read, kept once by one event, empty when none, and a rebuild gives them back", () => {
    const s = (store = openTestStore());
    const [id, other] = [pullRequest(s, 1), pullRequest(s, 2)];
    s.recordFailedChecks(SYNCER, id, [check("CR1"), check("CR2", { endedAt: "2026-12-22T10:00:00Z" }), check("SC1", { url: "https://ci.example/1", failures: [] })]);
    s.recordFailedChecks(SYNCER, other, [check("CR3", { endedAt: "2026-12-20T10:00:00Z" })]);
    const [first, second, status] = s.listFailedChecks(id);
    expect([first!.failures, status!.failures]).toEqual([null, []]);
    const unread = (pullRequest?: string) => s.failedChecks.unreadFailures("github.com/o/r", pullRequest).map((each) => each.remoteId);
    expect(unread()).toEqual(["CR2", "CR1", "CR3"]);
    expect(unread("P2")).toEqual(["CR3"]);
    expect(s.failedChecks.unreadFailures("github.com/o/other")).toEqual([]);

    s.failedChecks.recordFailures(SYNCER, first!.id, ["a > b", "c"]);
    s.failedChecks.recordFailures(SYNCER, second!.id, []);
    expect(unread()).toEqual(["CR3"]);
    const events = s.history(first!.id);
    expect(events.map((each) => each.type)).toEqual(["created", "updated"]);
    s.failedChecks.recordFailures(SYNCER, first!.id, ["other"]);
    expect(s.history(first!.id)).toEqual(events);
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
    expect(s.listFailedChecks(id).map((each) => each.failures)).toEqual([["a > b", "c"], [], []]);
  });

  test("the rows stay when the pull request passes, and a rebuild from the events gives them back", () => {
    const s = (store = openTestStore());
    const id = pullRequest(s, 1);
    s.recordFailedChecks(SYNCER, id, [check("CR1")]);
    s.mirror.updateMirrored(SYNCER, "pull_request", id, { checks: "success", state: "merged" });
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
    expect(s.listFailedChecks(id)).toHaveLength(1);
  });
});

test("a v46 record opens at the current version with every row and event unchanged and no failed check, and takes one", () => {
  const current = openTestStore();
  current.createIssue(HUMAN, { title: "local" });
  const id = pullRequest(current, 1);
  current.close();
  const db = new Database(dbPath);
  try {
    downgradeFailedChecksToV46(db);
    db.run("PRAGMA user_version = 46");
  } finally {
    db.close();
  }
  const read = (each: Database) => ({ rows: snapshot(each), events: each.query(EVENTS_SQL).all() });
  const before = peek(read);
  expect(before.rows).not.toHaveProperty("failed_checks");

  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  const s = (store = result.store);
  peek((upgraded) => expect(upgraded.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION }));
  const unread = (table: string) => before.rows[table]!.map((row) => ({ ...(row as object), ...UNREAD_ATTRIBUTION }));
  expect(peek(read)).toEqual({
    rows: { ...before.rows, failed_checks: [], pull_request_reviews: [], ...NO_COMMITS, ...NO_LABELS, issues: atV52("issue", unread("issues")), comments: atV52("comment", unread("comments")), pull_requests: atV52("pull_request", unread("pull_requests")) },
    events: before.events,
  });
  expect(s.recordFailedChecks(SYNCER, id, [check("CR1")])).toBe(1);
});

// The failed checks of pull requests, base branches and merge queues (trustmybot/tmb#864): rows only added, found by the attempt's
// remote id, read by id and by pull request. A version-46 record upgrades unchanged, with an empty table, and a version-74 one with its failures' rows.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { type CheckPass, type NewBranchFailure, type NewFailedCheck, pageFailedCheckWork, SCHEMA_VERSION, Store, openStore } from "../../../../src/engine/record/index.ts";
import { endingOf, OUTSIDE_ANY_TEST } from "../../../../src/engine/record/failed-checks.ts";
import { atV52, NO_COMMITS, NO_LABELS, EVENTS_SQL, HUMAN, PLANNER, dbPath, downgradeFailedCheckPlacesToV74, downgradeFailedChecksToV46, expectRebuildEqual, openTestStore, peek, snapshot, useStoreFixture, UNREAD_ATTRIBUTION } from "../../../lib/store-fixtures.ts";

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

const DEV = { remote: "github.com/o/r", branch: "dev" };
/** When the attempt or the pass numbered `hour` of a day ended. */
const hour = (n: number): string => `2026-12-21T${String(n).padStart(2, "0")}:00:00Z`;
const pass = (commit: string, n: number): CheckPass => ({ commit, at: hour(n) });
const of = (remoteId: string, pullRequestIds: string[], fields: Partial<NewFailedCheck> = {}): NewBranchFailure => ({ ...check(remoteId, fields), pullRequestIds });
const held = (s: Store, remoteId: string) => s.failedChecks.pageFailedChecks({ limit: 100, offset: 0 }).checks.find((each) => each.remoteId === remoteId)!;
const passes = (s: Store, remoteId: string, found: { nextPass?: CheckPass; lastPass?: CheckPass; noPass?: boolean }) => s.failedChecks.recordPasses(SYNCER, held(s, remoteId).id, { nextPass: null, lastPass: null, noPass: false, ...found });
const setState = (s: Store, id: string, state: string, more: Record<string, unknown> = {}) => s.mirror.updateMirrored(SYNCER, "pull_request", id, { state, ...more });

describe("failed checks of a base branch and of a merge queue", () => {
  test("are recorded with where they ran, their link, workflow and names and their pull requests, once however often they are read, and a rebuild gives them back", () => {
    const s = (store = openTestStore());
    const [first, second, third] = [pullRequest(s, 1), pullRequest(s, 2), pullRequest(s, 3)];
    setState(s, first, "merged", { remote_merged_at: hour(1) });
    setState(s, second, "merged", { remote_merged_at: hour(2) });
    const base = of("CR1", [first, second, first], { workflow: "CI", failures: ["a > b"] });
    const queue = of("CR2", [second], { headCommit: "qqq", workflow: "CI" });
    expect(s.failedChecks.recordBaseFailures(SYNCER, DEV, [base])).toBe(1);
    expect(s.failedChecks.recordQueueFailures(SYNCER, DEV, [queue])).toBe(1);
    const repoId = s.mirror.repoId(SYNCER, ".");
    expect(held(s, "CR1")).toMatchObject({ ranOn: "base_branch", repoId, branch: "dev", pullRequestId: null, headCommit: "aaa1111", url: jobUrl(1, 1), workflow: "CI", failures: ["a > b"] });
    expect(held(s, "CR2")).toMatchObject({ ranOn: "merge_queue", repoId, branch: "dev", pullRequestId: null, headCommit: "qqq", failures: null });
    expect(s.failedChecks.pullRequestsTiedTo(held(s, "CR1").id)).toEqual([second, first]);
    expect(s.failedChecks.remoteOf(held(s, "CR1").id)).toBe(DEV.remote);

    const newest = s.newestEventId();
    expect(s.failedChecks.recordBaseFailures(SYNCER, DEV, [base, of("CR1", [third])])).toBe(0);
    expect(s.failedChecks.recordQueueFailures(SYNCER, DEV, [queue])).toBe(0);
    expect(s.newestEventId()).toBe(newest);

    // Another pull request dropped with the same commit joins the held row, by one event.
    expect(s.failedChecks.recordQueueFailures(SYNCER, DEV, [of("CR2", [third], { headCommit: "qqq" })])).toBe(0);
    expect(s.failedChecks.pullRequestsTiedTo(held(s, "CR2").id).sort()).toEqual([second, third].sort());
    expect(s.history(held(s, "CR2").id)).toHaveLength(2);
    expect(s.listFailedChecks(second)).toEqual([]);
    expectRebuildEqual(s);
  });

  test("the places of a base branch failure's commit and of its passes' commits are kept, and a rebuild gives them back; one elsewhere has none", () => {
    const s = (store = openTestStore());
    const id = pullRequest(s, 1);
    s.failedChecks.recordBaseFailures(SYNCER, DEV, [{ ...of("CR1", []), commitPlace: 7 }]);
    s.failedChecks.recordQueueFailures(SYNCER, DEV, [{ ...of("CR2", [id]), commitPlace: 7 }]);
    s.recordFailedChecks(SYNCER, id, [check("CR3")]);
    expect(["CR1", "CR2", "CR3"].map((each) => held(s, each).commitPlace)).toEqual([7, null, null]);
    s.failedChecks.recordPasses(SYNCER, held(s, "CR1").id, { nextPass: { ...pass("n", 11), place: 9 }, lastPass: { ...pass("l", 9), place: 4 }, noPass: false });
    expect(held(s, "CR1")).toMatchObject({ commitPlace: 7, nextPass: pass("n", 11), nextPassPlace: 9, lastPass: pass("l", 9), lastPassPlace: 4 });
    // A nearer pass on the same commit is written whole, so its event says which pass it is.
    s.failedChecks.recordPasses(SYNCER, held(s, "CR1").id, { nextPass: { ...pass("n", 10), place: 9 }, lastPass: null, noPass: false });
    expect(s.history(held(s, "CR1").id).at(-1)!.data).toEqual({ next_pass_commit: "n", next_pass_at: hour(10), next_pass_place: 9 });
    expectRebuildEqual(s);
  });

  test("the place decides what is one red stretch and the time only on one commit, and a pass read later parts it", () => {
    const s = (store = openTestStore());
    pullRequest(s, 1);
    const fail = (place: number, n: number) => s.failedChecks.recordBaseFailures(SYNCER, DEV, [{ ...of(`CR${n}`, [], { endedAt: hour(n), headCommit: `c${place}`, workflow: "CI" }), commitPlace: place }]);
    const stretch = (n: number) => s.failedChecks.failuresOfStretch(held(s, `CR${n}`).id).map(({ remoteId }) => remoteId);
    fail(4, 6);
    fail(3, 12);
    fail(4, 9);
    expect(stretch(6)).toEqual(["CR12", "CR6", "CR9"]);
    s.failedChecks.recordPasses(SYNCER, held(s, "CR12").id, { nextPass: { ...pass("c3", 16), place: 3 }, lastPass: null, noPass: false });
    expect([12, 6].map(stretch)).toEqual([["CR12"], ["CR6", "CR9"]]);
    s.failedChecks.recordPasses(SYNCER, held(s, "CR9").id, { nextPass: null, lastPass: { ...pass("c4", 7), place: 4 }, noPass: false });
    expect([6, 9].map(stretch)).toEqual([["CR6"], ["CR9"]]);
  });

  test("a pass on a commit whose order to a failure is not known ends another failure there and not that one, which a later pass ends", () => {
    const s = (store = openTestStore());
    s.mirror.remoteOf(SYNCER, DEV.remote);
    const fail = (n: number): void => void s.failedChecks.recordBaseFailures(SYNCER, DEV, [{ ...of(`CR${n}`, [], { endedAt: hour(n), headCommit: `c${n}`, workflow: "CI" }), commitPlace: n }]);
    const ends = (n: number, at: number): void => s.failedChecks.recordPasses(SYNCER, held(s, `CR${n}`).id, { nextPass: { ...pass(`c${at}`, at), place: at }, lastPass: null, noPass: false });
    const stretches = () => s.failedChecks.tellableStretches(held(s, "CR2").id).map(({ failures, pass: end }) => [failures.map(({ headCommit }) => headCommit), end?.commit ?? null]);
    fail(2);
    s.failedChecks.recordUnordered(SYNCER, held(s, "CR2").id, 9);
    const events = s.newestEventId();
    s.failedChecks.recordUnordered(SYNCER, held(s, "CR2").id, 9);
    expect(s.newestEventId()).toBe(events);
    fail(5);
    ends(5, 7);
    fail(8);
    expect(stretches()).toEqual([[["c5"], "c7"], [["c2", "c8"], null]]);
    expect(s.failedChecks.unendedBaseFailures(DEV).map(({ headCommit }) => headCommit)).toEqual(["c2", "c8"]);
    ends(2, 11);
    ends(8, 11);
    expect(stretches()).toEqual([[["c5"], "c7"], [["c2", "c8"], "c11"]]);
    expectRebuildEqual(s);
  });

  test("a failure held as one kind stays that kind, by its remote id or as a copy, whoever reads it next", () => {
    const s = (store = openTestStore());
    const [one, two] = [pullRequest(s, 1), pullRequest(s, 2)];
    const job = (remoteId: string, run: number, n: number) => check(remoteId, { url: jobUrl(run, n) });
    s.recordFailedChecks(SYNCER, one, [job("CR1", 7, 1)]);
    s.failedChecks.recordBaseFailures(SYNCER, DEV, [{ ...job("CR2", 8, 1), pullRequestIds: [one] }]);
    s.failedChecks.recordQueueFailures(SYNCER, DEV, [{ ...job("CR3", 9, 1), pullRequestIds: [one] }]);
    const newest = s.newestEventId();
    for (const again of [job("CR1", 7, 1), job("CR10", 7, 2), job("CR2", 8, 1), job("CR20", 8, 2)]) {
      expect(s.failedChecks.recordBaseFailures(SYNCER, DEV, [{ ...again, pullRequestIds: [two] }])).toBe(0);
      expect(s.failedChecks.recordQueueFailures(SYNCER, DEV, [{ ...again, pullRequestIds: [two] }])).toBe(0);
    }
    for (const again of [job("CR2", 8, 1), job("CR20", 8, 2), job("CR3", 9, 1), job("CR30", 9, 2)]) expect(s.recordFailedChecks(SYNCER, two, [again])).toBe(0);
    expect(s.failedChecks.recordBaseFailures(SYNCER, DEV, [{ ...job("CR30", 9, 2), pullRequestIds: [two] }])).toBe(0);
    expect(s.newestEventId()).toBe(newest);
    expect(["CR1", "CR2", "CR3"].map((id) => held(s, id).ranOn)).toEqual(["pull_request", "base_branch", "merge_queue"]);
    // A copy of a queue's failure adds the pull requests it names to the row held.
    s.failedChecks.recordQueueFailures(SYNCER, DEV, [{ ...job("CR30", 9, 2), pullRequestIds: [two] }]);
    expect(s.failedChecks.pullRequestsTiedTo(held(s, "CR3").id)).toEqual([two, one]);
  });

  test("a remote the record does not hold is refused, with nothing written", () => {
    const s = (store = openTestStore());
    const newest = s.newestEventId();
    expect(() => s.failedChecks.recordBaseFailures(SYNCER, { remote: "github.com/o/none", branch: "dev" }, [of("CR1", [])])).toThrow("github.com/o/none");
    expect(s.newestEventId()).toBe(newest);
  });

  test("the reads for the syncer give those of one remote and branch with no pass known, and the unread names of every kind", () => {
    const s = (store = openTestStore());
    const [open, merged, closed] = [pullRequest(s, 1), pullRequest(s, 2), pullRequest(s, 3)];
    setState(s, merged, "merged");
    setState(s, closed, "closed");
    s.recordFailedChecks(SYNCER, open, [check("CR1", { endedAt: hour(1) })]);
    s.failedChecks.recordBaseFailures(SYNCER, DEV, [of("CR2", [], { endedAt: hour(2) }), of("CR3", [merged], { endedAt: hour(3) })]);
    s.failedChecks.recordBaseFailures(SYNCER, { ...DEV, branch: "main" }, [of("CR4", [], { endedAt: hour(4) })]);
    s.failedChecks.recordQueueFailures(SYNCER, DEV, [of("CR5", [open, closed], { endedAt: hour(5) }), of("CR6", [merged], { endedAt: hour(6) }), of("CR7", [closed], { endedAt: hour(7) })]);
    const ids = (checks: { remoteId: string }[]) => checks.map((each) => each.remoteId);
    const base = () => ids(s.failedChecks.unendedBaseFailures(DEV));
    const queue = () => ids(s.failedChecks.unendedQueueFailures(DEV.remote));
    expect([base(), queue()]).toEqual([["CR2", "CR3"], ["CR5", "CR6"]]);
    expect(ids(s.failedChecks.unreadFailures(DEV.remote))).toEqual(["CR7", "CR6", "CR5", "CR4", "CR3", "CR2", "CR1"]);
    expect(ids(s.failedChecks.unreadFailures(DEV.remote, "P1"))).toEqual(["CR5", "CR1"]);
    passes(s, "CR2", { nextPass: pass("bbb", 9) });
    passes(s, "CR6", { noPass: true });
    s.failedChecks.recordFailures(SYNCER, held(s, "CR7").id, []);
    expect([base(), queue()]).toEqual([["CR3"], ["CR5"]]);
    expect(ids(s.failedChecks.unreadFailures(DEV.remote))).not.toContain("CR7");
    expect(s.failedChecks.unendedBaseFailures({ ...DEV, remote: "github.com/o/other" })).toEqual([]);
    expectRebuildEqual(s);
  });

  test("a base branch's ends as rerun or fixed by the commit the check passed on, and is open until then", () => {
    const base = { ranOn: "base_branch", headCommit: "aaa", lastPass: null } as const;
    expect(endingOf({ ...base, nextPass: pass("aaa", 2), noPass: false }, ["merged"])).toBe("rerun");
    expect(endingOf({ ...base, nextPass: pass("bbb", 2), noPass: false }, ["merged"])).toBe("fixed");
    for (const states of [[], ["merged"], ["closed"]]) for (const [noPass, ending] of [[false, "open"], [true, "closed"]] as const) expect(endingOf({ ...base, nextPass: null, noPass }, states)).toBe(ending);
  });

  test("a base branch's failures whose check no longer runs end with no pass, and a later failure of it begins a stretch of its own", () => {
    const s = (store = openTestStore());
    s.mirror.remoteOf(SYNCER, DEV.remote);
    const fail = (n: number): void => void s.failedChecks.recordBaseFailures(SYNCER, DEV, [{ ...of(`CR${n}`, [], { endedAt: hour(n), headCommit: `c${n}`, workflow: "CI", failures: ["one"] }), commitPlace: n }]);
    const stretchOf = (n: number): string[] => s.failedChecks.failuresOfStretch(held(s, `CR${n}`).id).map(({ remoteId }) => remoteId);
    const end = (...numbers: number[]): void => s.failedChecks.endWithoutPass(SYNCER, numbers.map((n) => held(s, `CR${n}`).id));
    fail(3);
    fail(4);
    end(3, 4);
    expect(held(s, "CR3")).toMatchObject({ nextPass: null, noPass: true, nextPassPlace: 4 });
    expect(s.failedChecks.unendedBaseFailures(DEV)).toEqual([]);
    expect(stretchOf(3)).toEqual(["CR3", "CR4"]);
    fail(8);
    expect([stretchOf(4), stretchOf(8)]).toEqual([["CR3", "CR4"], ["CR8"]]);
    expect(s.failedChecks.redStretchOf(held(s, "CR8").id)).toEqual({ isFirst: true, newFailures: ["one"] });
    expect(s.failedChecks.tellableStretches(held(s, "CR8").id).map(({ pass, end }) => [pass, end?.place ?? null])).toEqual([[null, 4], [null, null]]);
    end(8);
    expect([stretchOf(4), stretchOf(8)]).toEqual([["CR3", "CR4"], ["CR8"]]);
    fail(9);
    s.failedChecks.recordPasses(SYNCER, held(s, "CR9").id, { nextPass: { ...pass("c10", 10), place: 10 }, lastPass: null, noPass: false });
    expect([stretchOf(4), stretchOf(8), stretchOf(9)]).toEqual([["CR3", "CR4"], ["CR8"], ["CR9"]]);
    expect(s.failedChecks.tellableStretches(held(s, "CR9").id).map(({ pass }) => pass?.commit ?? null)).toEqual([null, null, "c10"]);
    expectRebuildEqual(s);
  });

  test("a merge queue's ends by the pass on the commit that merged, else by what became of its pull requests", () => {
    const queue = { ranOn: "merge_queue", headCommit: "aaa", lastPass: null, nextPass: null } as const;
    expect(endingOf({ ...queue, nextPass: pass("bbb", 2), noPass: false }, ["merged"])).toBe("fixed");
    expect(endingOf({ ...queue, nextPass: pass("aaa", 2), noPass: false }, ["merged"])).toBe("rerun");
    for (const [states, noPass, ending] of [
      [["merged", "open"], true, "open"],
      [["merged", "closed"], true, "merged_red"],
      [["merged", "closed"], false, null],
      [["closed", "closed"], false, "closed"],
      [[], true, null],
    ] as const) expect(endingOf({ ...queue, noPass }, states)).toBe(ending);
  });

  test("a red stretch names its first failure and each failed test new to it, and a pass, another workflow or another branch starts another", () => {
    const s = (store = openTestStore());
    pullRequest(s, 1);
    const fail = (remoteId: string, n: number, failures: string[] | undefined, fields: Partial<NewFailedCheck> = {}, branch = "dev") =>
      s.failedChecks.recordBaseFailures(SYNCER, { ...DEV, branch }, [of(remoteId, [], { endedAt: hour(n), headCommit: `c${n}`, workflow: "CI", failures, ...fields })]);
    const stretch = (remoteId: string) => s.failedChecks.redStretchOf(held(s, remoteId).id);
    fail("CR3", 3, ["b", "c"]);
    fail("CR1", 1, ["a", "b"]);
    fail("CR4", 4, undefined);
    fail("CR9", 3, ["z"], { workflow: "Nightly" });
    fail("CR8", 3, ["z"], {}, "main");
    // Read in any order, the one that ended first is first.
    expect(["CR1", "CR3", "CR4", "CR9", "CR8"].map(stretch)).toEqual([
      { isFirst: true, newFailures: ["a", "b"] },
      { isFirst: false, newFailures: ["c"] },
      { isFirst: false, newFailures: null },
      { isFirst: true, newFailures: ["z"] },
      { isFirst: true, newFailures: ["z"] },
    ]);
    // It passed on c5, then failed again.
    fail("CR6", 6, ["a"]);
    for (const id of ["CR1", "CR3", "CR4"]) passes(s, id, { nextPass: pass("c5", 5) });
    expect(stretch("CR6")).toEqual({ isFirst: true, newFailures: ["a"] });
    expect(stretch("CR3")).toEqual({ isFirst: false, newFailures: ["c"] });
    // The later one's own last pass says the same, with nothing read on the earlier side; a pass from before both does not.
    fail("CR7", 7, ["a", "d"]);
    expect(stretch("CR7")).toEqual({ isFirst: false, newFailures: ["d"] });
    passes(s, "CR7", { lastPass: pass("c5", 5) });
    expect(stretch("CR7")).toEqual({ isFirst: false, newFailures: ["d"] });
    fail("CR11", 11, ["a"]);
    passes(s, "CR11", { lastPass: pass("c10", 10) });
    expect(stretch("CR11")).toEqual({ isFirst: true, newFailures: ["a"] });
    s.recordFailedChecks(SYNCER, s.mirror.pullRequestAt("https://github.com/o/r/pull/1")!.id, [check("CR12")]);
    expect(stretch("CR12")).toBeNull();
  });

  test("a failure outside any test is new to a red stretch once, and is never what a failure shares with another pull request or stretch", () => {
    const s = (store = openTestStore());
    const [one, two] = [pullRequest(s, 1), pullRequest(s, 2)];
    const fail = (n: number, failures: string[]) => {
      s.failedChecks.recordBaseFailures(SYNCER, DEV, [of(`CR${n}`, [], { endedAt: hour(n), headCommit: `c${n}`, workflow: "CI", failures })]);
      return s.failedChecks.redStretchOf(held(s, `CR${n}`).id)!.newFailures;
    };
    expect([fail(1, ["a"]), fail(2, [OUTSIDE_ANY_TEST, "a"]), fail(3, [OUTSIDE_ANY_TEST])]).toEqual([["a"], [OUTSIDE_ANY_TEST], []]);
    s.recordFailedChecks(SYNCER, one, [check("CR11", { failures: [OUTSIDE_ANY_TEST] })]);
    s.recordFailedChecks(SYNCER, two, [check("CR12", { headCommit: "bbb2222", failures: [OUTSIDE_ANY_TEST, "a"] })]);
    expect(s.failedChecks.repeatsOf(held(s, "CR11"))).toEqual([]);
    expect(s.failedChecks.repeatsOf(held(s, "CR12")).map(({ branch, sharedFailures }) => ({ branch, sharedFailures }))).toEqual([{ branch: "dev", sharedFailures: ["a"] }]);
  });

  test("a failure on an older commit that ends late neither ends the red stretch it falls in nor joins the one after a pass", () => {
    const s = (store = openTestStore());
    pullRequest(s, 1);
    const pass = (commit: string, n: number) => ({ commit, at: hour(n), place: Number(commit.slice(1)) });
    const fail = (commit: number, n: number, lastPass?: CheckPass) => {
      s.failedChecks.recordBaseFailures(SYNCER, DEV, [{ ...of(`CR${n}`, [], { endedAt: hour(n), headCommit: `c${commit}`, workflow: "CI" }), commitPlace: commit }]);
      if (lastPass !== undefined) passes(s, `CR${n}`, { lastPass });
      return held(s, `CR${n}`).id;
    };
    const stretch = (id: string) => s.failedChecks.failuresOfStretch(id).map((each) => each.id);
    const first = fail(3, 6, pass("c1", 1));
    passes(s, "CR6", { nextPass: pass("c4", 8) });
    const red = fail(5, 10, pass("c4", 8));
    const late = fail(2, 11, pass("c1", 1));
    passes(s, "CR11", { nextPass: pass("c4", 8) });
    const next = fail(6, 12, pass("c4", 8));
    expect([first, late].map(stretch)).toEqual([[late, first], [late, first]]);
    expect([red, next].map(stretch)).toEqual([[red, next], [red, next]]);
  });

  test("a past failure is in its red stretch, but counts neither as its first nor for the names new to it", () => {
    const s = (store = openTestStore());
    pullRequest(s, 1);
    const fail = (n: number, failures: string[], past: boolean) => {
      s.failedChecks.recordBaseFailures(SYNCER, DEV, [of(`CR${n}`, [], { endedAt: hour(n), headCommit: `c${n}`, workflow: "CI", failures, past })]);
      return held(s, `CR${n}`).id;
    };
    const [past, first, between, later] = [fail(1, ["a", "b"], true), fail(2, ["a"], false), fail(3, ["c"], true), fail(4, ["a", "b", "c"], false)];
    expect(s.failedChecks.failuresOfStretch(later).map(({ id }) => id)).toEqual([past, first, between, later]);
    expect(s.failedChecks.tellableOfStretch(later).map(({ id }) => id)).toEqual([first, later]);
    expect([past, first, between, later].map((id) => s.failedChecks.redStretchOf(id))).toEqual([null, { isFirst: true, newFailures: ["a"] }, null, { isFirst: false, newFailures: ["b", "c"] }]);
  });
});

test("a v74 record that holds failed checks and edits on the remote opens with every one as it was, each failure marked as its pull request's, equal to a fresh one and to its rebuild", () => {
  const current = openTestStore();
  const id = pullRequest(current, 1);
  current.recordFailedChecks(SYNCER, id, [check("CR1", { workflow: "CI", failures: ["a"] }), check("CR2", { endedAt: null, url: null })]);
  const { id: first } = held(current, "CR1");
  current.failedChecks.recordPasses(SYNCER, first, { nextPass: pass("bbb", 2), lastPass: pass("000", 0), noPass: false });
  const repoId = current.mirror.repoId(SYNCER, ".");
  const issueId = current.mirror.createMirrored(SYNCER, "issue", { title: "Mine", body: "Mine", remote: DEV.remote, remote_id: "I7", remote_url: "https://github.com/o/r/issues/7" });
  current.remoteEdits.arrive(SYNCER, { issueId }, { field: "body", inForce: "Mine", theirs: "Theirs", attribution: { decided_by: null, agent_family: null }, address: "https://github.com/o/r/issues/7", remoteUpdatedAt: hour(3) });
  current.close();
  const schema = (db: Database) => db.query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE tbl_name LIKE 'failed_check%' ORDER BY name").all();
  const read = (db: Database) => ({ rows: snapshot(db), events: db.query(EVENTS_SQL).all(), schema: schema(db) });
  const fresh = peek(read);
  const db = new Database(dbPath);
  try {
    downgradeFailedCheckPlacesToV74(db);
    expect(schema(db)).not.toEqual(fresh.schema);
    db.run("PRAGMA user_version = 74");
  } finally {
    db.close();
  }
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  expect(peek(read)).toEqual(fresh);
  expect(fresh.rows.failed_checks).toMatchObject([
    { id: first, ran_on: "pull_request", pull_request_id: id, repo_id: repoId, remote: null, branch: null, remote_id: "CR1", workflow: "CI", next_pass_commit: "bbb", last_pass_commit: "000", failures: '["a"]' },
    { ran_on: "pull_request", pull_request_id: id, repo_id: repoId, remote_id: "CR2", ended_at: null },
  ]);
  expect(fresh.rows.failed_check_pull_requests).toEqual([]);
  expect(fresh.rows.remote_edits).toMatchObject([{ issue_id: issueId, field: "body", theirs: "Theirs", state: "checking" }]);
  expect(peek((now) => now.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  expectRebuildEqual(store);
  expect(store.failedChecks.recordBaseFailures(SYNCER, DEV, [of("CR3", [id])])).toBe(1);
});

test("the record refuses a failed check whose place and pull request disagree", () => {
  const s = (store = openTestStore());
  pullRequest(s, 1);
  s.failedChecks.recordBaseFailures(SYNCER, DEV, [of("CR1", [])]);
  const db = new Database(dbPath);
  try {
    for (const wrong of ["branch = NULL", "remote = NULL", "pull_request_id = (SELECT id FROM pull_requests)", "ran_on = 'pull_request'", "ran_on = 'elsewhere'", "ran_on = 'merge_queue', commit_place = 1"]) expect(() => db.run(`UPDATE failed_checks SET ${wrong}`)).toThrow("CHECK constraint failed");
  } finally {
    db.close();
  }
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

describe("the work behind many failed checks", () => {
  const ALL = { limit: 300, offset: 0 };
  /** A feature branch with an open pull request whose head is `commit`, a task merged there and a review that passed it. */
  const workedOn = (s: Store, number: number, commit: string): string => {
    const url = `https://github.com/o/r/pull/${number}`;
    const feature = s.createFeature(PLANNER, { name: `feat/${number}`, baseBranch: "dev", baseCommit: "base", repo: "." });
    s.updateFeature(PLANNER, feature, { prUrl: url, state: "pr_open" });
    const task = s.appendTask(PLANNER, { issueId: s.createIssue(PLANNER, { title: "Goal", repoId: s.mirror.repoId(SYNCER, ".") }), title: "Task", featureId: feature, state: "in_progress", repo: "." });
    s.updateTask(PLANNER, task, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: commit });
    s.backdated(hour(0), () => s.appendReview(PLANNER, { featureId: feature, commitSha: commit, verdict: "pass" }));
    const { id } = s.mirror.pullRequestAt(url)!;
    s.mirror.updateMirrored(SYNCER, "pull_request", id, { remote: DEV.remote, remote_id: `P${number}`, head_commit: commit });
    return id;
  };
  /** How many statements a read runs over the record. */
  const statements = (read: (counted: Store) => unknown): number => {
    const db = new Database(dbPath, { readonly: true });
    let count = 0;
    const query = db.query.bind(db);
    db.query = ((sql: string) => ((count += 1), query(sql))) as typeof db.query;
    const counted = new Store(db);
    try {
      read(counted);
    } finally {
      counted.close();
    }
    return count;
  };

  test("a read runs as many statements for thirty failures of one name and commit as for two, wherever they ran", () => {
    const s = (store = openTestStore());
    const id = workedOn(s, 1, "aaa1111");
    s.mirror.remoteOf(SYNCER, DEV.remote);
    const add = (from: number, to: number) => {
      for (let n = from; n <= to; n += 1) {
        const at = { endedAt: `2026-12-21T10:${n}:00Z`, workflow: "CI", failures: ["a"] };
        s.recordFailedChecks(SYNCER, id, [check(`CR1${n}`, at)]);
        s.failedChecks.recordBaseFailures(SYNCER, DEV, [of(`CR2${n}`, [id], { ...at, headCommit: "bbb2222" })]);
        s.failedChecks.recordQueueFailures(SYNCER, DEV, [of(`CR3${n}`, [id], { ...at, headCommit: "ccc3333" })]);
      }
    };
    const reads = [ALL, { ...ALL, escapedReview: true }, { ...ALL, repeats: false as const }].map((filter) => (counted: Store) => pageFailedCheckWork(counted, filter as typeof ALL));
    add(10, 11);
    const few = reads.map(statements);
    add(12, 39);
    const { checks } = pageFailedCheckWork(s, ALL);
    expect(checks).toHaveLength(90);
    expect(checks.filter(({ passedReviews, mayComeFrom }) => passedReviews.length === 1 && mayComeFrom.length === 1)).toHaveLength(90);
    expect(few.every((count) => count > 0)).toBe(true);
    expect(reads.map(statements)).toEqual(few);
  });

  test("the repeats of a page are those a read of each check alone gives, for a pull request, a merge queue and a base branch stretch", () => {
    const s = (store = openTestStore());
    const [one, two, three] = [workedOn(s, 1, "c1"), workedOn(s, 2, "c2"), workedOn(s, 3, "c3")];
    s.mirror.remoteOf(SYNCER, DEV.remote);
    const fields = (n: number, failures: string[]) => ({ endedAt: hour(n), headCommit: `c${n}`, workflow: "CI", failures });
    s.recordFailedChecks(SYNCER, one, [check("CR1", fields(1, ["a"])), check("CR2", fields(2, ["a", "b"]))]);
    s.failedChecks.recordQueueFailures(SYNCER, DEV, [of("CR3", [two, three], fields(3, ["b"]))]);
    s.failedChecks.recordBaseFailures(SYNCER, DEV, [of("CR4", [one], fields(4, ["a"])), of("CR5", [one], fields(5, ["b"]))]);
    s.failedChecks.recordBaseFailures(SYNCER, DEV, [of("CR7", [], fields(7, ["a"]))]);
    for (const id of ["CR4", "CR5"]) passes(s, id, { nextPass: pass("c6", 6) });
    s.recordFailedChecks(SYNCER, two, [check("CR8", { ...fields(8, ["a"]), name: "lint" })]);

    const { checks } = pageFailedCheckWork(s, ALL);
    for (const { check: each, repeats } of checks) expect(repeats).toEqual(s.failedChecks.repeatsOf(each));
    const remoteIds = new Map(checks.map(({ check: each }) => [each.id, each.remoteId]));
    const found = Object.fromEntries(checks.map(({ check: each, repeats }) => [each.remoteId, repeats.map(({ id, pullRequestUrl, branch, sharedFailures }) => [remoteIds.get(id), pullRequestUrl?.split("/").at(-1) ?? branch, sharedFailures.join()])]));
    const queued = [["CR3", "3", "b"], ["CR3", "2", "b"]];
    expect(found).toEqual({
      CR1: [["CR7", "dev", "a"], ["CR4", "dev", "a"]],
      CR2: [["CR7", "dev", "a"], ["CR5", "dev", "b"], ...queued],
      CR3: [["CR5", "dev", "b"], ["CR2", "1", "b"]],
      CR4: [["CR7", "dev", "a"], ["CR2", "1", "a"]],
      CR5: [...queued, ["CR2", "1", "b"]],
      CR7: [["CR4", "dev", "a"], ["CR2", "1", "a"]],
      CR8: [],
    });
  });

  test("a caller that leaves the repeats out gets no `repeats`, and the rest as with them", () => {
    const s = (store = openTestStore());
    for (const n of [1, 2]) s.recordFailedChecks(SYNCER, workedOn(s, n, `c${n}`), [check(`CR${n}`, { headCommit: `c${n}`, failures: ["a"] })]);
    const { checks } = pageFailedCheckWork(s, ALL);
    expect(checks.map(({ repeats }) => repeats.length)).toEqual([1, 1]);
    expect(pageFailedCheckWork(s, { ...ALL, repeats: false }).checks).toStrictEqual(checks.map(({ repeats: _, ...work }) => work));
  });
});

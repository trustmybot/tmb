// The backfills: a poll only counts what each kind owes, and a run reads it for one repo and the user's own items,
// once each. The first kind, github-fields, reads what only the batched ask gives of items held from before. No network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { toIssue, toPullRequest } from "../../../src/syncer/github.ts";
import { type Answer, type BackfillOptions, type BackfillOutcome, Folder, GITHUB_FIELDS_ROW, listBackfills, type RemoteComment, type Request, runBackfill, syncProject } from "../../../src/syncer/index.ts";
import { syncRowOf } from "../../lib/record.ts";
import { batchedAsks, changes, dir, eventCount, graphqlStandIn, item, queryRecord, recordedAsk, REMOTE, set, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

type Raw = Record<string, any>;
const KIND = "github-fields";
const SAVED = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "details-fields.json"), "utf8")) as { issue: Raw; pull_request: Raw };
const THREAD_COMMENT: string = SAVED.pull_request.reviewThreads.nodes[0].comments.nodes[0].id;

const list = (items: Raw[]): Answer => ({ sent: true, status: 200, headers: {}, body: JSON.stringify(items) });
const limited: Answer = { sent: true, status: 429, headers: { "retry-after": "3600" }, body: "{}" };

/** A closed issue and a merged pull request as the lists give them. */
const issue = (id: string, number: number, login = "ann", remote = REMOTE): Raw => ({ node_id: id, number, html_url: `https://${remote}/issues/${number}`, title: "t", body: "", state: "closed", user: { login }, labels: [], assignees: [], created_at: "2026-12-20T00:00:00Z", updated_at: "2026-12-21T00:00:00Z", closed_at: "2026-12-21T00:00:00Z" });
const pull = (id: string, number: number, login = "ann", remote = REMOTE): Raw => ({ ...issue(id, number, login), html_url: `https://${remote}/pull/${number}`, merged_at: "2026-12-21T00:00:00Z", head: { sha: "abc1234", ref: `f${number}` }, base: { ref: "dev" } });
const ISSUE = issue(SAVED.issue.id, 525);
const PULL = pull(SAVED.pull_request.id, 964);
const reviewComment: RemoteComment = { ...item(THREAD_COMMENT, `https://${REMOTE}/pull/964#discussion_r1`), body: "words", on: { kind: "pull_request", number: 964 }, review: true };

/** Holds the items as a record from before the fields were kept does: folded from the lists, with nothing the batched ask gives. */
const hold = (issues: Raw[], pulls: Raw[], comments: RemoteComment[] = []) =>
  withStore((store) => new Folder(store, ".").fold(changes({ milestones: [], issues: issues.map((raw) => toIssue(raw, REMOTE)), pullRequests: pulls.map((raw) => toPullRequest(raw, REMOTE)), comments })));

/** A remote whose lists give these items unchanged, and whose batched ask answers as `graphql` does. */
const remote = (issues: Raw[], pulls: Raw[], graphql: Answer | ((request: Request) => Answer) = graphqlStandIn({ [ISSUE.node_id]: SAVED.issue, [PULL.node_id]: SAVED.pull_request })) =>
  recordedAsk([["graphql", graphql], ["comments", list([])], ["/issues?", list(issues)], ["/pulls?", list(pulls)], ["/milestones", list([])], ["user", { sent: true, status: 200, headers: {}, body: '{"login":"Ann"}' }]]);
type Remote = ReturnType<typeof remote>;

const poll = async ({ ask }: Remote): Promise<void> => expect(await syncProject(dir, { askFor: () => ask, force: true })).toMatchObject([{ ok: true }]);
const run = async ({ ask }: Remote, options: BackfillOptions = {}, folder = dir): Promise<BackfillOutcome> => {
  const outcome = await runBackfill(dir, folder, KIND, { askFor: () => ask, ...options });
  if ("refused" in outcome) throw new Error(outcome.refused);
  return outcome;
};
const owed = async (): Promise<number> => ((await listBackfills(dir, dir)) as { owed: number }[])[0]!.owed;
const held = () => ({ issues: queryRecord("SELECT * FROM issues ORDER BY id"), pulls: queryRecord("SELECT * FROM pull_requests ORDER BY id"), comments: queryRecord("SELECT * FROM comments ORDER BY id"), reviews: queryRecord("SELECT * FROM pull_request_reviews ORDER BY id"), commits: queryRecord("SELECT * FROM pull_request_commits ORDER BY pull_request_id, position") });
const syncRows = () => queryRecord("SELECT * FROM sync_state ORDER BY list");
const waitKept = (): string | null => withStore((store) => store.mirror.syncRows(REMOTE).find((row) => row.list === GITHUB_FIELDS_ROW)!.waitUntil);
/** A clock past the hour that `limited` asks for. */
const inTwoHours = (): Date => new Date(Date.now() + 2 * 3_600_000);
const mine = (): void => {
  set("sync", { issues: { state: "all" } });
  set("account", "ann");
};

describe("a poll", () => {
  test("sends no backfill's request for held items that owe the fields, and counts them", async () => {
    mine();
    hold([ISSUE], [PULL]);
    const asks = remote([ISSUE], [PULL]);
    await poll(asks);
    await poll(asks);
    expect(batchedAsks(asks.asked)).toEqual([]);
    expect(held()).toMatchObject({ issues: [{ pinned: null }], pulls: [{ commit_count: null }] });
    expect(await owed()).toBe(2);
  });

  test("of a fresh import leaves nothing owed, also when the remote gave none of the fields", async () => {
    mine();
    const asks = remote([ISSUE], [PULL], graphqlStandIn());
    await poll(asks);
    expect(batchedAsks(asks.asked)).toHaveLength(1);
    expect(await owed()).toBe(0);
    expect(withStore((store) => store.mirror.syncRows(REMOTE).find((row) => row.list === GITHUB_FIELDS_ROW))).toMatchObject({ resume: null });
  });
});

describe("a run", () => {
  test("reads a closed issue and a merged pull request, with its reviews and threads, in one request, and never again", async () => {
    mine();
    hold([ISSUE], [PULL], [reviewComment]);
    const asks = remote([ISSUE], [PULL]);
    expect(await run(asks)).toEqual({ remote: REMOTE, read: 2, requests: 1, left: 0, owed: 0, everyAuthor: false, stopped: null });
    const filled = held();
    expect(filled).toMatchObject({
      issues: [{ pinned: 1, linked_branches: "[]" }],
      pulls: [{ commit_count: 3, additions: 182, deletions: 24, changed_files: 6, reviews_cut: 0, review_threads_cut: 0 }],
      comments: [{ thread_resolved: 1 }],
      reviews: [{ state: "commented" }],
      commits: SAVED.pull_request.commitIds.nodes.map(({ commit }: Raw, index: number) => ({ position: index + 1, commit_sha: commit.oid })),
    });
    // A review from before the record kept them is no news: its event says so, and the planner is not told of it.
    expect(queryRecord("SELECT data FROM events WHERE record_kind = 'pull_request_review'").map(({ data }) => JSON.parse(data).past)).toEqual([true]);
    const events = eventCount();
    expect(await run(asks)).toMatchObject({ read: 0, requests: 0, owed: 0 });
    expect(asks.asked).toHaveLength(1);
    await poll(asks);
    expect(batchedAsks(asks.asked)).toHaveLength(1);
    expect(eventCount()).toBe(events);
    withStore((store) => store.rebuildProjections());
    expect(held()).toEqual(filled);
  });

  test("reads the commit list of a pull request whose other fields were read before, once, also when the list is empty", async () => {
    mine();
    hold([], [PULL]);
    withStore((store) => store.mirror.updateMirrored({ kind: "tmb", source: "syncer" }, "pull_request", held().pulls[0]!.id as string, { commit_count: 0 }));
    const asks = remote([], [PULL], graphqlStandIn({ [PULL.node_id]: { ...SAVED.pull_request, commits: { totalCount: 0, nodes: [] }, commitIds: { totalCount: 0, nodes: [] } } }));
    await poll(asks);
    expect(batchedAsks(asks.asked)).toEqual([]);
    expect(await owed()).toBe(1);
    expect(await run(asks)).toMatchObject({ read: 1, requests: 1, owed: 0 });
    expect(held()).toMatchObject({ pulls: [{ commits_cut: 0 }], commits: [] });
    expect(withStore((store) => store.mirror.detailsUnread(store.findRepo(".")!))).toEqual([]);
    expect(await run(asks)).toMatchObject({ read: 0, requests: 0, owed: 0 });
  });

  test("covers the user's account and each author named, whatever the case, and leaves the rest", async () => {
    mine();
    const issues = [ISSUE, issue("I2", 2, "bob"), issue("I3", 3, "eve")];
    hold(issues, []);
    const asks = remote(issues, []);
    expect(await run(asks)).toMatchObject({ read: 1, left: 2, owed: 0 });
    expect(await owed()).toBe(0);
    expect(await run(asks, { authors: ["BOB"] })).toMatchObject({ read: 1, left: 1, owed: 0 });
    expect(asks.asked.map((request) => request.graphql!.variables.ids)).toEqual([[ISSUE.node_id], ["I2"]]);
  });

  test("covers every login of the account setting", async () => {
    mine();
    set("account", ["Ann", "BOB"]);
    const issues = [ISSUE, issue("I2", 2, "bob"), issue("I3", 3, "eve")];
    hold(issues, []);
    expect(await owed()).toBe(2);
    expect(await run(remote(issues, []))).toMatchObject({ read: 2, left: 1, owed: 0 });
  });

  test("a poll's batched ask says who is signed in, so a backfill asks no more for it", async () => {
    set("sync", { issues: { state: "all" } });
    const stand = graphqlStandIn();
    const signedIn = (request: Request): Answer => {
      const answer = stand(request) as Extract<Answer, { sent: true }>;
      const said = JSON.parse(answer.body);
      const viewer = request.graphql!.query.includes("viewer { login }") ? { viewer: { login: "Ann" } } : {};
      return { ...answer, body: JSON.stringify({ ...said, data: { ...said.data, ...viewer } }) };
    };
    hold([ISSUE, issue("I2", 2, "bob")], []);
    const asks = remote([ISSUE, issue("I2", 2, "bob"), issue("I4", 4, "bob")], [], signedIn);
    await poll(asks);
    expect(JSON.parse(withStore((store) => syncRowOf(store, REMOTE, "backfills"))!.resume!)).toMatchObject({ account: "Ann" });
    expect(asks.asked.some((request) => request.path === "user")).toBe(false);
    expect(await run(asks, { dryRun: true })).toMatchObject({ owed: 1, left: 1, everyAuthor: false });
  });

  test("takes an item the remote no longer gives, and one a server lacks a field of, as answered", async () => {
    mine();
    hold([ISSUE, issue("GONE", 2)], []);
    const { isPinned: _, linkedBranches: __, ...older } = SAVED.issue;
    const stand = graphqlStandIn({ [ISSUE.node_id]: older });
    const lacks = (request: Request): Answer => (/isPinned/.test(request.graphql!.query) ? { sent: true, status: 200, headers: {}, body: JSON.stringify({ errors: [{ message: "Field 'isPinned' doesn't exist on type 'Issue'" }] }) } : stand(request));
    const asks = remote([], [], lacks);
    expect(await run(asks)).toMatchObject({ read: 2, owed: 0, stopped: null });
    expect(held().issues[0]).toMatchObject({ pinned: null });
    const sent = asks.asked.length;
    expect(await run(asks)).toMatchObject({ read: 0, requests: 0 });
    expect(asks.asked).toHaveLength(sent);
  });

  test("costs one request for each 100 items, stops at a refusal with the rest owed, and a later run goes on from there", async () => {
    mine();
    const issues = Array.from({ length: 150 }, (_, index) => issue(`I${index}`, index + 1));
    hold(issues, []);
    const stand = graphqlStandIn(Object.fromEntries(issues.map((raw) => [raw.node_id, { ...SAVED.issue, id: raw.node_id }])));
    let answers = 1;
    const asks = remote(issues, [], (request) => (answers-- > 0 ? stand(request) : limited));
    expect(await run(asks, { dryRun: true })).toMatchObject({ read: 0, requests: 2, owed: 150 });
    expect(asks.asked).toEqual([]);
    expect(await run(asks)).toMatchObject({ read: 100, owed: 50, stopped: expect.stringContaining("rate_limited") });
    expect(asks.asked).toHaveLength(2);
    // The run's refusal holds no poll back.
    await poll(remote(issues, []));
    expect(await owed()).toBe(50);
    const later = remote(issues, [], stand);
    expect(await run(later, { now: inTwoHours })).toMatchObject({ read: 50, requests: 1, owed: 0, stopped: null });
    expect(waitKept()).toBeNull();
  });

  test("keeps the wait a rate limit asks for, and a run before it sends no request and says when it may run", async () => {
    mine();
    hold([ISSUE], []);
    const asks = remote([ISSUE], [], limited);
    expect(await run(asks)).toMatchObject({ read: 0, owed: 1, stopped: expect.stringContaining("rate_limited") });
    const until = waitKept()!;
    expect(Date.parse(until)).toBeGreaterThan(Date.now());
    const again = remote([ISSUE], []);
    expect(await runBackfill(dir, dir, KIND, { askFor: () => again.ask })).toEqual({ refused: `the remote asked for a wait until ${until}` });
    expect(again.asked).toEqual([]);
    expect(await run(again, { now: inTwoHours })).toMatchObject({ read: 1, owed: 0 });
  });

  test("keeps the wait the remote asks for when asked who is signed in", async () => {
    set("sync", { issues: { state: "all" } });
    hold([ISSUE], []);
    const asks = recordedAsk([["user", limited]]);
    const refused = () => runBackfill(dir, dir, KIND, { askFor: () => asks.ask });
    expect(await refused()).toEqual({ refused: expect.stringContaining("the signed-in account could not be read: rate_limited") });
    expect(await refused()).toEqual({ refused: `the remote asked for a wait until ${waitKept()}` });
    expect(asks.asked).toHaveLength(1);
  });

  test("with --dry-run writes nothing, not even the lists of what is owed, and counts as the run after it does", async () => {
    mine();
    hold([ISSUE], [PULL]);
    const [rows, events] = [syncRows(), eventCount()];
    const asks = remote([ISSUE], [PULL]);
    expect(await run(asks, { dryRun: true })).toMatchObject({ read: 0, requests: 1, owed: 2 });
    expect(await runBackfill(dir, dir, "pull-request-links", { dryRun: true })).toMatchObject({ owed: 1, links: { unlinked: 1 } });
    expect({ rows: syncRows(), events: eventCount() }).toEqual({ rows, events });
    expect(asks.asked).toEqual([]);
    expect(await run(asks)).toMatchObject({ read: 2, requests: 1, owed: 0 });
  });

  test("with --dry-run of a repo the record does not hold yet owes nothing and makes no row", async () => {
    mine();
    const events = eventCount();
    expect(await run(remote([], []), { dryRun: true })).toMatchObject({ owed: 0, left: 0 });
    expect({ rows: syncRows(), events: eventCount() }).toEqual({ rows: [], events });
  });

  test("asks nothing while the remote's wait lasts", async () => {
    mine();
    hold([ISSUE], []);
    withStore((store) => store.mirror.claim(REMOTE, ["issues"], "x", "2026-01-01T00:00:00Z", "2025-01-01T00:00:00Z", false));
    withStore((store) => store.mirror.putSyncRow({ ...store.mirror.syncRows(REMOTE)[0]!, waitUntil: "2999-01-01T00:00:00Z" }));
    const asks = remote([ISSUE], []);
    expect(await runBackfill(dir, dir, KIND, { askFor: () => asks.ask })).toEqual({ refused: "the remote asked for a wait until 2999-01-01T00:00:00Z" });
    expect(asks.asked).toEqual([]);
  });

  test("with no account set asks once who is signed in, and keeps it", async () => {
    set("sync", { issues: { state: "all" } });
    hold([ISSUE, issue("I2", 2, "bob")], []);
    const asks = remote([], []);
    expect(await run(asks, { dryRun: true })).toMatchObject({ owed: 2, everyAuthor: true });
    expect(await run(asks)).toMatchObject({ read: 1, left: 1, requests: 2 });
    expect(await run(asks)).toMatchObject({ read: 0, left: 1, requests: 0 });
    expect(asks.asked.map((request) => request.path)).toEqual(["user", "graphql"]);
  });

  test("works on the repo of its folder only, and refuses a folder that is in none", async () => {
    mine();
    const other = "github.com/trustmybot/web";
    set("repos", { api: { base_branch: "dev" }, web: { base_branch: "dev" } });
    for (const [name, url] of [["api", REMOTE], ["web", other]] as const) {
      mkdirSync(join(dir, name));
      spawnSync("git", ["init", "-q", join(dir, name)]);
      spawnSync("git", ["-C", join(dir, name), "remote", "add", "origin", `https://${url}.git`]);
    }
    withStore((store) => {
      new Folder(store, "api").fold(changes({ milestones: [], pullRequests: [], comments: [], issues: [toIssue(ISSUE, REMOTE)] }));
      new Folder(store, "web").fold(changes({ milestones: [], pullRequests: [], comments: [], issues: [toIssue(issue("W1", 1, "ann", other), other)] }));
    });
    const asks = remote([], []);
    expect(await run(asks, {}, join(dir, "api"))).toMatchObject({ remote: REMOTE, read: 1, left: 0, owed: 0 });
    expect(asks.asked.map((request) => request.graphql!.variables.ids)).toEqual([[ISSUE.node_id]]);
    expect(await listBackfills(dir, join(dir, "web"))).toMatchObject([{ kind: KIND, owed: 1, requests: 1 }, { kind: "pull-request-links", owed: 0 }, { kind: "change-accounts", owed: 0 }]);
    expect(await runBackfill(dir, dir, KIND, { askFor: () => asks.ask })).toEqual({ refused: expect.stringContaining("in no repo tmb works in") });
  });
});

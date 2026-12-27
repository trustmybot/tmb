// The backfills: a poll only counts what each kind owes, and a run reads it for one repo and the user's own items,
// once each. The first kind, github-fields, reads what only the batched ask gives of items held from before. No network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LIST_FIELDS_ROW } from "../../../src/syncer/backfill.ts";
import { detailsQuery, toIssue, toPullRequest } from "../../../src/syncer/github.ts";
import { type Answer, type BackfillOptions, type BackfillOutcome, Folder, GITHUB_FIELDS_ROW, listBackfills, type RemoteComment, type Request, runBackfill, syncProject } from "../../../src/syncer/index.ts";
import { writeOldPublishedRecord } from "../../lib/old-publish.ts";
import { syncRowOf } from "../../lib/record.ts";
import { batchedAsks, changes, dir, emptySyncRow, eventCount, graphqlStandIn, item, queryRecord, recordedAsk, REMOTE, set, setUpEachTest, withStore } from "../../lib/sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

type Raw = Record<string, any>;
const KIND = "github-fields";
const SAVED = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "details-fields.json"), "utf8")) as { issue: Raw; pull_request: Raw };
const THREAD_COMMENT: string = SAVED.pull_request.reviewThreads.nodes[0].comments.nodes[0].id;

const list = (items: Raw[]): Answer => ({ sent: true, status: 200, headers: {}, body: JSON.stringify(items) });
const limited: Answer = { sent: true, status: 429, headers: { "retry-after": "3600" }, body: "{}" };

/** A closed issue and a merged pull request as the lists give them. */
const issue = (id: string, number: number, login = "ann", remote = REMOTE): Raw => ({ node_id: id, number, html_url: `https://${remote}/issues/${number}`, title: "t", body: "", state: "closed", user: { login }, author_association: "MEMBER", locked: false, labels: [], assignees: [], created_at: "2026-12-20T00:00:00Z", updated_at: "2026-12-21T00:00:00Z", closed_at: "2026-12-21T00:00:00Z" });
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
    expect(await listBackfills(dir, join(dir, "web"))).toMatchObject([{ kind: KIND, owed: 1, requests: 1 }, { kind: "pull-request-links", owed: 0 }, { kind: "change-accounts", owed: 0 }, { kind: "list-fields", owed: 0 }]);
    expect(await runBackfill(dir, dir, KIND, { askFor: () => asks.ask })).toEqual({ refused: expect.stringContaining("in no repo tmb works in") });
  });
});

describe("list-fields", () => {
  const SYNCER = { kind: "tmb", source: "syncer" } as const;
  const AT = "2026-12-01T00:00:00Z";
  const OPENED = "2026-10-31T00:00:00Z";
  /** Holds an issue as a record from before version 52 did: with the columns of then alone, when the remote says it was opened among them, and its author named by its first event only. */
  const oldIssue = (remoteId: string, number: number, login: string | null = "ann"): void =>
    withStore((store) => void store.mirror.createMirrored(login === null ? SYNCER : { ...SYNCER, remote: login }, "issue", { title: "t", body: "words", state: "closed", remote: REMOTE, remote_id: remoteId, remote_url: `https://${REMOTE}/issues/${number}`, remote_updated_at: AT, remote_created_at: OPENED }));
  /** Holds an issue as an older tmb that published it itself did: made here, and naming no account in its row nor in its first event. */
  const publishedIssue = (): void =>
    withStore((store) => {
      const { issueId } = writeOldPublishedRecord({ store, path: join(dir, ".tmb", "trajectory.db") });
      store.mirror.updateMirrored(SYNCER, "issue", issueId, { title: "Changed there since", remote_updated_at: AT, remote_created_at: OPENED });
    });
  /** Holds a merged pull request the same way: with when the remote says it was opened, kept since before; the version 52 step copied its title and branches from its events, and no fold since read it, so it holds no description and no lock. */
  const oldPull = (remoteId: string, number: number, login = "ann"): void =>
    withStore((store) => void store.mirror.createMirrored({ ...SYNCER, remote: login }, "pull_request", { repo_id: store.mirror.repoId(SYNCER, "."), url: `https://${REMOTE}/pull/${number}`, state: "merged", draft: false, head_commit: "abc1234", author: login, remote: REMOTE, remote_id: remoteId, remote_updated_at: AT, number, remote_created_at: OPENED, title: "As its events left it", base_branch: "main", head_branch: "feat/old" }));
  /** The batched ask's nodes, as GitHub's GraphQL gives the fields of a list. */
  const issueNode = (more: Raw = {}): Raw => ({ state: "CLOSED", author: { login: "ann" }, authorAssociation: "MEMBER", createdAt: "2026-11-01T00:00:00Z", closedAt: "2026-11-02T00:00:00Z", locked: true, activeLockReason: "TOO_HEATED", reactionGroups: [{ content: "THUMBS_UP", reactors: { totalCount: 2 } }, { content: "HEART", reactors: { totalCount: 0 } }], subIssuesSummary: { total: 3, completed: 1 }, ...more });
  const pullNode = (more: Raw = {}): Raw => ({
    state: "MERGED", reviewDecision: null, closingIssuesReferences: { nodes: [] },
    title: "Keep the description", body: "What it does.", author: { login: "ann" }, authorAssociation: "OWNER", createdAt: "2026-11-01T00:00:00Z", closedAt: "2026-11-03T00:00:00Z", mergedAt: "2026-11-03T00:00:00Z",
    mergeCommit: { oid: "fedcba9" }, baseRefName: "dev", headRefName: "feat/x", locked: false, activeLockReason: null, autoMergeRequest: null,
    reviewRequests: { totalCount: 2, nodes: [{ requestedReviewer: { __typename: "User", login: "bob" } }, { requestedReviewer: { __typename: "Team", slug: "core" } }] },
    ...more,
  });
  const stand = (nodes: Record<string, Raw>): Remote => remote([], [], graphqlStandIn(nodes));
  const fill = async ({ ask }: Remote, options: BackfillOptions = {}): Promise<BackfillOutcome> => {
    const outcome = await runBackfill(dir, dir, "list-fields", { askFor: () => ask, ...options });
    if ("refused" in outcome) throw new Error(outcome.refused);
    return outcome;
  };
  const owes = async (): Promise<number> => ((await listBackfills(dir, dir)) as { kind: string; owed: number }[]).find(({ kind }) => kind === "list-fields")!.owed;

  test("stores the description and each list field a pull request and an issue held from before lack, in one request for the list's fields alone", async () => {
    mine();
    oldIssue("I1", 1);
    oldPull("P1", 2);
    const asks = stand({ I1: issueNode(), P1: pullNode() });
    expect(await fill(asks)).toEqual({ remote: REMOTE, read: 2, requests: 1, left: 0, owed: 0, everyAuthor: false, stopped: null });
    const filled = held();
    expect(filled.pulls).toMatchObject([{ title: "As its events left it", body: "What it does.", base_branch: "main", head_branch: "feat/old", author: "ann", author_association: "OWNER", remote_created_at: OPENED, remote_closed_at: "2026-11-03T00:00:00Z", remote_merged_at: "2026-11-03T00:00:00Z", merge_commit: "fedcba9", auto_merge: null, locked: 0, lock_reason: null, requested_reviewers: '["bob"]', requested_teams: '["core"]', state: "merged", head_commit: "abc1234", remote_updated_at: AT, commit_count: null, closes_read: null }]);
    expect(filled.issues).toMatchObject([{ title: "t", body: "words", remote_author: "ann", author_association: "MEMBER", remote_created_at: OPENED, remote_closed_at: "2026-11-02T00:00:00Z", locked: 1, lock_reason: "too heated", reactions: '{"+1":2}', sub_issues: '{"total":3,"completed":1}', remote_updated_at: AT, pinned: null }]);
    const { query } = asks.asked[0]!.graphql!;
    expect(query).toContain("baseRefName");
    expect(query).toContain("subIssuesSummary");
    for (const left of ["isPinned", "reviewThreads", "additions", "projectItems", "timeline:"]) expect(query).not.toContain(left);
    withStore((store) => store.rebuildProjections());
    expect(held()).toEqual(filled);
  });

  test("lists a pull request that holds its title and branches, no description and no lock, and gives it its description", async () => {
    mine();
    oldPull("P1", 2);
    expect(held().pulls).toMatchObject([{ title: "As its events left it", base_branch: "main", head_branch: "feat/old", body: null, locked: null, remote_created_at: OPENED }]);
    expect(await owes()).toBe(1);
    const asks = stand({ P1: pullNode() });
    expect(await fill(asks)).toMatchObject({ read: 1, requests: 1, left: 0, owed: 0 });
    expect(asks.asked.map((request) => request.graphql!.variables.ids)).toEqual([["P1"]]);
    expect(held().pulls).toMatchObject([{ title: "As its events left it", body: "What it does.", author_association: "OWNER", remote_created_at: OPENED, remote_closed_at: "2026-11-03T00:00:00Z", remote_merged_at: "2026-11-03T00:00:00Z", merge_commit: "fedcba9", locked: 0, requested_reviewers: '["bob"]', requested_teams: '["core"]' }]);
    expect(withStore((store) => store.mirror.listFieldsLacking(store.findRepo(".")!))).toEqual([]);
  });

  test("run again asks the remote nothing and changes nothing, also for a pull request whose description is empty", async () => {
    mine();
    oldPull("P1", 2);
    // One a fold stored since the record kept the fields: its empty description is held as none, and its lock says it was read.
    hold([], [pull("P9", 9)]);
    expect(held().pulls).toMatchObject([{ title: "As its events left it", body: null, locked: null }, { title: "t", body: null, locked: 0 }]);
    expect(await owes()).toBe(1);
    const asks = stand({ P1: pullNode({ body: "" }), P9: pullNode({ body: "late" }) });
    expect(await fill(asks)).toMatchObject({ read: 1, requests: 1, owed: 0 });
    expect(asks.asked.map((request) => request.graphql!.variables.ids)).toEqual([["P1"]]);
    // The empty description stays none; the lock read with it is what tells the row apart from then on.
    expect(held().pulls).toMatchObject([{ body: null, locked: 0 }, { title: "t", body: null, locked: 0 }]);
    expect(withStore((store) => store.mirror.listFieldsLacking(store.findRepo(".")!))).toEqual([]);
    const [events, rows] = [eventCount(), syncRows()];
    expect(await fill(asks)).toEqual({ remote: REMOTE, read: 0, requests: 0, left: 0, owed: 0, everyAuthor: false, stopped: null });
    expect(asks.asked).toHaveLength(1);
    expect({ events: eventCount(), rows: syncRows() }).toEqual({ events, rows });
  });

  test("changes no value the row holds, and takes an item the remote no longer gives or gives nothing of as answered", async () => {
    mine();
    oldIssue("I1", 1);
    oldIssue("GONE", 3);
    oldPull("P1", 2);
    withStore((store) => store.mirror.updateMirrored(SYNCER, "pull_request", held().pulls[0]!.id as string, { head_branch: "held" }));
    const asks = stand({ I1: { state: "CLOSED" }, P1: pullNode({ headRefName: "renamed", reviewRequests: { totalCount: 1, nodes: [{ requestedReviewer: { __typename: "Bot" } }] } }) });
    expect(await fill(asks)).toMatchObject({ read: 3, requests: 1, owed: 0 });
    expect(held()).toMatchObject({ pulls: [{ head_branch: "held", title: "As its events left it", body: "What it does.", requested_reviewers: null, requested_teams: null }], issues: [{ author_association: null }, { author_association: null }] });
    expect(await fill(asks)).toMatchObject({ read: 0, requests: 0, owed: 0 });
    expect(asks.asked).toHaveLength(1);
  });

  test("an issue tmb published itself is the user's in each kind, whichever account GitHub names for it then", async () => {
    mine();
    publishedIssue();
    const asks = stand({ I1: issueNode({ author: { login: "tmb-bot" } }) });
    const owes = async () => ((await listBackfills(dir, dir)) as { kind: string; owed: number }[]).filter(({ owed }) => owed > 0).map(({ kind }) => kind);
    expect(await owes()).toEqual([KIND, "change-accounts", "list-fields"]);
    expect(await fill(asks)).toMatchObject({ read: 1, left: 0, owed: 0 });
    expect(held().issues).toMatchObject([{ remote_author: "tmb-bot", author_association: "MEMBER" }]);
    expect(await run(asks, { dryRun: true })).toMatchObject({ owed: 1, left: 0 });
  });

  test("filling an issue's author adds nothing to what github-fields owes: it counted the issue by its first event", async () => {
    mine();
    oldIssue("I1", 1);
    oldIssue("I2", 2, "bob");
    const asks = stand({ I1: issueNode() });
    expect(await owed()).toBe(1);
    expect(await fill(asks)).toMatchObject({ read: 1 });
    expect(await owed()).toBe(1);
    expect(await run(asks)).toMatchObject({ read: 1, left: 1, owed: 0 });
  });

  test("a description already held keeps its attribution as it is, though GitHub's now ends with the account's line", async () => {
    mine();
    oldPull("P1", 2);
    oldPull("P2", 3);
    const words = "What it does.\n\nPosted by Claude via [Trust My Bot](https://trustmy.bot)";
    withStore((store) => store.mirror.updateMirrored(SYNCER, "pull_request", held().pulls[0]!.id as string, { body: "Held words" }));
    expect(await fill(stand({ P1: pullNode({ body: words }), P2: pullNode({ body: words }) }))).toMatchObject({ read: 2 });
    expect(held().pulls).toMatchObject([{ body: "Held words", decided_by: null, agent_family: null, author_association: "OWNER" }, { body: "What it does.", decided_by: "planner", agent_family: "Claude" }]);
  });

  test("covers the account's items and each author named, an old issue's by its first event, and counts the rest as left", async () => {
    mine();
    oldIssue("I1", 1);
    oldIssue("I2", 2, "bob");
    oldIssue("I3", 3, null);
    oldPull("P4", 4, "Bob");
    const asks = stand({ I1: issueNode(), I2: issueNode({ author: { login: "bob" } }), P4: pullNode({ author: { login: "Bob" }, body: "ping @ann" }) });
    expect(await fill(asks, { dryRun: true })).toMatchObject({ read: 0, requests: 1, owed: 1, left: 3 });
    expect(asks.asked).toEqual([]);
    expect(await fill(asks)).toMatchObject({ read: 1, left: 3, owed: 0 });
    expect(await fill(asks, { authors: ["BOB"] })).toMatchObject({ read: 2, left: 1, owed: 0 });
    expect(asks.asked.map((request) => request.graphql!.variables.ids)).toEqual([["I1"], ["P4", "I2"]]);
    expect(held()).toMatchObject({ issues: [{ remote_author: "ann" }, { remote_author: "bob" }, { remote_author: null }], pulls: [{ body: "ping @ann", mentioned: 1 }] });
  });

  describe("a pull request of tmb's own work held with no author", () => {
    const PLANNER = { kind: "agent", role: "planner", host: "h" } as const;
    const urlOf = (number: number): string => `https://${REMOTE}/pull/${number}`;
    /** Holds pull requests an agent recorded as it opened them, as the folds before their author was kept left them: read, with no author. */
    const ownPulls = (...numbers: number[]): void =>
      withStore((store) => {
        for (const number of numbers) {
          const feature = store.createFeature(PLANNER, { name: `feat/${number}`, baseBranch: "dev", baseCommit: "ba5e000" });
          store.updateFeature(PLANNER, feature, { state: "pr_open", prUrl: urlOf(number) });
          store.mirror.updateMirrored(SYNCER, "pull_request", store.mirror.pullRequestAt(urlOf(number))!.id, { remote: REMOTE, remote_id: `P${number}`, remote_updated_at: AT, state: "merged", locked: false, title: "t", author_association: "MEMBER" });
        }
      });
    /** The row of a project that ran the backfill before it covered the author: listed once, with nothing left to read. */
    const listedBefore = (): void => withStore((store) => store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, LIST_FIELDS_ROW), fullPassAt: AT }));
    /** A remote whose lists show no item, whose read of one alone learns nothing, and whose batched ask gives these nodes. */
    const still = (nodes: Record<string, Raw>): Remote =>
      recordedAsk([["graphql", graphqlStandIn(nodes)], ["comments", list([])], ["/issues", list([])], ["/pulls", list([])], ["/milestones", list([])]]);
    const authors = () => queryRecord("SELECT remote_id, author FROM pull_requests ORDER BY url");

    test("is owed once more after an earlier run, and filled on a run alone, whatever the login", async () => {
      mine();
      listedBefore();
      ownPulls(1, 2);
      // Answered by the earlier run and still without a value: not asked for again.
      oldIssue("GONE", 3);
      const asks = still({ P1: pullNode(), P2: pullNode({ author: { login: "tmb-bot" } }) });
      await poll(asks);
      expect(batchedAsks(asks.asked)).toEqual([]);
      expect(authors()).toEqual([{ remote_id: "P1", author: null }, { remote_id: "P2", author: null }]);
      const rows = syncRows();
      expect(await fill(asks, { dryRun: true })).toMatchObject({ owed: 2, left: 0, requests: 1 });
      expect(syncRows()).toEqual(rows);
      expect(await owes()).toBe(2);
      expect(await fill(asks)).toMatchObject({ read: 2, left: 0, owed: 0 });
      expect(authors()).toEqual([{ remote_id: "P1", author: "ann" }, { remote_id: "P2", author: "tmb-bot" }]);
      const filled = held();
      withStore((store) => store.rebuildProjections());
      expect(held()).toEqual(filled);
    });

    test("is counted by a dry run before the first poll that knows the author is read, which writes nothing", async () => {
      mine();
      listedBefore();
      ownPulls(1);
      const rows = syncRows();
      expect(await fill(stand({}), { dryRun: true })).toMatchObject({ owed: 1, requests: 1 });
      expect(syncRows()).toEqual(rows);
    });

    test("keeps the items an earlier run left to read beside it", async () => {
      mine();
      oldPull("P7", 7);
      withStore((store) => store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, LIST_FIELDS_ROW), fullPassAt: AT, resume: JSON.stringify([{ kind: "pull_request", remoteId: "P7", close: false }]) }));
      ownPulls(1);
      expect(await fill(stand({ P1: pullNode(), P7: pullNode() }))).toMatchObject({ read: 2, owed: 0 });
      expect(authors()).toEqual([{ remote_id: "P1", author: "ann" }, { remote_id: "P7", author: "ann" }]);
    });

    test("whose account GitHub no longer names is asked for once, and owed no more", async () => {
      mine();
      ownPulls(1);
      const asks = still({ P1: pullNode({ author: null }) });
      expect(await fill(asks)).toMatchObject({ read: 1, owed: 0 });
      expect(authors()).toEqual([{ remote_id: "P1", author: null }]);
      await poll(asks);
      expect(await owes()).toBe(0);
      expect(await fill(asks)).toMatchObject({ read: 0, requests: 0, owed: 0 });
      expect(batchedAsks(asks.asked)).toHaveLength(1);
    });

    test("stays the user's in each kind once its author is another login, while one the syncer made goes by its author", async () => {
      mine();
      ownPulls(1);
      oldPull("P2", 2, "tmb-bot");
      withStore((store) => {
        const [own, found] = [1, 2].map((number) => store.mirror.pullRequestAt(urlOf(number))!.id) as [string, string];
        store.mirror.updateMirrored(SYNCER, "pull_request", own, { author: "tmb-bot" });
        store.mirror.updateMirrored(SYNCER, "pull_request", found, { feature_id: store.listFeatures()[0]!.id, link_source: "tmb" });
        const repo = store.findRepo(".")!;
        for (const items of [store.mirror.detailsUnread(repo), store.mirror.listFieldsLacking(repo), store.mirror.changesUnnamed(repo, ["title"])]) {
          for (const item of items) expect(item).toMatchObject({ author: "tmb-bot", ours: item.remoteId === "P1" });
        }
      });
      const none = remote([], []);
      expect(await run(none, { dryRun: true })).toMatchObject({ owed: 1, left: 1 });
      expect(await runBackfill(dir, dir, "change-accounts", { dryRun: true })).toMatchObject({ owed: 1, left: 0 });
      expect(await runBackfill(dir, dir, "pull-request-links", { dryRun: true })).toMatchObject({ links: { tmb: 1 } });
    });
  });

  test("never runs in a poll, which only counts what it owes, and reads no pull request while their sync is off", async () => {
    mine();
    oldIssue("I1", 1);
    oldPull("P1", 2);
    const nodes = graphqlStandIn({ I1: issueNode(), P1: pullNode() });
    // The lists show neither as changed, and the poll's own ask for each learns nothing.
    const asks = recordedAsk([["graphql", nodes], ["/issues/1", list([])], ["/pulls/2", list([])], ["comments", list([])], ["/issues?", list([])], ["/pulls?", list([])], ["/milestones", list([])]]);
    await poll(asks);
    expect(batchedAsks(asks.asked)).toEqual([]);
    // What a poll's batched ask reads is as it was: the list's fields are asked for by this kind alone.
    for (const field of ["baseRefName", "authorAssociation createdAt", "subIssuesSummary", "reviewRequests", "autoMergeRequest"]) expect(detailsQuery()).not.toContain(field);
    expect(held()).toMatchObject({ issues: [{ author_association: null }], pulls: [{ body: null, locked: null }] });
    expect(JSON.parse(withStore((store) => syncRowOf(store, REMOTE, "backfills"))!.resume!).kinds["list-fields"]).toMatchObject({ owed: 2, requests: 1 });
    set("sync", { issues: { state: "all" }, pull_requests: { enabled: false } });
    expect(await fill(asks)).toMatchObject({ read: 1, owed: 0, skipped: expect.stringContaining("no pull request was read") });
    expect(held()).toMatchObject({ issues: [{ author_association: "MEMBER" }], pulls: [{ body: null, locked: null }] });
  });
});

describe("a backfill in a workspace (trustmybot/tmb#1048)", () => {
  test("goes by the settings of its folder's repo: its account's items, its sync off, its pull requests off", async () => {
    const other = "github.com/trustmybot/web";
    for (const [name, url] of [["api", REMOTE], ["web", other]] as const) {
      mkdirSync(join(dir, name));
      spawnSync("git", ["init", "-q", join(dir, name)]);
      spawnSync("git", ["-C", join(dir, name), "remote", "add", "origin", `https://${url}.git`]);
    }
    const repos = (web: Record<string, unknown>) => set("repos", { api: { base_branch: "dev" }, web: { base_branch: "dev", ...web } });
    set("account", "ann");
    set("sync", { issues: { state: "all" } });
    repos({ account: "bob" });
    withStore((store) => {
      new Folder(store, "api").fold(changes({ milestones: [], pullRequests: [], comments: [], issues: [toIssue(issue("A1", 1, "ann"), REMOTE), toIssue(issue("A2", 2, "bob"), REMOTE)] }));
      new Folder(store, "web").fold(changes({ milestones: [], pullRequests: [], comments: [], issues: [toIssue(issue("W1", 1, "ann", other), other), toIssue(issue("W2", 2, "bob", other), other)] }));
    });
    const asks = remote([], []);
    for (const [name, id] of [["api", "A1"], ["web", "W2"]] as const) {
      await run(asks, {}, join(dir, name));
      expect(asks.asked.at(-1)!.graphql!.variables.ids).toEqual([id]);
    }
    repos({ sync: { enabled: false } });
    expect(await listBackfills(dir, join(dir, "web"))).toEqual({ refused: "sync is off" });
    expect(await listBackfills(dir, join(dir, "api"))).toBeArray();
    repos({ sync: { pull_requests: { enabled: false } } });
    expect(await runBackfill(dir, join(dir, "web"), "pull-request-links", { dryRun: true })).toEqual({ refused: expect.stringContaining("pull request sync is off") });
    expect(await runBackfill(dir, join(dir, "api"), "pull-request-links", { dryRun: true })).not.toHaveProperty("refused");
  });
});

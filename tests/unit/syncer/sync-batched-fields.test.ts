// The fields only the batched ask gives, from a saved GitHub answer: an issue's pin, branches and duplicate, and a
// pull request's size, merge state, reviews and review threads, each following the remote. No network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { toDetails, toIssue, toPullRequest } from "../../../src/syncer/github.ts";
import { type Answer, type Changes, Folder, lacksProjectScope, PROJECT_SCOPE_ROW, readDetails, type RemoteComment, type RemoteDetails, type Request, syncProject } from "../../../src/syncer/index.ts";
import { takeOutsideChanges } from "../../lib/outside-changes.ts";
import { batchedAsks, changes, dir, eventCount, graphqlStandIn, issueNode, item, pullRequestNode, queryRecord, recordedAsk, REMOTE, set, setUpEachTest, withStore } from "../../lib/sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

type Raw = Record<string, any>;
const LATER = "2026-12-25T00:00:00Z";
const REPO = { host: "github.com", owner: "trustmybot", name: "tmb" };

/** The saved nodes, issue 525 and pull request 964, with the changes laid over them. The pull request, merged when it was saved, is open here, as `lists` gives it. */
function nodes(over: { issue?: Raw; pull_request?: Raw } = {}): { issue: Raw; pull_request: Raw } {
  const saved = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "details-fields.json"), "utf8")) as { issue: Raw; pull_request: Raw };
  return { issue: { ...saved.issue, ...over.issue }, pull_request: { ...saved.pull_request, state: "OPEN", ...over.pull_request } };
}
const SAVED = nodes();
const ISSUE: string = SAVED.issue.id;
const PULL: string = SAVED.pull_request.id;
/** The first comment of each saved thread. */
const THREAD_COMMENTS: string[] = SAVED.pull_request.reviewThreads.nodes.map((thread: Raw) => thread.comments.nodes[0].id);

const reviewComment = (remoteId: string): RemoteComment => ({ ...item(remoteId, `https://${REMOTE}/pull/964#discussion_${remoteId}`), body: "words", on: { kind: "pull_request", number: 964 }, review: true });

/** What the lists give of the two saved items, with the comments of `comments`. */
function lists(comments: string[] = THREAD_COMMENTS): Changes {
  const template = changes();
  return changes({
    issues: [{ ...template.issues[0]!, ...item(ISSUE, `https://${REMOTE}/issues/525`), number: 525 }],
    pullRequests: [{ ...template.pullRequests[0]!, ...item(PULL, `https://${REMOTE}/pull/964`), number: 964 }],
    comments: comments.map(reviewComment),
  });
}

const detailsOf = (raw: { issue: Raw; pull_request: Raw }): Map<string, RemoteDetails> => new Map(Object.values(raw).map((node) => [node.id as string, toDetails(node)!]));
const fold = (raw = nodes(), answer = lists()) => withStore((store) => new Folder(store, ".").fold(answer, detailsOf(raw)));

const reviews = (): Raw[] => queryRecord("SELECT * FROM pull_request_reviews ORDER BY id");
const comment = (remoteId: string): Raw => withStore((store) => store.mirror.findMirrored("comment", remoteId)!);
const rows = () => withStore((store) => ({ issue: store.mirror.findMirrored("issue", ISSUE)! as Raw, pull_request: store.mirror.findMirrored("pull_request", PULL)! as Raw, comments: queryRecord("SELECT * FROM comments ORDER BY id"), reviews: reviews() }));

const review = (id: string, over: Raw = {}): Raw => ({ id, state: "APPROVED", body: "", author: { login: "ann" }, authorAssociation: "MEMBER", commit: { oid: "c1" }, submittedAt: LATER, url: `https://${REMOTE}/pull/964#pullrequestreview-${id}`, ...over });
const thread = (commentId: string, over: Raw = {}): Raw => ({ isResolved: false, isOutdated: false, resolvedBy: null, comments: { totalCount: 1, nodes: [{ id: commentId, isMinimized: false, minimizedReason: null }] }, ...over });
const listOf = (all: Raw[], totalCount = all.length): Raw => ({ totalCount, nodes: all });

const CHANGED = {
  issue: { isPinned: false, linkedBranches: { nodes: [{ ref: { name: "feat/x" } }, { ref: null }] } },
  pull_request: {
    commits: { totalCount: 4, nodes: [] },
    additions: 1,
    deletions: 2,
    changedFiles: 3,
    mergeable: "CONFLICTING",
    mergeStateStatus: "DIRTY",
    isInMergeQueue: true,
    mergeQueueEntry: { position: 2 },
    reactionGroups: [{ content: "THUMBS_UP", reactors: { totalCount: 2 } }, { content: "HEART", reactors: { totalCount: 1 } }, { content: "EYES", reactors: { totalCount: 0 } }],
  },
};

describe("the fields of a saved batched answer", () => {
  const KEPT = {
    issue: { pinned: 1, linked_branches: "[]" },
    pull_request: { commit_count: 3, additions: 182, deletions: 24, changed_files: 6, mergeable: "unknown", merge_state: "unknown", in_merge_queue: 0, merge_queue_position: null, reactions: "{}", reviews_cut: 0, review_threads_cut: 0 },
  };

  test("are kept, a second fold writes no event, and a rebuild gives the same rows", () => {
    fold();
    const held = rows();
    expect(held).toMatchObject(KEPT);
    expect(held.reviews).toMatchObject([{ pull_request_id: held.pull_request.id, remote_id: "PRR_kwDOVzoTK88AAAABgrGMLQ", state: "commented", body: "", remote_author: "github-advanced-security", author_association: "NONE", commit_sha: "7d93e1b3a38db6c5848cabae2c8e78e34b68f0b4", submitted_at: "2026-12-23T22:06:04Z", url: `https://${REMOTE}/pull/964#pullrequestreview-6487641133`, remote_gone_at: null }]);
    expect(held.comments.map((row) => [row.thread_resolved, row.thread_resolved_by, row.thread_outdated, row.minimized, row.minimized_reason])).toEqual(Array(3).fill([1, "github-advanced-security[bot]", 0, 0, null]));
    const events = eventCount();
    expect(fold()).toEqual({ created: 0, updated: 0, skipped: 0 });
    expect(eventCount()).toBe(events);
    withStore((store) => store.rebuildProjections());
    expect(rows()).toEqual(held);
  });

  test("follow a change of each on the remote, by one event an item, and go back with it", () => {
    fold();
    const events = eventCount();
    expect(fold(nodes(CHANGED)).updated).toBe(2);
    expect(eventCount()).toBe(events + 2);
    const held = rows();
    expect(held).toMatchObject({
      issue: { pinned: 0, linked_branches: '["feat/x"]' },
      pull_request: { commit_count: 4, additions: 1, deletions: 2, changed_files: 3, mergeable: "conflicting", merge_state: "dirty", in_merge_queue: 1, merge_queue_position: 2, reactions: '{"+1":2,"heart":1}' },
    });
    withStore((store) => store.rebuildProjections());
    expect(rows()).toEqual(held);
    fold();
    expect(rows()).toMatchObject(KEPT);
  });

  describe("a pull request in the merge queue that ends between the list's read and the ask", () => {
    const inQueue = { isInMergeQueue: true, mergeQueueEntry: { position: 1 } };
    const outOfQueue = { isInMergeQueue: false, mergeQueueEntry: null };
    const place = () => withStore((store) => { const row = store.mirror.findMirrored("pull_request", PULL)!; return [row.state, row.in_merge_queue, row.merge_queue_position]; });
    const told = () => withStore((store) => takeOutsideChanges(store));
    const listed = (state: "open" | "closed" | "merged", remoteUpdatedAt: string): Changes => {
      const answer = lists([]);
      return { ...answer, pullRequests: [{ ...answer.pullRequests[0]!, state, remoteUpdatedAt }] };
    };
    /** The pull request of tmb's own work, held open and in the queue, with nothing left to tell. */
    function held(): void {
      fold(nodes({ pull_request: { state: "OPEN", ...inQueue } }), listed("open", LATER));
      withStore((store) => store.mirror.updateMirrored({ kind: "tmb", source: "syncer" }, "pull_request", String(store.mirror.findMirrored("pull_request", PULL)!.id), { link_source: "tmb" }));
      told();
      expect(place()).toEqual(["open", 1, 1]);
    }

    test.each([["merged", "MERGED"], ["closed", "CLOSED"]] as const)("is never told as having left the queue when it %s, and leaves it with the fold that records that", (state, raw) => {
      held();
      const ended = nodes({ pull_request: { state: raw, ...outOfQueue } });
      fold(ended, listed("open", "2026-12-25T00:01:00Z"));
      expect(place()).toEqual(["open", 1, 1]);
      expect(told()).not.toContain("left the merge queue");
      fold(ended, listed(state, "2026-12-25T00:02:00Z"));
      expect(place()).toEqual([state, 0, null]);
      expect(told()).not.toContain("left the merge queue");
    });

    test("one still open there is told as having left it", () => {
      held();
      fold(nodes({ pull_request: { state: "OPEN", ...outOfQueue } }), listed("open", "2026-12-25T00:01:00Z"));
      expect(place()).toEqual(["open", 0, null]);
      expect(told()).toContain("left the merge queue without merging");
    });
  });

  test("an item new in the lists gets them from the ask after the fold", () => {
    withStore((store) => {
      const folder = new Folder(store, ".");
      folder.fold(lists());
      folder.settle([{ kind: "issue", remoteId: ISSUE, close: false }, { kind: "pull_request", remoteId: PULL, close: false }], detailsOf(nodes()));
    });
    expect(rows()).toMatchObject(KEPT);
    expect(reviews()).toHaveLength(1);
    expect(comment(THREAD_COMMENTS[0]!)).toMatchObject({ thread_resolved: 1 });
  });

  test("one the answer leaves out keeps what the row holds", () => {
    fold();
    const held = rows();
    const bare = { issue: { id: ISSUE, ...issueNode(null) }, pull_request: { id: PULL, ...pullRequestNode({ state: "MERGED", closes: [943], checks: "SUCCESS" }) } };
    expect(fold(bare).updated).toBe(0);
    expect(rows()).toEqual(held);
  });
});

describe("the reviews of a pull request", () => {
  test("one that asks for changes is a row with its state and text, made in its author's name, and follows a dismissal", () => {
    fold(nodes({ pull_request: { reviews: listOf([review("R1", { state: "CHANGES_REQUESTED", body: "Rename it." })]) } }));
    const [row] = reviews();
    expect(row).toMatchObject({ remote_id: "R1", state: "changes_requested", body: "Rename it.", remote_author: "ann", author_association: "MEMBER", commit_sha: "c1" });
    fold(nodes({ pull_request: { reviews: listOf([review("R1", { state: "DISMISSED", body: "Rename it." })]) } }));
    expect(reviews()).toMatchObject([{ id: row!.id, state: "dismissed" }]);
    withStore((store) => {
      const [created, updated] = store.history(row!.id);
      expect(created!.actor).toEqual({ kind: "tmb", source: "syncer", remote: "ann" });
      expect(updated!.data).toEqual({ state: "dismissed" });
    });
  });

  test("one the remote no longer gives is marked gone, but not when the list was cut", () => {
    const answered = (list: Raw) => fold(nodes({ pull_request: { reviews: list } }));
    answered(listOf([review("R1", { state: "PENDING", submittedAt: null }), review("R2")]));
    answered(listOf([review("R2")], 51));
    expect(rows().pull_request.reviews_cut).toBe(1);
    expect(reviews().map((row) => row.remote_gone_at)).toEqual([null, null]);
    answered(listOf([review("R2")]));
    expect(rows().pull_request.reviews_cut).toBe(0);
    expect(reviews()).toMatchObject([{ remote_id: "R1", state: "pending", submitted_at: null, remote_gone_at: expect.any(String) }, { remote_id: "R2", remote_gone_at: null }]);
    const events = eventCount();
    answered(listOf([review("R2")]));
    expect(eventCount()).toBe(events);
  });
});

describe("the commits of a pull request", () => {
  const oids = (count: number, prefix = "c"): string[] => Array.from({ length: count }, (_, index) => `${prefix}${index}`);
  const listed = (all: string[], totalCount?: number) => nodes({ pull_request: { commitIds: listOf(all.map((oid) => ({ commit: { oid } })), totalCount) } });
  const commits = () => queryRecord("SELECT * FROM pull_request_commits ORDER BY pull_request_id, position");
  const kept = () => commits().map((row) => row.commit_sha);
  const cut = () => rows().pull_request.commits_cut;

  test("are kept in the remote's order, a rebuild gives the same rows, and the same list again writes nothing", () => {
    fold();
    const held = commits();
    const pull_request_id = rows().pull_request.id;
    expect(held).toEqual(["a".repeat(40), "b".repeat(40), "7d93e1b3a38db6c5848cabae2c8e78e34b68f0b4"].map((commit_sha, index) => ({ pull_request_id, position: index + 1, commit_sha })));
    expect(cut()).toBe(0);
    withStore((store) => store.rebuildProjections());
    expect(commits()).toEqual(held);
    const events = eventCount();
    fold();
    expect(eventCount()).toBe(events);
  });

  test("a force-push replaces the list by one event, and a rebuild gives the new one", () => {
    fold(listed(oids(3)));
    const events = eventCount();
    fold(listed(["c0", "z1"]));
    expect(eventCount()).toBe(events + 1);
    expect(kept()).toEqual(["c0", "z1"]);
    fold(listed(["z1", "c0"]));
    expect(kept()).toEqual(["z1", "c0"]);
    withStore((store) => store.rebuildProjections());
    expect(kept()).toEqual(["z1", "c0"]);
  });

  test("100 are the whole list, one more marks it cut, and an empty list is read", () => {
    fold(listed(oids(100)));
    expect([kept().length, cut()]).toEqual([100, 0]);
    fold(listed(oids(100), 101));
    expect([kept().length, cut()]).toEqual([100, 1]);
    fold(listed([]));
    expect([kept().length, cut()]).toEqual([0, 0]);
  });

  test("an answer with no list leaves what is held, or leaves it unread", () => {
    const without = nodes({ pull_request: { commitIds: undefined } });
    fold(without);
    expect([kept(), cut()]).toEqual([[], null]);
    fold(listed(["c0"]));
    fold(without);
    expect([kept(), cut()]).toEqual([["c0"], 0]);
  });
});

describe("the threads of a pull request's review comments", () => {
  const [first, second] = THREAD_COMMENTS as [string, string];
  const threads = (all: Raw[], totalCount?: number) => nodes({ pull_request: { reviewThreads: listOf(all, totalCount) } });

  test("a resolved, an outdated and a hidden one mark their held comments, replies too, and a reopened one clears it", () => {
    const hidden = { totalCount: 2, nodes: [{ id: first, isMinimized: false, minimizedReason: null }, { id: second, isMinimized: true, minimizedReason: "OUTDATED" }] };
    fold(threads([thread(first, { isResolved: true, resolvedBy: { login: "ann" }, isOutdated: true, comments: hidden }), thread("NOT_HELD")]));
    expect(comment(first)).toMatchObject({ thread_resolved: 1, thread_resolved_by: "ann", thread_outdated: 1, minimized: 0 });
    expect(comment(second)).toMatchObject({ thread_resolved: 1, thread_outdated: 1, minimized: 1, minimized_reason: "outdated" });
    fold(threads([thread(first), thread(second)]));
    for (const id of [first, second]) expect(comment(id)).toMatchObject({ thread_resolved: 0, thread_resolved_by: null, thread_outdated: 0, minimized: 0, minimized_reason: null });
  });

  test("a later read of the comment's own list keeps its marks", () => {
    fold(threads([thread(first, { isResolved: true })]));
    withStore((store) => new Folder(store, ".").fold(changes({ issues: [], pullRequests: [], comments: [{ ...reviewComment(first), body: "edited", remoteUpdatedAt: LATER }] })));
    expect(comment(first)).toMatchObject({ body: "edited", thread_resolved: 1, minimized: 0 });
  });

  test("a comment folded after its thread was read, as one owed, gets the marks in its first event", () => {
    withStore((store) => {
      const folder = new Folder(store, ".");
      folder.fold(lists([]));
      folder.settle([{ kind: "pull_request", remoteId: PULL, close: false }], detailsOf(threads([thread(first, { isResolved: true })])));
      folder.fold(changes({ issues: [], pullRequests: [], comments: [reviewComment(first)] }));
      const held = store.mirror.findMirrored("comment", first)!;
      expect(held).toMatchObject({ thread_resolved: 1 });
      expect(store.history(held.id)).toHaveLength(1);
    });
  });

  test("more threads, or more comments in one, than a page are marked cut, and what was read is kept", () => {
    fold(threads([thread(first, { isResolved: true })], 31));
    expect(rows().pull_request.review_threads_cut).toBe(1);
    expect(comment(first)).toMatchObject({ thread_resolved: 1 });
    fold(threads([thread(first)]));
    expect(rows().pull_request.review_threads_cut).toBe(0);
    fold(threads([thread(first, { comments: { totalCount: 21, nodes: [{ id: first, isMinimized: false, minimizedReason: null }] } })]));
    expect(rows().pull_request.review_threads_cut).toBe(1);
  });
});

test("a hidden issue comment keeps the reason its list gives", () => {
  const plain = changes({ pullRequests: [] });
  const hide = (minimizedReason: string | null) => withStore((store) => new Folder(store, ".").fold({ ...plain, comments: plain.comments.map((one) => ({ ...one, minimized: minimizedReason === null ? null : true, minimizedReason })) }));
  const id = plain.comments[0]!.remoteId;
  hide("spam");
  expect(comment(id)).toMatchObject({ minimized: 1, minimized_reason: "spam" });
  hide(null);
  expect(comment(id)).toMatchObject({ minimized: null, minimized_reason: null });
});

describe("the labels of a repo", () => {
  const label = (name: string, over: Raw = {}): Raw => ({ id: 7, node_id: `LA_${name}`, url: `https://api.github.com/repos/trustmybot/tmb/labels/${name}`, name, color: "d73a4a", default: false, description: `What ${name} means.`, ...over });
  const rawItem = (node: Raw, kind: "issues" | "pull", labels: Raw[]): Raw => ({ node_id: node.id, number: kind === "issues" ? 525 : 964, html_url: `https://${REMOTE}/${kind}/${kind === "issues" ? 525 : 964}`, title: "t", body: "", state: "open", user: { login: "ann" }, labels, assignees: [], created_at: "2026-12-20T00:00:00Z", updated_at: "2026-12-21T00:00:00Z" });
  /** What the lists give of the saved issue and pull request with these labels. */
  const labelled = (issue: Raw[], pull: Raw[] = []): Changes => changes({ issues: [toIssue(rawItem(SAVED.issue, "issues", issue), REMOTE)], pullRequests: [toPullRequest(rawItem(SAVED.pull_request, "pull", pull), REMOTE)], comments: [] });
  const labels = (): Raw[] => queryRecord("SELECT * FROM labels ORDER BY name");
  const said = () => labels().map((row) => [row.name, row.color, row.description]);

  /** Polls a remote whose one issue has `given`; returns the addresses asked, a batched ask by its query. */
  async function poll(given: Raw[]): Promise<string[]> {
    const list = (items: Raw[]): Answer => ({ sent: true, status: 200, headers: {}, body: JSON.stringify(items) });
    const { ask, asked } = recordedAsk([
      ["graphql", graphqlStandIn({ [ISSUE]: SAVED.issue })],
      ["comments", list([])],
      ["/issues?", list([rawItem(SAVED.issue, "issues", given)])],
      ["/pulls?", list([])],
      ["/milestones", list([])],
    ]);
    const [outcome] = await syncProject(dir, { askFor: () => ask, force: true });
    expect(outcome).toMatchObject({ ok: true });
    return asked.map((request) => `${request.path} ${request.graphql?.query ?? ""}`);
  }

  test("a synced issue with two leaves two rows, sends only the requests the sync always sends, and a rebuild gives the same rows", async () => {
    const bug = label("bug");
    const plain = label("theme/x", { color: "0e8a16", description: null });
    const asked = await poll([bug, plain]);
    const held = labels();
    expect(held).toMatchObject([
      { name: "bug", color: "d73a4a", description: "What bug means.", remote_id: "LA_bug", remote_updated_at: null, remote_gone_at: null },
      { name: "theme/x", color: "0e8a16", description: null, remote_id: "LA_theme/x" },
    ]);
    const issue = rows().issue;
    expect(held.map((row) => [row.repo_id, row.remote])).toEqual(Array(2).fill([issue.repo_id, queryRecord("SELECT id FROM remotes")[0]!.id]));
    expect(issue.labels).toBe('["bug","theme/x"]');
    withStore((store) => store.rebuildProjections());
    expect(labels()).toEqual(held);
    // The five lists and the one batched ask, which does not ask for labels.
    expect(asked.map((one) => /^graphql query\(\$ids|(?<=\/tmb\/)[a-z/]+(?=\?)/.exec(one)?.[0])).toEqual(["issues", "issues/comments", "pulls/comments", "pulls", "milestones", "graphql query($ids"]);
    expect(asked.at(-1)).not.toContain("labels");
  });

  test("one on an issue and a pull request is one row, the same answer again writes nothing, and the name lists stay lists of names", () => {
    fold(nodes(), labelled([label("bug")], [label("bug"), label("ui")]));
    expect(labels().map((row) => row.name)).toEqual(["bug", "ui"]);
    expect(rows()).toMatchObject({ issue: { labels: '["bug"]' }, pull_request: { labels: '["bug","ui"]' } });
    const events = eventCount();
    fold(nodes(), labelled([label("bug")], [label("bug"), label("ui")]));
    expect(eventCount()).toBe(events);
  });

  test("a new colour or description changes its row by one event, though the item did not change", () => {
    fold(nodes(), labelled([label("bug")]));
    const [first] = labels();
    const events = eventCount();
    fold(nodes(), labelled([label("bug", { color: "ffffff", description: "" })]));
    expect(eventCount()).toBe(events + 1);
    expect(labels()).toMatchObject([{ id: first!.id, color: "ffffff", description: null }]);
    withStore((store) => expect(store.history(first!.id).at(-1)!.data).toEqual({ color: "ffffff", description: null }));
  });

  test("a rename on the remote is a new row, and the old one stays and is not marked gone", () => {
    fold(nodes(), labelled([label("bug")]));
    fold(nodes(), labelled([label("defect", { node_id: "LA_bug" })]));
    expect(labels()).toMatchObject([{ name: "bug", remote_id: "LA_bug", remote_gone_at: null }, { name: "defect", remote_id: "LA_bug" }]);
  });

  test("an answer that names a label with no colour writes no row", () => {
    fold(nodes(), labelled([{ name: "bug" }]));
    expect(rows().issue.labels).toBe('["bug"]');
    expect(said()).toEqual([]);
  });

  test("with the read of the repo's own label list off, an item's labels still come in", async () => {
    set("sync", { labels: { enabled: false } });
    await poll([label("bug")]);
    expect(rows().issue.labels).toBe('["bug"]');
    expect(said()).toEqual([["bug", "d73a4a", "What bug means."]]);
  });

  test("the labels of an issue moved to another repository under a new id are not taken as this repo's", () => {
    fold(nodes(), labelled([label("bug")]));
    const moved = toIssue({ ...rawItem(SAVED.issue, "issues", [label("bug", { color: "000000" })]), node_id: "I_new", html_url: "https://github.com/other/repo/issues/3" }, "github.com/other/repo");
    withStore((store) => new Folder(store, ".").replaced("issue", store.mirror.findMirrored("issue", ISSUE)!.id, moved, LATER));
    expect(said()).toEqual([["bug", "d73a4a", "What bug means."]]);
  });
});

describe("the requests", () => {
  const list = (items: Raw[]): Answer => ({ sent: true, status: 200, headers: {}, body: JSON.stringify(items) });
  const raw = (node: Raw, kind: "issues" | "pull", number: number): Raw => ({ node_id: node.id, number, html_url: `https://${REMOTE}/${kind}/${number}`, title: "t", body: "", state: "open", user: { login: "ann" }, labels: [], assignees: [], created_at: "2026-12-20T00:00:00Z", updated_at: "2026-12-21T00:00:00Z" });

  test("a pull request with more reviews and threads than a page is asked for once, in one batched ask with the issue", async () => {
    set("sync", { issues: { state: "all" } });
    const answer = nodes({ pull_request: { state: "OPEN", reviews: listOf([review("R1")], 80), reviewThreads: listOf([thread("C1")], 90), commitIds: listOf([{ commit: { oid: "c1" } }], 250) } });
    const { ask, asked } = recordedAsk([
      ["graphql", graphqlStandIn({ [ISSUE]: answer.issue, [PULL]: answer.pull_request })],
      ["comments", list([])],
      ["/issues?", list([raw(answer.issue, "issues", 525)])],
      ["/pulls?", list([raw(answer.pull_request, "pull", 964)])],
      ["/milestones", list([])],
    ]);
    const [outcome] = await syncProject(dir, { askFor: () => ask, force: true });
    expect(outcome).toMatchObject({ ok: true });
    expect(batchedAsks(asked)).toHaveLength(1);
    expect(batchedAsks(asked)[0]!.graphql!.query).toContain("commitIds: commits(first: 100)");
    expect(queryRecord("SELECT commit_sha FROM pull_request_commits")).toEqual([{ commit_sha: "c1" }]);
    expect(rows()).toMatchObject({ issue: { pinned: 1 }, pull_request: { reviews_cut: 1, review_threads_cut: 1, commits_cut: 1 }, reviews: [{ remote_id: "R1" }] });
  });

  /** A server whose schema lacks `lacking`, as `Type.field`: it rejects a query that asks one, naming each. */
  function olderServer(lacking: string[], asks: Record<string, RegExp>) {
    const asked: string[] = [];
    const stand = graphqlStandIn({ [ISSUE]: SAVED.issue, [PULL]: SAVED.pull_request });
    const ask = async (request: Request): Promise<Answer> => {
      const text = request.graphql!.query;
      asked.push(text);
      const errors = lacking.filter((one) => asks[one]!.test(text)).map((one) => ({ message: `Field '${one.split(".")[1]}' doesn't exist on type '${one.split(".")[0]}'` }));
      return errors.length === 0 ? stand(request) : { sent: true, status: 200, headers: {}, body: JSON.stringify({ errors }) };
    };
    return { ask, asked };
  }

  test("a server that lacks a new field is asked once more without that field's group, and the other details are read", async () => {
    const { ask, asked } = olderServer(["Issue.duplicateOf", "PullRequestReviewThread.isOutdated"], { "Issue.duplicateOf": /duplicateOf/, "PullRequestReviewThread.isOutdated": /isOutdated/ });
    const answer = await readDetails({ repo: REPO, ask, ids: [ISSUE, PULL], linkState: true });
    expect(asked).toHaveLength(2);
    // The linked issues' state is still asked.
    expect(asked[1]).toContain("parent { id number state repository { nameWithOwner } }");
    expect(asked[1]).not.toMatch(/duplicateOf|reviewThreads/);
    expect(answer).toMatchObject({ missed: [], failure: null, rejected: [], requests: 2 });
    expect(answer.found.get(PULL)).toMatchObject({ closes: [943], checks: "success", additions: 182, reviews: { items: [{ state: "commented" }] } });
  });

  test("a batch the gateway gives up on is asked again in halves, and every id is answered", async () => {
    const stand = graphqlStandIn({ [ISSUE]: SAVED.issue, [PULL]: SAVED.pull_request });
    const sizes: number[] = [];
    const ask = async (request: Request): Promise<Answer> => {
      const { length } = request.graphql!.variables.ids as string[];
      sizes.push(length);
      return length > 1 ? { sent: true, status: 502, headers: {}, body: "<html>502 Bad Gateway</html>" } : stand(request);
    };
    const answer = await readDetails({ repo: REPO, ask, ids: [ISSUE, PULL] });
    expect(sizes).toEqual([2, 1, 1]);
    expect(answer).toMatchObject({ missed: [], failure: null, rejected: [] });
    expect([...answer.found.keys()]).toEqual([ISSUE, PULL]);
  });
});

describe("the Projects of an issue", () => {
  const value = (type: string, name: string, over: Raw): Raw => ({ __typename: `ProjectV2ItemField${type}Value`, field: { name }, ...over });
  const project = (title: string, number: number, values: Raw[]): Raw => ({ project: { title, number }, fieldValues: { nodes: values } });
  // Made by hand from GitHub's public GraphQL schema, not a saved answer: no Project with values was there to read.
  const ROADMAP = project("Roadmap", 1, [
    value("Text", "Title", { text: "the issue's own title" }),
    value("SingleSelect", "Status", { name: "In progress" }),
    value("SingleSelect", "Priority", { name: "P0" }),
    value("Iteration", "Sprint", { title: "Sprint 7", startDate: "2026-12-21", duration: 14 }),
    value("Text", "Customer", { text: "Acme" }),
    value("Number", "Estimate", { number: 3 }),
    value("Date", "Due", { date: "2027-01-15" }),
    value("Text", "Notes", { text: " " }),
    // A kind with many values, such as the labels: the fragments ask nothing of it.
    { __typename: "ProjectV2ItemFieldLabelValue" },
  ]);
  const LAUNCH = project("Launch", 2, [value("SingleSelect", "Status", { name: "Done" }), value("Iteration", "Sprint", { title: "Week 1" }), value("Text", "Customer", { text: "Globex" })]);
  const PROJECTS = {
    Roadmap: { Status: "In progress", Priority: "P0", Sprint: "Sprint 7", Customer: "Acme", Estimate: "3", Due: "2027-01-15" },
    Launch: { Status: "Done", Sprint: "Week 1", Customer: "Globex" },
  };
  const inProjects = (...items: (Raw | null)[]) => nodes({ issue: { projectItems: { nodes: items } } });
  const listed = (fields: Record<string, string> | null): Changes => {
    const answer = lists();
    return { ...answer, issues: [{ ...answer.issues[0]!, fields, status: "todo" }] };
  };
  const issue = () => rows().issue;
  const fields = () => JSON.parse(issue().fields) as Raw;

  test("two are both kept beside its issue fields, set neither its priority nor its status, and a rebuild gives the same", () => {
    fold(inProjects(ROADMAP, LAUNCH), listed({ Priority: "High" }));
    expect(fields()).toEqual({ Priority: "High", projects: PROJECTS });
    expect(issue()).toMatchObject({ priority: "high", status: "todo" });
    const held = issue();
    withStore((store) => store.rebuildProjections());
    expect(issue()).toEqual(held);
    const events = eventCount();
    fold(inProjects(LAUNCH, ROADMAP), listed({ Priority: "High" }));
    expect(eventCount()).toBe(events);
  });

  test("a read with no Project answer keeps them while the issue fields follow, and an answer replaces them, with none too", () => {
    fold(inProjects(ROADMAP, LAUNCH), listed({ Priority: "High" }));
    fold(nodes(), listed({ Priority: "Low" }));
    expect(fields()).toEqual({ Priority: "Low", projects: PROJECTS });
    withStore((store) => new Folder(store, ".").fold(listed({ Size: "S" })));
    expect(fields()).toEqual({ Size: "S", projects: PROJECTS });
    withStore((store) => store.rebuildProjections());
    expect(fields()).toEqual({ Size: "S", projects: PROJECTS });
    fold(inProjects(LAUNCH), listed(null));
    expect(fields()).toEqual({ Size: "S", projects: { Launch: PROJECTS.Launch } });
    // Items the token may not see are no answer.
    fold(inProjects(null), listed({ Size: "S" }));
    expect(fields()).toEqual({ Size: "S", projects: { Launch: PROJECTS.Launch } });
    fold(inProjects(), listed({ Size: "S" }));
    expect(fields()).toEqual({ Size: "S" });
  });

  test("an ask after the fold fills them, and none leaves fields never read as NULL", () => {
    const settle = (raw: ReturnType<typeof nodes>) => withStore((store) => new Folder(store, ".").settle([{ kind: "issue", remoteId: ISSUE, close: false }], detailsOf(raw)));
    withStore((store) => new Folder(store, ".").fold(listed(null)));
    settle(inProjects());
    expect(issue().fields).toBeNull();
    settle(inProjects(LAUNCH));
    expect(fields()).toEqual({ projects: { Launch: PROJECTS.Launch } });
  });

  test("an issue field named projects keeps its place, and two Projects of one title are told apart by number", () => {
    fold(inProjects(LAUNCH), listed({ projects: "two" }));
    expect(fields()).toEqual({ projects: "two" });
    fold(inProjects(project("Launch", 2, []), project("Launch", 5, [])), listed({}));
    expect(fields()).toEqual({ projects: { "Launch #2": {}, "Launch #5": {} } });
  });

  /** GitHub's refusal of a query that reads a Project with a token that lacks the scope, as seen on 2026-12-23. */
  const REFUSED = { errors: ["title", "name"].map((field) => ({ type: "INSUFFICIENT_SCOPES", locations: [{ line: 1, column: 1 }], message: `Your token has not been granted the required scopes to execute this query. The '${field}' field requires one of the following scopes: ['read:project'], but your token has only been granted the: ['repo'] scopes.` })) };

  /** A remote whose issue changes at each poll; `scopes` are what the token has now. */
  function remote(scopes: () => string) {
    let at = 0;
    const raw = () => ({ node_id: ISSUE, number: 525, html_url: `https://${REMOTE}/issues/525`, title: "t", body: "", state: "open", user: { login: "ann" }, labels: [], assignees: [], issue_field_values: [], created_at: "2026-12-20T00:00:00Z", updated_at: `2026-12-21T00:00:0${at}Z` });
    const list = (items: Raw[]): Answer => ({ sent: true, status: 200, headers: {}, body: JSON.stringify(items) });
    const stand = graphqlStandIn({ [ISSUE]: inProjects(LAUNCH).issue });
    const { ask, asked } = recordedAsk([
      ["graphql", (request) => {
        const refused = request.graphql!.query.includes("projectItems") && !scopes().includes("project");
        const answer = refused ? list([]) : stand(request);
        return { ...answer, headers: { "x-oauth-scopes": scopes() }, ...(refused ? { body: JSON.stringify(REFUSED) } : {}) } as Answer;
      }],
      ["/issues?", () => list([raw()])],
      ["", list([])],
    ]);
    const poll = async (): Promise<boolean[]> => {
      at += 1;
      const before = asked.length;
      expect(await syncProject(dir, { askFor: () => ask, force: true })).toMatchObject([{ ok: true }]);
      return batchedAsks(asked.slice(before)).map((request) => request.graphql!.query.includes("projectItems"));
    };
    return poll;
  }
  const lacksScope = () => withStore((store) => lacksProjectScope(store, REMOTE));

  test("without the scope the other details are read, later polls do not ask, and a grant is seen at the next ask", async () => {
    let scopes = "gist, repo";
    const poll = remote(() => scopes);
    expect(await poll()).toEqual([true, false]);
    expect(issue()).toMatchObject({ pinned: 1 });
    expect(lacksScope()).toBe(true);
    expect(withStore((store) => store.mirror.syncRows(REMOTE)).filter((row) => row.lastError !== null || row.resume?.includes(ISSUE))).toEqual([]);
    expect(await poll()).toEqual([false]);
    expect(await poll()).toEqual([false]);
    scopes = "gist, read:project, repo";
    expect(await poll()).toEqual([false, true]);
    expect(lacksScope()).toBe(false);
    expect(fields()).toEqual({ projects: { Launch: PROJECTS.Launch } });
    expect(await poll()).toEqual([true]);
  });

  test("an answer with no scope refusal is remembered as nothing lacking", async () => {
    expect(await remote(() => "project")()).toEqual([true]);
    expect(lacksScope()).toBe(false);
    expect(withStore((store) => store.mirror.syncRows(REMOTE).some((row) => row.list === PROJECT_SCOPE_ROW))).toBe(false);
  });
});

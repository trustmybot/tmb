// Each change the syncer folds names the login that made it, from the item's timeline in the batched ask: at the fold,
// and for the events held from before by the change-accounts backfill, which runs only when asked. No network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { StoredEvent } from "../../../src/engine/index.ts";
import { accountOfChange } from "../../../src/syncer/change-accounts.ts";
import { ALL_BUT_TIMELINE, detailsQuery, toDetails, toIssue, toPullRequest } from "../../../src/syncer/github.ts";
import { type Answer, type BackfillOptions, type Changes, Folder, listBackfills, readDetails, type RemoteDetails, runBackfill, syncProject } from "../../../src/syncer/index.ts";
import { SYNC_OFF } from "../../lib/values.ts";
import { batchedAsks, changes, dir, eventCount, graphqlStandIn, issueNode, pullRequestNode, queryRecord, recordedAsk, REMOTE, set, setUpEachTest, withStore } from "../../lib/sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

type Raw = Record<string, any>;
const KIND = "change-accounts";
const at = (hour: number): string => `2026-12-20T${String(hour).padStart(2, "0")}:00:00Z`;
/** A timeline item as GitHub's GraphQL gives it. */
const did = (__typename: string, login: string | null, hour: number): Raw => ({ __typename, createdAt: at(hour), actor: login === null ? null : { login } });

const issue = (hour: number, over: Raw = {}): Raw => ({ node_id: "I1", number: 1, html_url: `https://${REMOTE}/issues/1`, title: "t", body: "", state: "open", user: { login: "ann" }, labels: [], assignees: [], locked: false, created_at: at(0), updated_at: at(hour), ...over });
const pull = (hour: number, over: Raw = {}): Raw => ({ ...issue(hour), node_id: "P2", number: 2, html_url: `https://${REMOTE}/pull/2`, draft: false, head: { sha: "abc1234", ref: "f" }, base: { ref: "dev" }, requested_reviewers: [], requested_teams: [], ...over });
const lists = (issues: Raw[], pulls: Raw[] = []): Changes => changes({ milestones: [], comments: [], issues: issues.map((raw) => toIssue(raw, REMOTE)), pullRequests: pulls.map((raw) => toPullRequest(raw, REMOTE)) });
const issueWith = (timeline: Raw[], closer: string | null = null): Raw => ({ ...issueNode(closer), timeline: { nodes: timeline } });
const pullWith = (timeline: Raw[]): Raw => ({ ...pullRequestNode(), timeline: { nodes: timeline } });
const detailsOf = (nodes: Record<string, Raw>): Map<string, RemoteDetails> => new Map(Object.entries(nodes).map(([id, node]) => [id, toDetails({ id, ...node })!]));

const fold = (answer: Changes, nodes: Record<string, Raw> = {}) => withStore((store) => new Folder(store, ".").fold(answer, detailsOf(nodes)));
const history = (kind: "issue" | "pull_request", remoteId: string): StoredEvent[] => withStore((store) => store.history(store.mirror.findMirrored(kind, remoteId)!.id));
const accounts = (kind: "issue" | "pull_request" = "issue", remoteId = "I1"): (string | null)[] => history(kind, remoteId).map(({ actor }) => (actor.kind === "tmb" ? (actor.remote ?? null) : "not tmb"));

describe("a fold", () => {
  test("names on a created item its author, and on each change the login of the matching timeline item", () => {
    fold(lists([issue(1)]));
    fold(lists([issue(3, { labels: [{ name: "bug" }] })]), { I1: issueWith([did("LabeledEvent", "bob", 3)]) });
    fold(lists([issue(5, { labels: [{ name: "bug" }], state: "closed" })]), { I1: issueWith([did("LabeledEvent", "bob", 3), did("ClosedEvent", "carol", 5)], "carol") });
    expect(accounts()).toEqual(["ann", "bob", "carol"]);
  });

  test("names on one event that closes and relabels the login of the newest matching item", () => {
    fold(lists([issue(1)]));
    fold(lists([issue(5, { labels: [{ name: "bug" }], state: "closed" })]), { I1: issueWith([did("ClosedEvent", "carol", 4), did("LabeledEvent", "bob", 5), did("RenamedTitleEvent", "dan", 5)], "carol") });
    expect(accounts()).toEqual(["ann", "bob"]);
  });

  test("names none on a change with no matching item since the time held, whoever wrote the item or made an older or a later change", () => {
    fold(lists([issue(2)]));
    fold(lists([issue(4, { title: "new" })]), { I1: issueWith([did("RenamedTitleEvent", "old", 2), did("LabeledEvent", "bob", 4), did("RenamedTitleEvent", "late", 5)]) });
    expect(accounts()).toEqual(["ann", null]);
  });

  test("names none when the newest match names no login", () => {
    fold(lists([issue(1)]));
    fold(lists([issue(4, { title: "new" })]), { I1: issueWith([did("RenamedTitleEvent", "bob", 3), did("RenamedTitleEvent", null, 4)]) });
    expect(accounts()).toEqual(["ann", null]);
  });

  test("still names who closed an issue when the answer has no timeline", () => {
    fold(lists([issue(1)]));
    fold(lists([issue(4, { state: "closed" })]), { I1: issueNode("carol") });
    expect(accounts()).toEqual(["ann", "carol"]);
  });

  test("names who changed a pull request's draft and reviewers, and who merged it", () => {
    fold(lists([], [pull(1)]));
    fold(lists([], [pull(2, { draft: true })]), { P2: pullWith([did("ConvertToDraftEvent", "bob", 2)]) });
    fold(lists([], [pull(3, { draft: true, requested_reviewers: [{ login: "x" }] })]), { P2: pullWith([did("ReviewRequestedEvent", "carol", 3)]) });
    fold(lists([], [pull(4, { requested_reviewers: [{ login: "x" }], state: "closed", merged_at: at(4) })]), { P2: { ...pullRequestNode({ state: "MERGED", mergedBy: "dan" }), timeline: { nodes: [did("ReadyForReviewEvent", "bob", 3), did("MergedEvent", "dan", 4), did("ClosedEvent", "dan", 4)] } } });
    expect(accounts("pull_request", "P2")).toEqual(["ann", "bob", "carol", "dan"]);
  });

  test("names who pinned an issue read for the first time", () => {
    withStore((store) => {
      const folder = new Folder(store, ".");
      folder.fold(lists([issue(5)]));
      folder.settle([{ kind: "issue", remoteId: "I1", close: false }], detailsOf({ I1: { ...issueWith([did("PinnedEvent", "bob", 3)]), isPinned: true } }));
    });
    expect(accounts()).toEqual(["ann", "bob"]);
  });
});

test.each([
  ["state", "open", "reopened"],
  ["state", "merged", "merged"],
  ["labels", [], "unlabeled"],
  ["assignees", ["x"], "assigned"],
  ["assignees", [], "unassigned"],
  ["milestone_id", "M", "milestoned"],
  ["milestone_id", null, "demilestoned"],
  ["requested_teams", [], "review_request_removed"],
  ["locked", true, "locked"],
  ["locked", false, "unlocked"],
  ["pinned", false, "unpinned"],
  ["priority", "high", "issue_field_added"],
  ["priority", "high", "issue_field_changed"],
  ["priority", null, "issue_field_removed"],
])("%s set to %p is named by a %s item, and no other column is", (column, value, kind) => {
  const timeline = [{ kind, account: "bob", at: at(2), ...(column === "priority" ? { field: "Priority", value: value === null ? null : "High" } : {}) }];
  expect(accountOfChange({ [column]: value }, timeline, at(1), at(3))).toBe("bob");
  expect(accountOfChange({ body: "x" }, timeline, at(1), at(3))).toBeNull();
  expect(accountOfChange({ [column]: value }, [{ ...timeline[0]!, kind: "renamed_title" }], at(1), at(3))).toBeNull();
});

describe("the priority, whose event GitHub dates 2 seconds later than the issue's updated_at", () => {
  /** `hour` o'clock and so many seconds. */
  const secondsPast = (hour: number, seconds: number): string => at(hour).replace("00Z", `${String(seconds).padStart(2, "0")}Z`);
  const event = (login: string, createdAt: string, value: string | null, name = "Priority"): Raw => ({ __typename: value === null ? "IssueFieldRemovedEvent" : "IssueFieldChangedEvent", createdAt, actor: { login }, issueField: { name }, ...(value === null ? {} : { newValue: value }) });
  const prioritized = (updatedAt: string, name: string): Raw => issue(0, { updated_at: updatedAt, issue_field_values: name === "" ? [] : [{ issue_field_name: "Priority", single_select_option: { name } }] });
  const withFields = (...nodes: Raw[]) => ({ I1: { ...issueWith([]), fieldTimeline: { nodes } } });

  test("a fold names who set the value it reads, by the event of that very change, and nobody by another field's", () => {
    fold(lists([issue(1)]));
    const high = event("bob", secondsPast(3, 2), "High");
    fold(lists([prioritized(at(3), "High")]), withFields(high, event("eve", secondsPast(3, 3), "High", "Effort")));
    fold(lists([prioritized(at(5), "Low")]), withFields(high, event("eve", secondsPast(5, 2), "Low", "Effort")));
    fold(lists([prioritized(at(7), "")]), withFields(high, event("carol", secondsPast(7, 2), null)));
    expect(accounts()).toEqual(["ann", "bob", null, "carol"]);
  });

  test("of changes seconds apart the one of the value read is named, and the newest where it came back to the same word", () => {
    fold(lists([issue(1)]));
    fold(lists([prioritized(at(3), "High")]), withFields(event("bob", secondsPast(3, 2), "High"), event("eve", secondsPast(3, 4), "Low")));
    fold(lists([prioritized(secondsPast(5, 4), "Low")]), withFields(event("bob", secondsPast(5, 2), "Low"), event("eve", secondsPast(5, 4), "High"), event("carol", secondsPast(5, 6), "Low")));
    expect(accounts()).toEqual(["ann", "bob", "carol"]);
  });

  test("an earlier change's event, later than the time held, lends no login to a change whose own event is not there yet", () => {
    const [high, low] = [event("bob", secondsPast(3, 2), "High"), event("eve", secondsPast(3, 3), "Low")];
    fold(lists([issue(1)]));
    fold(lists([prioritized(secondsPast(3, 1), "Low")]), withFields(high, low));
    fold(lists([prioritized(at(5), "High")]), withFields(high, low));
    expect(accounts()).toEqual(["ann", "eve", null]);
  });

  test("the backfill names held changes so too, and none by an event later than that change was read", async () => {
    set("account", "ann");
    fold(lists([issue(1)]));
    fold(lists([prioritized(at(3), "High")]));
    fold(lists([prioritized(at(5), "Low")]));
    const nodes = withFields(event("bob", secondsPast(3, 2), "High"), event("carol", secondsPast(5, 2), "Low"), event("eve", "2100-01-01T00:00:00Z", "High"), event("dan", "2100-01-01T00:01:00Z", "Low"));
    const asks = recordedAsk([["graphql", graphqlStandIn(nodes)]]);
    expect(await runBackfill(dir, dir, KIND, { askFor: () => asks.ask })).toMatchObject({ read: 1, stopped: null });
    expect(accounts()).toEqual(["ann", "bob", "carol"]);
  });
});

describe("the timeline group", () => {
  const REPO = { host: "github.com", owner: "trustmybot", name: "tmb" };

  test("asks for the last 30 items of the kinds the fold keeps", () => {
    const query = detailsQuery();
    expect(query.match(/timeline: timelineItems\(itemTypes: \[[A-Z_, ]+\], last: 30\)/g)).toHaveLength(2);
    expect(query.match(/fieldTimeline: timelineItems\(itemTypes: \[ISSUE_FIELD_ADDED_EVENT, ISSUE_FIELD_CHANGED_EVENT, ISSUE_FIELD_REMOVED_EVENT\], last: 30\)/g)).toHaveLength(1);
    expect(query).toContain("... on IssueFieldAddedEvent { createdAt actor { login } issueField { ... on IssueFieldCommon { name } } value }");
    expect(query).toContain("... on IssueFieldChangedEvent { createdAt actor { login } issueField { ... on IssueFieldCommon { name } } newValue }");
    for (const type of ["RENAMED_TITLE_EVENT", "PINNED_EVENT", "CONVERT_TO_DRAFT_EVENT", "READY_FOR_REVIEW_EVENT", "REVIEW_REQUEST_REMOVED_EVENT", "MERGED_EVENT"]) expect(query).toContain(type);
    expect(detailsQuery(false, ALL_BUT_TIMELINE)).not.toContain("reviewThreads");
  });

  test.each([
    ["a type", { message: "No such type ConvertToDraftEvent, so it can't be a fragment condition", extensions: { code: "undefinedType", typeName: "ConvertToDraftEvent" } }],
    ["a type, by its message alone", { message: "No such type ConvertToDraftEvent, so it can't be a fragment condition" }],
    ["a kind", { message: "Argument 'itemTypes' on Field 'timelineItems' has an invalid value ([PINNED_EVENT]). Expected type '[IssueTimelineItemsItemType!]'.", extensions: { code: "argumentLiteralsIncompatible", typeName: "Field", argumentName: "itemTypes" } }],
    ["a kind, by its message alone", { message: "Argument 'itemTypes' on Field 'timelineItems' has an invalid value ([PINNED_EVENT])." }],
  ])("is left out for a remote that lacks %s of it, and every other detail is read", async (_what, error) => {
    const node = { ...pullRequestNode({ state: "CLOSED", closer: "carol", closes: [1], checks: "SUCCESS" }), additions: 3, deletions: 2, changedFiles: 1 };
    const lacks = (query: string): boolean => (JSON.stringify(error).includes("itemTypes") ? query.includes("timeline: ") : query.includes("ConvertToDraftEvent"));
    const asks = recordedAsk([["graphql", (request) => (lacks(request.graphql!.query) ? ({ sent: true, status: 200, headers: {}, body: JSON.stringify({ errors: [error] }) } satisfies Answer) : graphqlStandIn({ P2: node })(request))]]);
    const answer = await readDetails({ repo: REPO, ask: asks.ask, ids: ["P2"] });
    expect(answer).toMatchObject({ missed: [], failure: null });
    expect(answer.found.get("P2")).toMatchObject({ closedBy: "carol", closes: [1], checks: "success", additions: 3 });
    expect(answer.found.get("P2")!.timeline).toBeUndefined();
    expect(asks.asked).toHaveLength(2);
    expect(asks.asked[1]!.graphql!.query).toContain("reviewThreads");
  });
});

test.each([
  { message: "No such type IssueFieldAddedEvent, so it can't be a fragment condition", extensions: { code: "undefinedType", typeName: "IssueFieldAddedEvent" } },
  { message: "Argument 'itemTypes' on Field 'timelineItems' has an invalid value ([ISSUE_FIELD_ADDED_EVENT, ISSUE_FIELD_CHANGED_EVENT, ISSUE_FIELD_REMOVED_EVENT]).", extensions: { code: "argumentLiteralsIncompatible", argumentName: "itemTypes" } },
])("a remote that lacks the issue fields' events still names every other change: $message", async (error) => {
  const asks = recordedAsk([["graphql", (request) => (request.graphql!.query.includes("fieldTimeline") ? { sent: true, status: 200, headers: {}, body: JSON.stringify({ errors: [error] }) } : graphqlStandIn({ I1: issueWith([did("LabeledEvent", "bob", 3)]) })(request))]]);
  const answer = await readDetails({ repo: { host: "github.com", owner: "trustmybot", name: "tmb" }, ask: asks.ask, ids: ["I1"] });
  expect(answer.found.get("I1")!.timeline).toEqual([{ kind: "labeled", account: "bob", at: at(3) }]);
  expect(asks.asked).toHaveLength(2);
});

describe("the backfill", () => {
  /** Holds an issue relabelled by bob, retitled by nobody the timeline names, and closed by carol, as an older tmb folded it: with no timeline. */
  const holdOld = (): void => {
    set("sync", { issues: { state: "all" } });
    set("account", "ann");
    fold(lists([issue(1)]));
    fold(lists([issue(3, { labels: [{ name: "bug" }] })]));
    fold(lists([issue(5, { labels: [{ name: "bug" }], title: "new" })]));
    fold(lists([CLOSED]));
  };
  const CLOSED = issue(7, { labels: [{ name: "bug" }], title: "new", state: "closed" });
  const TIMELINE = [did("LabeledEvent", "bob", 3), did("UnlabeledEvent", "eve", 4), did("RenamedTitleEvent", "eve", 6), did("ClosedEvent", "carol", 7)];
  const remote = (graphql: Answer | ReturnType<typeof graphqlStandIn> = graphqlStandIn({ I1: issueWith(TIMELINE, "carol") })) => {
    const list = (items: Raw[]): Answer => ({ sent: true, status: 200, headers: {}, body: JSON.stringify(items) });
    return recordedAsk([["graphql", graphql], ["comments", list([])], ["/issues?", list([CLOSED])], ["/pulls?", list([])], ["/milestones", list([])]]);
  };
  const run = (asks: ReturnType<typeof remote>, options: BackfillOptions = {}) => runBackfill(dir, dir, KIND, { askFor: () => asks.ask, ...options });
  const owed = async () => ((await listBackfills(dir, dir)) as { kind: string; owed: number; requests: number }[]).find((each) => each.kind === KIND);
  const rows = () => ["issues", "comments", "pull_requests", "search"].map((table) => queryRecord(`SELECT * FROM ${table}`));

  test("is only counted by a poll, which reads and names nothing of it", async () => {
    holdOld();
    const asks = remote();
    expect(await syncProject(dir, { askFor: () => asks.ask, force: true })).toMatchObject([{ ok: true }]);
    expect(batchedAsks(asks.asked)).toEqual([]);
    expect(accounts()).toEqual(["ann", null, null, null]);
    expect(await owed()).toMatchObject({ owed: 1, requests: 1 });
  });

  test("names the old changes the timeline matches in kind and time, changes no row or stored event, and is owed once", async () => {
    holdOld();
    const before = { rows: rows(), events: queryRecord("SELECT * FROM events ORDER BY id") };
    const asks = remote();
    expect(await run(asks)).toMatchObject({ read: 1, requests: 1, left: 0, owed: 0, stopped: null });
    expect(accounts()).toEqual(["ann", "bob", null, "carol"]);
    expect(rows()).toEqual(before.rows);
    const events = queryRecord("SELECT * FROM events ORDER BY id");
    expect(events.slice(0, before.events.length)).toEqual(before.events);
    // The names, and a row of `accounts` for each login named for the first time.
    expect(events.slice(before.events.length).map((event) => [event.type, event.record_kind])).toEqual([["accounts_named", "issue"], ["created", "account"], ["created", "account"]]);
    withStore((store) => store.rebuildProjections());
    expect(rows()).toEqual(before.rows);
    expect(accounts()).toEqual(["ann", "bob", null, "carol"]);
    expect(await run(asks)).toMatchObject({ read: 0, requests: 0 });
    expect(eventCount()).toBe(events.length);
  });

  test("asks for no more than the timeline", async () => {
    holdOld();
    const asks = remote();
    await run(asks);
    const [asked] = batchedAsks(asks.asked);
    expect(asked!.graphql!.query).toContain("timeline: ");
    expect(asked!.graphql!.query).not.toContain("reviewThreads");
  });

  test("a dry run sends and writes nothing, another account's item is left, and sync off refuses", async () => {
    holdOld();
    const asks = remote();
    const events = eventCount();
    expect(await run(asks, { dryRun: true })).toMatchObject({ owed: 1, requests: 1, read: 0 });
    set("account", "zoe");
    expect(await run(asks)).toMatchObject({ read: 0, left: 1 });
    set("sync", SYNC_OFF);
    expect(await run(asks)).toEqual({ refused: "sync is off" });
    expect(asks.asked).toEqual([]);
    expect(accounts()).toEqual(["ann", null, null, null]);
    expect(eventCount()).toBeGreaterThanOrEqual(events);
  });

  test("a refusal keeps the item owed", async () => {
    holdOld();
    expect(await run(remote({ sent: true, status: 500, headers: {}, body: "{}" }))).toMatchObject({ read: 0, owed: 1, stopped: expect.stringContaining("500") });
    expect(accounts()).toEqual(["ann", null, null, null]);
  });

  test("an item whose changes all have a login, or change nothing a timeline names, owes nothing", async () => {
    set("account", "ann");
    fold(lists([issue(1)]));
    fold(lists([issue(2, { body: "more" })]));
    fold(lists([issue(3, { body: "more", title: "new" })]), { I1: issueWith([did("RenamedTitleEvent", "bob", 3)]) });
    expect(await owed()).toMatchObject({ owed: 0 });
  });
});

test("only an event the syncer wrote with no account on that record can be named", () => {
  fold(lists([issue(1)]));
  withStore((store) => {
    const { id } = store.mirror.findMirrored("issue", "I1")!;
    const [created] = store.history(id);
    expect(() => store.mirror.nameAccounts("issue", id, { [created!.id]: "bob" })).toThrow("wrote with no account");
    expect(store.history(id)).toHaveLength(1);
  });
});

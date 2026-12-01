// The syncer's batched ask (trustmybot/tmb#70): what a list leaves out of the items it showed as
// changed — who closed or merged one, and a pull request's closes, review decision and checks —
// asked for in one GraphQL ask, before the fold writes the events. No network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Answer, type Ask, type Changes, Folder, readDetails, type Request, syncProject } from "../../../src/syncer/index.ts";
import { DETAILS_ROW } from "../../../src/syncer/sync.ts";
import { changes, dir, eventCount, graphqlStandIn, issueNode, nothingChanged, pullRequestNode, type Recording, recordedAsk, REMOTE, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const REPO = { host: "github.com", owner: "trustmybot", name: "tmb" };
const SYNCER = { kind: "tmb", source: "syncer" } as const;

function issueIs(state: "open" | "closed", at = "2026-11-27T00:00:00Z"): Changes {
  const answer = changes({ comments: [], pullRequests: [] });
  answer.issues[0] = { ...answer.issues[0]!, state, stateReason: state === "closed" ? "completed" : null, remoteUpdatedAt: at };
  return answer;
}

function pullRequestIs(state: "open" | "merged" | "closed", at = "2026-11-27T00:00:00Z"): Changes {
  const answer = changes({ comments: [], issues: [] });
  answer.pullRequests[0] = { ...answer.pullRequests[0]!, state, remoteUpdatedAt: at };
  return answer;
}

const details = (entries: Record<string, { closedBy?: string | null; closes?: number[]; reviewDecision?: string | null; checks?: string | null }>) =>
  new Map(Object.entries(entries).map(([remoteId, found]) => [remoteId, { remoteId, closedBy: null, ...found }]));

describe("the fold names who closed or merged an item", () => {
  test("an issue closed on the remote is closed by one updated event naming the account that closed it", () => {
    withStore((store) => {
      new Folder(store, ".").fold(issueIs("open"));
      const id = store.mirror.findMirrored("issue", "I1")!.id;
      new Folder(store, ".").fold(issueIs("closed", "2026-11-28T00:00:00Z"), details({ I1: { closedBy: "alice" } }));
      const events = store.history(id);
      expect(events).toHaveLength(2);
      expect(events[1]).toMatchObject({ type: "updated", actor: { ...SYNCER, remote: "alice" }, data: { state: "closed" } });
    });
  });

  test("a pull request merged on the remote names who merged it, and its closes, review decision and checks fill its row", () => {
    withStore((store) => {
      new Folder(store, ".").fold(pullRequestIs("open"));
      const id = store.mirror.findMirrored("pull_request", "P2")!.id;
      new Folder(store, ".").fold(pullRequestIs("merged", "2026-11-28T00:00:00Z"), details({ P2: { closedBy: "bob", closes: [1, 7], reviewDecision: "approved", checks: "success" } }));
      expect(store.history(id).at(-1)).toMatchObject({ actor: { ...SYNCER, remote: "bob" }, data: { state: "merged", closes: [1, 7], review_decision: "approved", checks: "success" } });
      expect(store.mirror.findMirrored("pull_request", "P2")).toMatchObject({ state: "merged", closes: "[1,7]", review_decision: "approved", checks: "success" });
    });
  });

  test("a pull request's columns that did not change write nothing, and one that did writes only itself, naming no account", () => {
    withStore((store) => {
      const found = details({ P2: { closedBy: null, closes: [1], reviewDecision: "review_required", checks: "pending" } });
      new Folder(store, ".").fold(pullRequestIs("open"), found);
      const id = store.mirror.findMirrored("pull_request", "P2")!.id;
      expect(store.mirror.findMirrored("pull_request", "P2")).toMatchObject({ closes: "[1]", review_decision: "review_required", checks: "pending" });
      const before = store.history(id).length;
      new Folder(store, ".").fold(pullRequestIs("open", "2026-11-28T00:00:00Z"), found);
      expect(store.history(id)).toHaveLength(before);
      new Folder(store, ".").fold(pullRequestIs("open", "2026-11-29T00:00:00Z"), details({ P2: { closes: [1], reviewDecision: "approved", checks: "pending" } }));
      const last = store.history(id).at(-1)!;
      expect(store.history(id)).toHaveLength(before + 1);
      expect(last.actor).toEqual(SYNCER);
      expect(Object.keys(last.data).sort()).toEqual(["remote_updated_at", "review_decision"]);
    });
  });

  test("a pull request closed without a merge names the account of its close", () => {
    withStore((store) => {
      new Folder(store, ".").fold(pullRequestIs("open"));
      new Folder(store, ".").fold(pullRequestIs("closed", "2026-11-28T00:00:00Z"), details({ P2: { closedBy: "carol", closes: [], reviewDecision: null, checks: null } }));
      const id = store.mirror.findMirrored("pull_request", "P2")!.id;
      expect(store.history(id).at(-1)).toMatchObject({ actor: { ...SYNCER, remote: "carol" }, data: { state: "closed" } });
    });
  });

  test("the batched ask is for an issue the fold closes and a pull request the list showed as new or changed, nothing else", () => {
    withStore((store) => {
      const folder = new Folder(store, ".");
      expect(folder.wanted(issueIs("open"))).toEqual([]);
      expect(folder.wanted(pullRequestIs("open"))).toEqual([{ kind: "pull_request", remoteId: "P2", close: false }]);
      folder.fold({ ...issueIs("open"), pullRequests: pullRequestIs("open").pullRequests });
      // Nothing changed: the same items listed again are not asked for.
      expect(folder.wanted({ ...issueIs("open", "2026-11-28T00:00:00Z"), pullRequests: pullRequestIs("open").pullRequests })).toEqual([]);
      expect(folder.wanted(issueIs("closed", "2026-11-28T00:00:00Z"))).toEqual([{ kind: "issue", remoteId: "I1", close: true }]);
      expect(folder.wanted(pullRequestIs("merged", "2026-11-28T00:00:00Z"))).toEqual([{ kind: "pull_request", remoteId: "P2", close: true }]);
      expect(folder.wanted(pullRequestIs("open", "2026-11-28T00:00:00Z"))).toEqual([{ kind: "pull_request", remoteId: "P2", close: false }]);
    });
  });

  test("an account an earlier ask missed is named by one later event that changes no state", () => {
    withStore((store) => {
      new Folder(store, ".").fold(issueIs("open"));
      new Folder(store, ".").fold(issueIs("closed", "2026-11-28T00:00:00Z"));
      const id = store.mirror.findMirrored("issue", "I1")!.id;
      expect(store.history(id).at(-1)!.actor).toEqual(SYNCER);
      new Folder(store, ".").settle([{ kind: "issue", remoteId: "I1", close: true }], details({ I1: { closedBy: "alice" } }), new Set());
      const events = store.history(id);
      expect(events).toHaveLength(3);
      expect(events[2]).toMatchObject({ type: "updated", actor: { ...SYNCER, remote: "alice" } });
      expect("state" in events[2]!.data).toBe(false);
      expect(store.getIssue(id)!.state).toBe("closed");
    });
  });
});

describe("the batched ask", () => {
  test("asks in batches of at most 100, one after another, and an id asked twice once", async () => {
    let inFlight = 0;
    let most = 0;
    const asked: Request[] = [];
    const stand = graphqlStandIn();
    const ask: Ask = async (request) => {
      asked.push(request);
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return stand(request);
    };
    const ids = Array.from({ length: 250 }, (_, at) => `I${at}`);
    const answer = await readDetails({ repo: REPO, ask, ids: [...ids, "I0"] });
    expect(answer).toMatchObject({ missed: [], failure: null, requests: 3 });
    expect(asked.map((request) => (request.graphql!.variables.ids as string[]).length)).toEqual([100, 100, 50]);
    expect(asked.every((request) => request.path === "graphql")).toBe(true);
    expect(most).toBe(1);
  });

  test("reads who closed an issue, and who merged a pull request with its closes, review decision and checks, in the record's words", async () => {
    const ask = recordedAsk([
      ["graphql", graphqlStandIn({ I1: issueNode("alice"), I2: issueNode(null), P2: pullRequestNode({ state: "MERGED", mergedBy: "bob", closes: [1], reviewDecision: "APPROVED", checks: "SUCCESS" }) })],
    ]).ask;
    const answer = await readDetails({ repo: REPO, ask, ids: ["I1", "I2", "P2", "GONE"] });
    expect(answer.failure).toBeNull();
    expect(answer.found.get("I1")).toEqual({ remoteId: "I1", closedBy: "alice" });
    expect(answer.found.get("I2")).toEqual({ remoteId: "I2", closedBy: null });
    expect(answer.found.get("P2")).toEqual({ remoteId: "P2", closedBy: "bob", closes: [1], reviewDecision: "approved", checks: "success" });
    // An item the remote no longer has is answered with nothing, and is not asked again.
    expect(answer.found.has("GONE")).toBe(false);
    expect(answer.missed).toEqual([]);
  });

  test("a rate limit ends the asking: what came before is kept, the rest is missed, and the wait is handed back", async () => {
    const stand = graphqlStandIn({ I0: issueNode("alice") });
    let calls = 0;
    const reset = Date.parse("2026-11-30T01:00:00Z") / 1000;
    const limited: Answer = { sent: true, status: 200, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) }, body: JSON.stringify({ errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] }) };
    const ask: Ask = async (request) => (++calls === 1 ? stand(request) : limited);
    const ids = Array.from({ length: 150 }, (_, at) => `I${at}`);
    const answer = await readDetails({ repo: REPO, ask, ids, now: new Date("2026-11-30T00:00:00Z") });
    expect(answer.found.get("I0")).toEqual({ remoteId: "I0", closedBy: "alice" });
    expect(answer.missed).toEqual(ids.slice(100));
    expect(answer.failure).toMatchObject({ cannot: "rate_limited", waitUntil: "2026-11-30T01:00:00.000Z" });
  });

  test("a refused or unreadable answer is a failure, never a throw", async () => {
    for (const recording of [
      { sent: false, why: "no_network", said: "dial tcp" } as Answer,
      { sent: true, status: 502, headers: {}, body: "{}" } as Answer,
      { sent: true, status: 200, headers: {}, body: "not json" } as Answer,
    ]) {
      const answer = await readDetails({ repo: REPO, ask: recordedAsk([["graphql", recording]]).ask, ids: ["I1"] });
      expect(answer.missed).toEqual(["I1"]);
      expect(answer.failure).not.toBeNull();
    }
    const thrown = await readDetails({ repo: REPO, ask: recordedAsk([]).ask, ids: ["I1"] });
    expect(thrown).toMatchObject({ missed: ["I1"], failure: { cannot: "failed" } });
  });
});

// A remote of one issue and one pull request, listed as GitHub's REST lists give them.
const raw = {
  issue: (state: "open" | "closed", at: string) => ({
    html_url: "https://github.com/trustmybot/tmb/issues/1",
    node_id: "I1",
    number: 1,
    title: "Mirror the remote",
    body: "",
    state,
    state_reason: state === "closed" ? "completed" : null,
    user: { login: "octocat" },
    labels: [],
    assignees: [],
    created_at: "2026-11-26T00:00:00Z",
    updated_at: at,
  }),
  pull: (state: "open" | "merged", at: string) => ({
    html_url: "https://github.com/trustmybot/tmb/pull/2",
    node_id: "P2",
    number: 2,
    title: "Mirror",
    body: "",
    state: state === "open" ? "open" : "closed",
    merged_at: state === "merged" ? at : null,
    draft: false,
    user: { login: "octocat" },
    head: { sha: "abc1234", ref: "feat/mirror", repo: { full_name: "trustmybot/tmb" } },
    base: { sha: "def5678", ref: "dev", repo: { full_name: "trustmybot/tmb" } },
    labels: [],
    assignees: [],
    created_at: "2026-11-26T00:00:00Z",
    updated_at: at,
  }),
};

const list = (items: unknown[]): Answer => ({ sent: true, status: 200, headers: { etag: `W/"${items.length}-${JSON.stringify(items).length}"` }, body: JSON.stringify(items) });

function remoteLists(issues: unknown[], pulls: unknown[], graphql: Recording): [string, Recording][] {
  return [["graphql", graphql], ["/issues/comments", list([])], ["/pulls/comments", list([])], ["/issues?", list(issues)], ["/pulls?", list(pulls)], ["/milestones", list([])]];
}

const detailsRow = () => withStore((store) => store.mirror.syncRows(REMOTE).find((row) => row.list === DETAILS_ROW) ?? null);
const poll = (answers: [string, Recording][], now?: string) => {
  const recorded = recordedAsk(answers);
  return { recorded, done: syncProject(dir, { askFor: () => recorded.ask, force: true, ...(now === undefined ? {} : { now: () => new Date(now) }) }) };
};

describe("one poll with the batched ask", () => {
  test("a close and a merge on the remote are written by events naming who did them, from one batched ask for the changed items", async () => {
    const first = poll(remoteLists([raw.issue("open", "2026-11-27T00:00:00Z")], [raw.pull("open", "2026-11-27T00:00:00Z")], graphqlStandIn({ P2: pullRequestNode() })));
    expect((await first.done)[0]).toMatchObject({ ok: true });
    const graphql = first.recorded.asked.filter((request) => request.path === "graphql");
    // The new pull request is asked for; the open issue, whose state is new but not a close, is not.
    expect(graphql.map((request) => request.graphql!.variables.ids)).toEqual([["P2"]]);

    const nodes = { I1: issueNode("alice"), P2: pullRequestNode({ state: "MERGED", mergedBy: "bob", closes: [1], reviewDecision: "APPROVED", checks: "SUCCESS" }) };
    const second = poll(remoteLists([raw.issue("closed", "2026-11-28T00:00:00Z")], [raw.pull("merged", "2026-11-28T00:00:00Z")], graphqlStandIn(nodes)));
    expect((await second.done)[0]).toMatchObject({ ok: true });
    expect(second.recorded.asked.filter((request) => request.path === "graphql").map((request) => request.graphql!.variables.ids)).toEqual([["I1", "P2"]]);
    withStore((store) => {
      const issue = store.mirror.findMirrored("issue", "I1")!;
      expect(store.history(issue.id).at(-1)).toMatchObject({ actor: { ...SYNCER, remote: "alice" }, data: { state: "closed" } });
      const pullRequest = store.mirror.findMirrored("pull_request", "P2")!;
      expect(store.history(pullRequest.id).at(-1)).toMatchObject({ actor: { ...SYNCER, remote: "bob" }, data: { state: "merged" } });
      expect(pullRequest).toMatchObject({ closes: "[1]", review_decision: "approved", checks: "success" });
    });
    expect(detailsRow()).toBeNull();
  });

  test("a poll that changed nothing makes no batched ask", async () => {
    await poll(remoteLists([raw.issue("open", "2026-11-27T00:00:00Z")], [raw.pull("open", "2026-11-27T00:00:00Z")], graphqlStandIn({ P2: pullRequestNode() }))).done;
    const before = eventCount();
    const again = poll(nothingChanged());
    expect((await again.done)[0]).toMatchObject({ ok: true, changed: false });
    expect(again.recorded.asked.some((request) => request.path === "graphql")).toBe(false);
    expect(eventCount()).toBe(before);
  });

  test("a failed batched ask leaves the fold in place, is kept on sync_state, and the next poll asks again and names the account", async () => {
    await poll(remoteLists([raw.issue("open", "2026-11-27T00:00:00Z")], [], graphqlStandIn())).done;
    const down: Answer = { sent: true, status: 502, headers: {}, body: JSON.stringify({ message: "Bad Gateway" }) };
    const failed = poll(remoteLists([raw.issue("closed", "2026-11-28T00:00:00Z")], [], down));
    expect((await failed.done)[0]).toMatchObject({ ok: true, count: { updated: 1 } });
    const id = withStore((store) => store.mirror.findMirrored("issue", "I1")!.id);
    withStore((store) => {
      expect(store.getIssue(id)!.state).toBe("closed");
      expect(store.history(id).at(-1)!.actor).toEqual(SYNCER);
    });
    expect(detailsRow()).toMatchObject({ lastError: expect.stringContaining("failed: the remote answered 502"), resume: JSON.stringify([{ kind: "issue", remoteId: "I1", close: true }]) });

    // The lists say nothing changed; only what was missed is asked for again.
    const again = poll([["graphql", graphqlStandIn({ I1: issueNode("alice") })], ...nothingChanged()]);
    expect((await again.done)[0]).toMatchObject({ ok: true });
    expect(again.recorded.asked.filter((request) => request.path === "graphql").map((request) => request.graphql!.variables.ids)).toEqual([["I1"]]);
    withStore((store) => {
      const events = store.history(id);
      expect(events.filter((event) => event.data.state === "closed")).toHaveLength(1);
      expect(events.at(-1)!.actor).toEqual({ ...SYNCER, remote: "alice" });
    });
    expect(detailsRow()).toMatchObject({ lastError: null, resume: null, waitUntil: null });

    // Nothing missed any more: the next poll asks nothing.
    const quiet = poll(nothingChanged());
    await quiet.done;
    expect(quiet.recorded.asked.some((request) => request.path === "graphql")).toBe(false);
  });

  test("a rate-limited batched ask keeps the remote's wait on sync_state, and the next poll waits for it", async () => {
    const limited: Answer = { sent: true, status: 403, headers: { "retry-after": "600" }, body: JSON.stringify({ message: "secondary rate limit" }) };
    const first = poll(remoteLists([raw.issue("open", "2026-11-27T00:00:00Z")], [raw.pull("open", "2026-11-27T00:00:00Z")], limited), "2026-11-30T00:00:00Z");
    const [outcome] = await first.done;
    expect(outcome).toMatchObject({ ok: true });
    withStore((store) => expect(store.mirror.findMirrored("pull_request", "P2")).toMatchObject({ state: "open", closes: "[]", review_decision: null }));
    expect(detailsRow()).toMatchObject({ waitUntil: "2026-11-30T00:10:00.000Z", lastError: expect.stringContaining("rate_limited") });

    const held = poll(nothingChanged(), "2026-11-30T00:05:00Z");
    expect((await held.done)[0]).toMatchObject({ ok: false, cannot: "held" });
    expect(held.recorded.asked).toEqual([]);
  });

  test("syncProject never throws when the batched ask itself throws", async () => {
    const throwing: Recording = () => {
      throw new Error("the stand-in broke");
    };
    const [outcome] = await poll(remoteLists([raw.issue("open", "2026-11-27T00:00:00Z")], [raw.pull("open", "2026-11-27T00:00:00Z")], throwing)).done;
    expect(outcome).toMatchObject({ ok: true });
    expect(detailsRow()).toMatchObject({ lastError: expect.stringContaining("the stand-in broke") });
  });
});

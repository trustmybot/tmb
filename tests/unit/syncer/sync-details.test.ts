// The syncer's batched ask (trustmybot/tmb#70): what a list leaves out of the items it showed as
// changed — who closed or merged one, and a pull request's closes, review decision and checks —
// asked for in one GraphQL ask, before the fold writes the events. No network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { emptySyncRow } from "../../../src/engine/index.ts";
import { type Answer, type Ask, type Changes, Folder, keptOf, LISTS, readDetails, type Request, syncBriefly, syncProject } from "../../../src/syncer/index.ts";
import type { DetailsWanted } from "../../../src/syncer/fold.ts";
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

  test("a pull request's columns that did not change write only the remote's time, and one that did writes only itself, naming no account", () => {
    withStore((store) => {
      const found = details({ P2: { closedBy: null, closes: [1], reviewDecision: "review_required", checks: "pending" } });
      new Folder(store, ".").fold(pullRequestIs("open"), found);
      const id = store.mirror.findMirrored("pull_request", "P2")!.id;
      expect(store.mirror.findMirrored("pull_request", "P2")).toMatchObject({ closes: "[1]", review_decision: "review_required", checks: "pending" });
      const before = store.history(id).length;
      new Folder(store, ".").fold(pullRequestIs("open", "2026-11-28T00:00:00Z"), found);
      expect(store.history(id)).toHaveLength(before + 1);
      expect(store.history(id).at(-1)!.data).toEqual({ remote_updated_at: "2026-11-28T00:00:00Z" });
      new Folder(store, ".").fold(pullRequestIs("open", "2026-11-29T00:00:00Z"), details({ P2: { closes: [1], reviewDecision: "approved", checks: "pending" } }));
      const last = store.history(id).at(-1)!;
      expect(store.history(id)).toHaveLength(before + 2);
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

  test("the batched ask is for an issue or a pull request the list showed as new or changed, nothing else", () => {
    withStore((store) => {
      const folder = new Folder(store, ".");
      const none = { beforeFold: [], afterFold: [] };
      // A new issue is asked for after the fold, for its links.
      expect(folder.wanted(issueIs("open"))).toEqual({ beforeFold: [], afterFold: [{ kind: "issue", remoteId: "I1", close: false }] });
      // A new pull request is asked for after the fold.
      expect(folder.wanted(pullRequestIs("open"))).toEqual({ beforeFold: [], afterFold: [{ kind: "pull_request", remoteId: "P2", close: false }] });
      folder.fold({ ...issueIs("open"), pullRequests: pullRequestIs("open").pullRequests });
      // Nothing changed: the same items listed again are not asked for.
      expect(folder.wanted({ ...issueIs("open"), pullRequests: pullRequestIs("open").pullRequests })).toEqual(none);
      // A held item that changed is asked for before the fold.
      expect(folder.wanted(issueIs("closed", "2026-11-28T00:00:00Z"))).toEqual({ beforeFold: [{ kind: "issue", remoteId: "I1", close: true }], afterFold: [] });
      expect(folder.wanted(issueIs("open", "2026-11-28T00:00:00Z"))).toEqual({ beforeFold: [{ kind: "issue", remoteId: "I1", close: false }], afterFold: [] });
      expect(folder.wanted(pullRequestIs("merged", "2026-11-28T00:00:00Z"))).toEqual({ beforeFold: [{ kind: "pull_request", remoteId: "P2", close: true }], afterFold: [] });
      expect(folder.wanted(pullRequestIs("open", "2026-11-28T00:00:00Z"))).toEqual({ beforeFold: [{ kind: "pull_request", remoteId: "P2", close: false }], afterFold: [] });
    });
  });

  test("a new pull request asked for after the fold gets its closes, review decision and checks from settle, naming no account", () => {
    withStore((store) => {
      const folder = new Folder(store, ".");
      folder.fold(pullRequestIs("open"));
      const id = store.mirror.findMirrored("pull_request", "P2")!.id;
      folder.settle([{ kind: "pull_request", remoteId: "P2", close: false }], details({ P2: { closes: [3], reviewDecision: "approved", checks: "success" } }));
      expect(store.mirror.findMirrored("pull_request", "P2")).toMatchObject({ closes: "[3]", review_decision: "approved", checks: "success" });
      expect(store.history(id).at(-1)!.actor).toEqual(SYNCER);
    });
  });

  test("an account an earlier ask missed is named by one later event that changes no state", () => {
    withStore((store) => {
      new Folder(store, ".").fold(issueIs("open"));
      new Folder(store, ".").fold(issueIs("closed", "2026-11-28T00:00:00Z"));
      const id = store.mirror.findMirrored("issue", "I1")!.id;
      expect(store.history(id).at(-1)!.actor).toEqual(SYNCER);
      new Folder(store, ".").settle([{ kind: "issue", remoteId: "I1", close: true }], details({ I1: { closedBy: "alice" } }));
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

describe("a batch the remote rejects whole", () => {
  /** GitHub's answer to a query it rejects whole because of one id: errors naming it, and no data. */
  const rejectedWhole = (bad: string): Answer => ({ sent: true, status: 200, headers: {}, body: JSON.stringify({ errors: [{ type: "NOT_FOUND", message: `Could not resolve '${bad}': malformed id` }] }) });
  /** Answers every id, unless the batch holds one of `bad`: then the whole query is rejected. */
  const rejecting = (bad: readonly string[], asked: string[][] = []): Ask => {
    const stand = graphqlStandIn();
    return async (request) => {
      const ids = request.graphql!.variables.ids as string[];
      asked.push(ids);
      const found = ids.find((id) => bad.includes(id));
      return found === undefined ? stand(request) : rejectedWhole(found);
    };
  };

  for (const at of [0, 37, 99]) {
    test(`is split in halves until the rejected id is alone (at ${at} of 100): the others are answered, it is rejected and not missed, in about log2(100) extra asks`, async () => {
      const ids = Array.from({ length: 100 }, (_, index) => `I${index}`);
      const asked: string[][] = [];
      const answer = await readDetails({ repo: REPO, ask: rejecting([ids[at]!], asked), ids });
      expect(answer.failure).toBeNull();
      expect(answer.missed).toEqual([]);
      expect(answer.rejected).toEqual([{ id: ids[at]!, why: expect.stringContaining(`Could not resolve '${ids[at]}'`) }]);
      // Every other id was asked in a batch that was answered.
      const answeredIds = new Set(asked.filter((batch) => !batch.includes(ids[at]!)).flat());
      expect(ids.filter((id) => id !== ids[at] && !answeredIds.has(id))).toEqual([]);
      expect(answer.requests - 1).toBeLessThanOrEqual(2 * Math.ceil(Math.log2(100)));
      // One after another: each split asks a half, never the whole again.
      expect(asked.slice(1).every((batch) => batch.length <= 50)).toBe(true);
    });
  }

  test("two rejected ids in one batch are each rejected alone: the second within the bound, or at the next ask, and none answered is missed", async () => {
    const ids = Array.from({ length: 10 }, (_, index) => `I${index}`);
    const first = await readDetails({ repo: REPO, ask: rejecting(["I2", "I7"]), ids });
    expect(first.requests - 1).toBeLessThanOrEqual(2 * Math.ceil(Math.log2(10)));
    // Out of asks before I7 was alone: it and the ids not answered stay missed, nothing more is dropped.
    expect(first.rejected.map((entry) => entry.id)).toEqual(["I2"]);
    expect(first.failure).toMatchObject({ cannot: "failed" });
    expect(first.missed).toContain("I7");
    const next = await readDetails({ repo: REPO, ask: rejecting(["I2", "I7"]), ids: first.missed });
    expect(next).toMatchObject({ missed: [], failure: null, rejected: [{ id: "I7" }] });
  });

  /** Times out, as GitHub does, every query that asks for more than `most` ids, and answers the others. */
  const timingOutOver = (most: number, asked: string[][] = []): Ask => {
    const stand = graphqlStandIn();
    return async (request) => {
      const ids = request.graphql!.variables.ids as string[];
      asked.push(ids);
      return ids.length > most ? { sent: true, status: 200, headers: {}, body: JSON.stringify({ data: null, errors: [{ message: "Timeout on validation of query" }] }) } : stand(request);
    };
  };

  test("a one-off timeout drops nothing: both halves answer, and every id is answered", async () => {
    const ids = Array.from({ length: 8 }, (_, index) => `P${index}`);
    const stand = graphqlStandIn();
    let calls = 0;
    const ask: Ask = async (request) =>
      ++calls === 1 ? { sent: true, status: 200, headers: {}, body: JSON.stringify({ data: null, errors: [{ message: "Something went wrong while executing your query. This may be the result of a timeout" }] }) } : stand(request);
    const answer = await readDetails({ repo: REPO, ask, ids });
    expect(answer).toMatchObject({ missed: [], failure: null, rejected: [], requests: 3 });
  });

  test("a failure by size drops nothing: the asks stay within the bound, and every id not answered stays missed", async () => {
    const ids = Array.from({ length: 100 }, (_, index) => `P${index}`);
    const asked: string[][] = [];
    const answer = await readDetails({ repo: REPO, ask: timingOutOver(4, asked), ids });
    expect(answer.rejected).toEqual([]);
    expect(answer.failure).toMatchObject({ cannot: "failed", why: expect.stringContaining("Timeout on validation of query") });
    // The batch's own ask, then at most two halves for each level of log2(100).
    expect(answer.requests).toBe(asked.length);
    expect(answer.requests).toBeLessThanOrEqual(1 + 2 * Math.ceil(Math.log2(100)));
    const answeredIds = new Set(asked.filter((batch) => batch.length <= 4).flat());
    expect(answer.missed).toEqual(ids.filter((id) => !answeredIds.has(id)));
    expect(answer.missed.length).toBeGreaterThan(0);
  });

  test("a failure by size stops at the batch it hit: the next batches are missed, never dropped", async () => {
    const ids = Array.from({ length: 150 }, (_, index) => `P${index}`);
    const answer = await readDetails({ repo: REPO, ask: timingOutOver(4), ids });
    expect(answer.rejected).toEqual([]);
    expect(answer.missed).toEqual(expect.arrayContaining(ids.slice(100)));
  });

  test("a batch of one id the remote rejects drops that id with its error, and asks the next batch", async () => {
    const ids = [...Array.from({ length: 100 }, (_, index) => `I${index}`), "BAD"];
    const asked: string[][] = [];
    const answer = await readDetails({ repo: REPO, ask: rejecting(["BAD"], asked), ids });
    expect(asked).toHaveLength(2);
    expect(answer).toMatchObject({ missed: [], failure: null, rejected: [{ id: "BAD" }] });
  });

  /** GitHub's answer to a query it rejects whole with `errors`, and no data. */
  const failedWhole = (errors: Record<string, unknown>[]): Answer => ({ sent: true, status: 200, headers: {}, body: JSON.stringify({ data: null, errors }) });

  test("a lone id failed whole by a timeout, which names no node, is neither answered nor rejected: it stays missed and the asking fails", async () => {
    const timeout = failedWhole([{ message: "Something went wrong while executing your query. This may be the result of a timeout" }]);
    const asked: string[][] = [];
    const answer = await readDetails({ repo: REPO, ask: async (request) => (asked.push(request.graphql!.variables.ids as string[]), timeout), ids: ["I1"] });
    expect(asked).toEqual([["I1"]]);
    expect(answer).toMatchObject({ missed: ["I1"], rejected: [], failure: { cannot: "failed", why: expect.stringContaining("1 not answered") } });
  });

  test("ids narrowed to one by a split and failed whole by a timeout stay missed, never rejected", async () => {
    const timeout = failedWhole([{ message: "Timeout on validation of query" }]);
    const ids = ["I1", "I2", "I3", "I4"];
    const answer = await readDetails({ repo: REPO, ask: async () => timeout, ids });
    expect(answer.rejected).toEqual([]);
    expect(answer.missed).toEqual(ids);
    expect(answer.failure).toMatchObject({ cannot: "failed", why: expect.stringContaining("Timeout on validation of query") });
  });

  for (const [name, error] of [
    ["a NOT_FOUND type", { type: "NOT_FOUND", message: "Could not resolve to a node with the global id of 'I1'" }],
    ["a FORBIDDEN type", { type: "FORBIDDEN", message: "Resource not accessible by integration" }],
    ["a path into nodes", { path: ["nodes", 0], message: "Something about this node went wrong" }],
  ] as const) {
    test(`a lone id failed whole by an error naming it, by ${name}, is rejected with the error's text`, async () => {
      const answer = await readDetails({ repo: REPO, ask: async () => failedWhole([error]), ids: ["I1"] });
      expect(answer).toMatchObject({ missed: [], failure: null, rejected: [{ id: "I1", why: expect.stringContaining(error.message) }] });
    });

    test(`an id narrowed to one by a split and failed whole by ${name} is rejected with the error's text, and the others answered`, async () => {
      const stand = graphqlStandIn();
      const ask: Ask = async (request) => ((request.graphql!.variables.ids as string[]).includes("I3") ? failedWhole([error]) : stand(request));
      const answer = await readDetails({ repo: REPO, ask, ids: ["I1", "I2", "I3", "I4"] });
      expect(answer).toMatchObject({ missed: [], failure: null, rejected: [{ id: "I3", why: expect.stringContaining(error.message) }] });
    });
  }

  test("a rate limit during the split stops at once, and every id not answered is missed", async () => {
    const reset = Date.parse("2026-11-30T01:00:00Z") / 1000;
    const limited: Answer = { sent: true, status: 200, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) }, body: JSON.stringify({ errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] }) };
    const asked: string[][] = [];
    const ids = Array.from({ length: 150 }, (_, index) => `I${index}`);
    const ask: Ask = async (request) => {
      asked.push(request.graphql!.variables.ids as string[]);
      return asked.length === 1 ? rejectedWhole("I3") : limited;
    };
    const answer = await readDetails({ repo: REPO, ask, ids, now: new Date("2026-11-30T00:00:00Z") });
    expect(asked).toHaveLength(2);
    expect(answer.missed).toEqual(ids);
    expect(answer.rejected).toEqual([]);
    expect(answer.failure).toMatchObject({ cannot: "rate_limited", waitUntil: "2026-11-30T01:00:00.000Z" });
  });

  test("a null node beside NOT_FOUND is no rejection: nothing is split", async () => {
    const asked: string[][] = [];
    const stand = graphqlStandIn({ I1: issueNode("alice") });
    const answer = await readDetails({ repo: REPO, ask: async (request) => (asked.push(request.graphql!.variables.ids as string[]), stand(request)), ids: ["I1", "GONE"] });
    expect(asked).toHaveLength(1);
    expect(answer).toMatchObject({ missed: [], failure: null, rejected: [] });
  });
});

describe("a remote without an issue's parent or blocked-by fields", () => {
  const undefinedField = (field: string, type = "Issue", extensions = true): Answer => ({
    sent: true,
    status: 200,
    headers: {},
    body: JSON.stringify({
      errors: [
        {
          path: ["query", "nodes", `... on ${type}`, field],
          ...(extensions ? { extensions: { code: "undefinedField", typeName: type, fieldName: field } } : {}),
          locations: [{ line: 7, column: 7 }],
          message: `Field '${field}' doesn't exist on type '${type}'`,
        },
      ],
    }),
  });

  /** A GitHub Enterprise Server without the link fields: a query that asks `field` is rejected whole, any other is answered from `nodes`. */
  function enterpriseServer(nodes: Record<string, Record<string, unknown>>, rejection: Answer): { ask: Ask; queries: string[] } {
    const queries: string[] = [];
    const stand = graphqlStandIn(nodes);
    const ask: Ask = async (request) => {
      const query = request.graphql!.query;
      queries.push(query);
      return /\bparent\b|\bblockedBy\b/.test(query) ? rejection : stand(request);
    };
    return { ask, queries };
  }

  const nodes = { I1: issueNode("alice"), P2: pullRequestNode({ state: "MERGED", mergedBy: "bob", closes: [1, 7], reviewDecision: "APPROVED", checks: "SUCCESS" }) };

  for (const [name, rejection] of [
    ["parent, by the error's extensions", undefinedField("parent")],
    ["blockedBy, by the error's message alone", undefinedField("blockedBy", "Issue", false)],
  ] as const) {
    test(`an error that Issue has no field ${name} is asked once more without the link fields, and that answer is read`, async () => {
      const { ask, queries } = enterpriseServer(nodes, rejection);
      const answer = await readDetails({ repo: REPO, ask, ids: ["I1", "P2"] });
      expect(queries).toHaveLength(2);
      expect(queries[1]).not.toMatch(/\bparent\b|\bblockedBy\b/);
      expect(answer).toMatchObject({ missed: [], failure: null, rejected: [], requests: 2 });
      expect(answer.found.get("I1")).toEqual({ remoteId: "I1", closedBy: "alice" });
      expect(answer.found.get("P2")).toEqual({ remoteId: "P2", closedBy: "bob", closes: [1, 7], reviewDecision: "approved", checks: "success" });
    });
  }

  test("the answer without the link fields is folded: the issue's closedBy, and the pull request's closedBy, closes, review decision and checks", async () => {
    const { ask } = enterpriseServer(nodes, undefinedField("parent"));
    const found = (await readDetails({ repo: REPO, ask, ids: ["I1", "P2"] })).found;
    withStore((store) => {
      new Folder(store, ".").fold(issueIs("open"));
      new Folder(store, ".").fold(pullRequestIs("open"));
      new Folder(store, ".").fold(issueIs("closed", "2026-11-28T00:00:00Z"), found);
      new Folder(store, ".").fold(pullRequestIs("merged", "2026-11-28T00:00:00Z"), found);
      const issue = store.mirror.findMirrored("issue", "I1")!.id;
      expect(store.history(issue).at(-1)).toMatchObject({ actor: { ...SYNCER, remote: "alice" }, data: { state: "closed" } });
      const pull = store.mirror.findMirrored("pull_request", "P2")!.id;
      expect(store.history(pull).at(-1)).toMatchObject({ actor: { ...SYNCER, remote: "bob" }, data: { state: "merged", closes: [1, 7], review_decision: "approved", checks: "success" } });
      expect(store.mirror.findMirrored("pull_request", "P2")).toMatchObject({ closes: "[1,7]", review_decision: "approved", checks: "success" });
    });
  });

  test("every later batch of the same call is asked without the link fields, with no rejection first", async () => {
    const many = Object.fromEntries(Array.from({ length: 150 }, (_, at) => [`I${at}`, issueNode(null)]));
    const { ask, queries } = enterpriseServer(many, undefinedField("parent"));
    const answer = await readDetails({ repo: REPO, ask, ids: Object.keys(many) });
    expect(queries).toHaveLength(3);
    expect(answer).toMatchObject({ missed: [], failure: null, requests: 3 });
  });

  test("a remote that rejects the query without the link fields too is asked no third time for it: the batch fails, and its id, not named, stays missed", async () => {
    const rejection = undefinedField("parent");
    const asked: string[] = [];
    const answer = await readDetails({ repo: REPO, ask: async (request) => (asked.push(request.graphql!.query), rejection), ids: ["I1"] });
    expect(asked).toHaveLength(2);
    expect(answer).toMatchObject({ found: new Map(), missed: ["I1"], rejected: [], failure: { cannot: "failed" } });
  });

  for (const [name, rejection] of [
    ["a field other than parent or blockedBy on Issue", undefinedField("title")],
    ["parent on a type other than Issue", undefinedField("parent", "PullRequest")],
    ["a timeout", { sent: true, status: 200, headers: {}, body: JSON.stringify({ errors: [{ message: "Something went wrong while executing your query. This may be the result of a timeout." }] }) } as Answer],
  ] as const) {
    test(`any other GraphQL error, ${name}, fails the ask as before, with no second ask, and the id, not named, stays missed`, async () => {
      const asked: string[] = [];
      const answer = await readDetails({ repo: REPO, ask: async (request) => (asked.push(request.graphql!.query), rejection), ids: ["I1"] });
      expect(asked).toEqual([asked[0]!]);
      expect(asked[0]).toContain("parent { id }");
      expect(answer).toMatchObject({ found: new Map(), missed: ["I1"], requests: 1, rejected: [], failure: { why: expect.stringContaining("held no nodes") } });
    });
  }

  test("any other GraphQL error on a batch of several ids is split in halves as before, never asked without the link fields", async () => {
    const rejection = undefinedField("title");
    const asked: string[] = [];
    const answer = await readDetails({ repo: REPO, ask: async (request) => (asked.push(request.graphql!.query), rejection), ids: ["I1", "I2"] });
    expect(asked).toHaveLength(3);
    expect(asked.every((query) => query.includes("parent { id }"))).toBe(true);
    // Each id alone is failed by an error that does not name it: neither is dropped.
    expect(answer).toMatchObject({ missed: ["I1", "I2"], rejected: [] });
  });
});

describe("the details row's wait", () => {
  test("holds back only the batched ask: the lists' kept state names no wait, a list's own wait still does", () => {
    const wait = "2026-11-30T00:10:00.000Z";
    const details = { ...emptySyncRow(REMOTE, DETAILS_ROW), waitUntil: wait };
    const issues = { ...emptySyncRow(REMOTE, "issues"), tag: "t" };
    expect(keptOf([details, issues])).toMatchObject({ waitUntil: null, lists: { issues: { tag: "t" } } });
    expect(keptOf([details, { ...issues, waitUntil: wait }]).waitUntil).toBe(wait);
  });

  test("does not refuse the claim on the lists, and a list's own wait does", () => {
    withStore((store) => {
      store.mirror.remoteOf({ kind: "tmb", source: "syncer" }, REMOTE, ".");
      store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, DETAILS_ROW), waitUntil: "2026-11-30T00:10:00.000Z" });
      const lists = ["issues", "comments", "review_comments", "pull_requests", "milestones"];
      expect(store.mirror.claim(REMOTE, lists, "a", "2026-11-30T00:02:00.000Z", "2026-11-30T00:00:00.000Z", true)).toBeNull();
      store.mirror.releaseClaims("a");
      store.mirror.putSyncRow({ ...store.mirror.syncRows(REMOTE).find((row) => row.list === "issues")!, waitUntil: "2026-11-30T00:10:00.000Z", claimUntil: null });
      expect(store.mirror.claim(REMOTE, lists, "b", "2026-11-30T00:02:00.000Z", "2026-11-30T00:00:00.000Z", true)).toMatchObject({ held: "wait" });
    });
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
/** The details the row keeps to ask again, as the syncer writes them. */
const resumeOf = (): DetailsWanted[] => JSON.parse(detailsRow()!.resume!) as DetailsWanted[];
const poll = (answers: [string, Recording][], now?: string) => {
  const recorded = recordedAsk(answers);
  return { recorded, done: syncProject(dir, { askFor: () => recorded.ask, force: true, ...(now === undefined ? {} : { now: () => new Date(now) }) }) };
};

describe("one poll with the batched ask", () => {
  test("a close and a merge on the remote are written by events naming who did them, from one batched ask for the changed items", async () => {
    const first = poll(remoteLists([raw.issue("open", "2026-11-27T00:00:00Z")], [raw.pull("open", "2026-11-27T00:00:00Z")], graphqlStandIn({ I1: issueNode(null), P2: pullRequestNode() })));
    expect((await first.done)[0]).toMatchObject({ ok: true });
    const graphql = first.recorded.asked.filter((request) => request.path === "graphql");
    // The new issue, for its links, and the new pull request are asked for in one ask after the fold.
    expect(graphql.map((request) => request.graphql!.variables.ids)).toEqual([["I1", "P2"]]);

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
    // The new pull request was kept as pending before the ask after the fold; nothing is missed now.
    expect(detailsRow()).toMatchObject({ resume: null, lastError: null, waitUntil: null });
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

  test("a rate-limited batched ask keeps the remote's wait on its own row: the next poll reads the lists but makes no batched ask until the wait ends", async () => {
    const limited: Answer = { sent: true, status: 403, headers: { "retry-after": "600" }, body: JSON.stringify({ message: "secondary rate limit" }) };
    const first = poll(remoteLists([raw.issue("open", "2026-11-27T00:00:00Z")], [raw.pull("open", "2026-11-27T00:00:00Z")], limited), "2026-11-30T00:00:00Z");
    const [outcome] = await first.done;
    expect(outcome).toMatchObject({ ok: true });
    withStore((store) => expect(store.mirror.findMirrored("pull_request", "P2")).toMatchObject({ state: "open", closes: "[]", review_decision: null }));
    expect(detailsRow()).toMatchObject({ waitUntil: "2026-11-30T00:10:00.000Z", lastError: expect.stringContaining("rate_limited") });
    withStore((store) => {
      for (const row of store.mirror.syncRows(REMOTE).filter((each) => each.list !== DETAILS_ROW && each.list !== "failed_checks")) expect(row.waitUntil).toBeNull();
    });

    // Inside the wait: the lists are read and folded, the batched ask is not made, and what it is for stays missed.
    const held = poll(remoteLists([raw.issue("closed", "2026-11-28T00:00:00Z")], [raw.pull("open", "2026-11-27T00:00:00Z")], graphqlStandIn({ I1: issueNode("alice"), P2: pullRequestNode() })), "2026-11-30T00:05:00Z");
    expect((await held.done)[0]).toMatchObject({ ok: true });
    expect(held.recorded.asked.some((request) => request.path.includes("/issues"))).toBe(true);
    expect(held.recorded.asked.some((request) => request.path === "graphql")).toBe(false);
    withStore((store) => expect(store.mirror.findMirrored("issue", "I1")).toMatchObject({ state: "closed" }));
    expect(detailsRow()).toMatchObject({ waitUntil: "2026-11-30T00:10:00.000Z" });
    expect(resumeOf().map((entry) => entry.remoteId).sort()).toEqual(["I1", "P2"]);

    // Once the wait ends, the batched ask is made again and fills in what it missed.
    const after = poll([["graphql", graphqlStandIn({ I1: issueNode("alice"), P2: pullRequestNode({ closes: [1], reviewDecision: "APPROVED" }) })], ...nothingChanged()], "2026-11-30T00:11:00Z");
    expect((await after.done)[0]).toMatchObject({ ok: true });
    expect(after.recorded.asked.filter((request) => request.path === "graphql")).toHaveLength(1);
    withStore((store) => {
      expect(store.mirror.findMirrored("pull_request", "P2")).toMatchObject({ closes: "[1]", review_decision: "approved" });
      const issue = store.mirror.findMirrored("issue", "I1")!;
      expect(store.history(issue.id).at(-1)!.actor).toEqual({ ...SYNCER, remote: "alice" });
    });
    expect(detailsRow()).toMatchObject({ resume: null, waitUntil: null, lastError: null });
  });

  test("syncProject never throws when the batched ask itself throws", async () => {
    const throwing: Recording = () => {
      throw new Error("the stand-in broke");
    };
    const [outcome] = await poll(remoteLists([raw.issue("open", "2026-11-27T00:00:00Z")], [raw.pull("open", "2026-11-27T00:00:00Z")], throwing)).done;
    expect(outcome).toMatchObject({ ok: true });
    expect(detailsRow()).toMatchObject({ lastError: expect.stringContaining("the stand-in broke") });
  });

  test("a first import folds every list before any batched ask", async () => {
    const first = poll(remoteLists([raw.issue("open", "2026-11-27T00:00:00Z")], [raw.pull("open", "2026-11-27T00:00:00Z")], graphqlStandIn({ P2: pullRequestNode({ closes: [1], checks: "SUCCESS" }) })));
    expect((await first.done)[0]).toMatchObject({ ok: true });
    const paths = first.recorded.asked.map((request) => request.path);
    const firstGraphql = paths.indexOf("graphql");
    expect(firstGraphql).toBeGreaterThanOrEqual(0);
    expect(paths.slice(firstGraphql + 1).every((path) => path.includes("/commits?") || path.includes("/check-runs?"))).toBe(true);
    expect(paths.slice(0, firstGraphql).every((path) => path !== "graphql")).toBe(true);
    // The new pull request's columns came in through settle after the fold.
    withStore((store) => expect(store.mirror.findMirrored("pull_request", "P2")).toMatchObject({ closes: "[1]", checks: "success" }));
  });

  test("a time-limited sync that runs out during the batched ask keeps the folded lists, and the unasked items are missed for the next poll", async () => {
    let release: (answer: Answer) => void = () => {};
    const hanging = new Promise<Answer>((resolve) => void (release = resolve));
    const lists = recordedAsk(remoteLists([raw.issue("open", "2026-11-27T00:00:00Z")], [raw.pull("open", "2026-11-27T00:00:00Z")], graphqlStandIn()));
    const ask: Ask = (request) => (request.path === "graphql" ? hanging : lists.ask(request));
    const brief = await syncBriefly(dir, 200, { askFor: () => ask, force: true });
    expect(brief.ended()).toBe(false);
    expect(brief.giveUp()).toBe(true);
    // Given up mid-ask: the lists are folded and kept, and the new pull request waits as missed.
    withStore((store) => {
      expect(store.mirror.findMirrored("issue", "I1")).not.toBeNull();
      expect(store.mirror.findMirrored("pull_request", "P2")).not.toBeNull();
      const rows = store.mirror.syncRows(REMOTE);
      expect(rows.find((row) => row.list === "issues")!.tag).not.toBeNull();
      expect(rows.find((row) => row.list === "pull_requests")!.since).toBe("2026-11-27T00:00:00Z");
    });
    expect(resumeOf()).toEqual([{ kind: "issue", remoteId: "I1", close: false }, { kind: "pull_request", remoteId: "P2", close: false }]);
    // Given up with its claim, it leaves no floor on the lists: the next read, even one not forced, polls at once.
    const noFloor = () =>
      withStore((store) => {
        for (const row of store.mirror.syncRows(REMOTE).filter((each) => each.list !== DETAILS_ROW)) expect(row).toMatchObject({ claimedBy: null, claimUntil: null });
      });
    noFloor();
    // The process ends here; the ask it gave up never answers, and nothing it does after puts a floor back.
    release({ sent: false, why: "no_network", said: "aborted" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    noFloor();
    withStore((store) => expect(store.mirror.claim(REMOTE, LISTS, "next", "2026-12-31T00:00:00.000Z", new Date().toISOString(), false)).toBeNull());
    withStore((store) => store.mirror.releaseClaims("next"));

    const next = poll([["graphql", graphqlStandIn({ I1: issueNode(null), P2: pullRequestNode({ reviewDecision: "APPROVED" }) })], ...nothingChanged()]);
    expect((await next.done)[0]).toMatchObject({ ok: true });
    expect(next.recorded.asked.filter((request) => request.path === "graphql").map((request) => request.graphql!.variables.ids)).toEqual([["I1", "P2"]]);
    withStore((store) => expect(store.mirror.findMirrored("pull_request", "P2")).toMatchObject({ review_decision: "approved" }));
    expect(detailsRow()).toMatchObject({ resume: null, lastError: null });
  });

  test("a pull request missed with close:true keeps close:true when asked again with close:false, and the merge is then named", async () => {
    await poll(remoteLists([raw.issue("open", "2026-11-27T00:00:00Z")], [raw.pull("open", "2026-11-27T00:00:00Z")], graphqlStandIn({ P2: pullRequestNode() }))).done;
    const down: Answer = { sent: true, status: 502, headers: {}, body: JSON.stringify({ message: "Bad Gateway" }) };
    await poll(remoteLists([raw.issue("open", "2026-11-27T00:00:00Z")], [raw.pull("merged", "2026-11-28T00:00:00Z")], down)).done;
    expect(resumeOf()).toEqual([{ kind: "pull_request", remoteId: "P2", close: true }]);
    // Changed again but still merged: asked before the fold with close:false, and missed again.
    const again = poll(remoteLists([raw.issue("open", "2026-11-27T00:00:00Z")], [raw.pull("merged", "2026-11-29T00:00:00Z")], down));
    expect((await again.done)[0]).toMatchObject({ ok: true });
    expect(again.recorded.asked.filter((request) => request.path === "graphql").map((request) => request.graphql!.variables.ids)).toEqual([["P2"]]);
    expect(resumeOf()).toEqual([{ kind: "pull_request", remoteId: "P2", close: true }]);
    const answered = poll([["graphql", graphqlStandIn({ P2: pullRequestNode({ state: "MERGED", mergedBy: "bob" }) })], ...nothingChanged()]);
    expect((await answered.done)[0]).toMatchObject({ ok: true });
    withStore((store) => {
      const pullRequest = store.mirror.findMirrored("pull_request", "P2")!;
      expect(store.history(pullRequest.id).at(-1)!.actor).toEqual({ ...SYNCER, remote: "bob" });
    });
    expect(detailsRow()).toMatchObject({ resume: null });
  });

  test("a poll holds its claim through the ask after the fold: another poll, even forced, is held until it ends", async () => {
    let release: (answer: Answer) => void = () => {};
    const hanging = new Promise<Answer>((resolve) => void (release = resolve));
    const lists = recordedAsk(remoteLists([raw.issue("open", "2026-11-27T00:00:00Z")], [raw.pull("open", "2026-11-27T00:00:00Z")], graphqlStandIn()));
    const first = syncProject(dir, { askFor: () => (request) => (request.path === "graphql" ? hanging : lists.ask(request)), force: true, by: "first" });
    while (detailsRow()?.resume == null) await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await syncProject(dir, { askFor: () => recordedAsk(nothingChanged()).ask, force: true, by: "second" });
    expect(second[0]).toMatchObject({ ok: false, cannot: "held", why: expect.stringContaining("claimed") });
    release(graphqlStandIn({ P2: pullRequestNode() })({ host: "github.com", path: "graphql", graphql: { query: "", variables: { ids: ["P2"] } } }));
    expect((await first)[0]).toMatchObject({ ok: true });
    // Once it ends, its claim is given back and its end stays as the floor.
    withStore((store) => {
      for (const row of store.mirror.syncRows(REMOTE).filter((each) => each.list !== DETAILS_ROW && each.list !== "failed_checks")) {
        expect(row.claimedBy).toBeNull();
        expect(row.claimUntil).not.toBeNull();
      }
    });
    expect(detailsRow()).toMatchObject({ resume: null });
  });

  test("a poll that starts once another's claim ran out, during that one's ask after the fold, keeps its pending items when the other ends", async () => {
    let releaseFirst: (answer: Answer) => void = () => {};
    const firstHangs = new Promise<Answer>((resolve) => void (releaseFirst = resolve));
    const firstLists = recordedAsk(remoteLists([raw.issue("open", "2026-11-27T00:00:00Z")], [raw.pull("open", "2026-11-27T00:00:00Z")], graphqlStandIn()));
    const first = syncProject(dir, { askFor: () => (request) => (request.path === "graphql" ? firstHangs : firstLists.ask(request)), force: true, by: "first", now: () => new Date("2026-11-30T00:00:00Z") });
    while (detailsRow()?.resume == null) await new Promise((resolve) => setTimeout(resolve, 5));

    // Five minutes on, the first poll's claim has run out: a second one lists a new pull request P3.
    const pullThree = { ...raw.pull("open", "2026-11-29T00:00:00Z"), node_id: "P3", number: 3, html_url: "https://github.com/trustmybot/tmb/pull/3" };
    const secondLists = recordedAsk(remoteLists([raw.issue("open", "2026-11-27T00:00:00Z")], [raw.pull("open", "2026-11-27T00:00:00Z"), pullThree], graphqlStandIn()));
    const secondAsked: string[][] = [];
    const second = syncProject(dir, {
      askFor: () => (request) => (request.path === "graphql" ? (secondAsked.push(request.graphql!.variables.ids as string[]), new Promise<Answer>(() => {})) : secondLists.ask(request)),
      force: true,
      by: "second",
      now: () => new Date("2026-11-30T00:05:00Z"),
    });
    while (secondAsked.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(resumeOf().map((entry) => entry.remoteId).sort()).toEqual(["I1", "P2", "P3"]);

    // The first poll's ask answers P2: P2 leaves the missed list, the second poll's P3 stays.
    releaseFirst(graphqlStandIn({ P2: pullRequestNode() })({ host: "github.com", path: "graphql", graphql: { query: "", variables: { ids: ["P2"] } } }));
    expect((await first)[0]).toMatchObject({ ok: true });
    expect(resumeOf()).toEqual([{ kind: "pull_request", remoteId: "P3", close: false }]);
    void second;
  });

  test("an id the remote rejects even alone leaves the missed list, and its error on the details row names it", async () => {
    await poll(remoteLists([raw.issue("open", "2026-11-27T00:00:00Z")], [raw.pull("open", "2026-11-27T00:00:00Z")], graphqlStandIn({ P2: pullRequestNode() }))).done;
    const stand = graphqlStandIn({ P2: pullRequestNode({ state: "MERGED", mergedBy: "bob" }) });
    const rejectingI1: Recording = (request) =>
      (request.graphql!.variables.ids as string[]).includes("I1") ? { sent: true, status: 200, headers: {}, body: JSON.stringify({ errors: [{ type: "NOT_FOUND", message: "Could not resolve to a node with the global id of 'I1'" }] }) } : stand(request);
    const second = poll(remoteLists([raw.issue("closed", "2026-11-28T00:00:00Z")], [raw.pull("merged", "2026-11-28T00:00:00Z")], rejectingI1));
    expect((await second.done)[0]).toMatchObject({ ok: true });
    withStore((store) => {
      const pullRequest = store.mirror.findMirrored("pull_request", "P2")!;
      expect(store.history(pullRequest.id).at(-1)).toMatchObject({ actor: { ...SYNCER, remote: "bob" }, data: { state: "merged" } });
      expect(store.mirror.findMirrored("issue", "I1")).toMatchObject({ state: "closed" });
    });
    expect(detailsRow()).toMatchObject({ resume: null, lastError: expect.stringContaining("the remote rejected I1") });
  });
});

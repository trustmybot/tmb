// The syncer mirrors the links between issues, parent, blocked-by and duplicate-of, from the remote's batched
// GraphQL ask (trustmybot/tmb#70), as tmb's syncer; a link anyone else wrote stays. No network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { type Answer, type Changes, Folder, readDetails, type RemoteDetails, syncProject } from "../../../src/syncer/index.ts";
import { detailsQuery, toDetails } from "../../../src/syncer/github.ts";
import { changes, dir, graphqlStandIn, issueNode, item, recordedAsk, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const REPO = { host: "github.com", owner: "trustmybot", name: "tmb" };

/** Some of issues A, B, C and D on the remote, numbered 1 to 4, with no pull request nor comment. */
function issues(...names: string[]): Changes {
  const template = changes().issues[0]!;
  return changes({
    comments: [],
    pullRequests: [],
    issues: names.map((name) => {
      const number = "ABCD".indexOf(name) + 1;
      return { ...template, ...item(name, `https://github.com/trustmybot/tmb/issues/${number}`), number, title: `Issue ${name}` };
    }),
  });
}

const found = (entries: Record<string, Partial<RemoteDetails>>): Map<string, RemoteDetails> =>
  new Map(Object.entries(entries).map(([remoteId, details]) => [remoteId, { remoteId, closedBy: null, ...details }]));

const idOf = (store: Store, remoteId: string): string => store.mirror.findMirrored("issue", remoteId)!.id;

/** An issue's live links of its own, as kind, target remote id and who wrote it. */
function linksOf(store: Store, remoteId: string): { kind: string; target: string; by: Actor }[] {
  const id = idOf(store, remoteId);
  const byId = new Map(["A", "B", "C", "D"].flatMap((name) => (store.mirror.findMirrored("issue", name) === null ? [] : [[idOf(store, name), name] as const])));
  return store
    .getIssue(id)!
    .links.filter((link) => link.issueId === id)
    .map((link) => ({ kind: link.kind, target: byId.get(link.targetId) ?? link.targetId, by: link.createdBy }))
    .sort((one, other) => `${one.kind}${one.target}`.localeCompare(`${other.kind}${other.target}`));
}

describe("the batched ask reads an issue's links", () => {
  test("the query asks an issue's parent and its first 50 blocked-by issues, with whether the list goes on", () => {
    expect(detailsQuery()).toContain("parent { id }");
    expect(detailsQuery()).toContain("blockedBy(first: 50) { nodes { id } pageInfo { hasNextPage } }");
  });

  test("a blocked-by list the remote cut off leaves blockedBy out, and a complete one gives it", async () => {
    const ask = recordedAsk([
      [
        "graphql",
        graphqlStandIn({
          B: { ...issueNode(null), parent: { id: "A" }, blockedBy: { nodes: [{ id: "C" }], pageInfo: { hasNextPage: true } } },
          A: { ...issueNode(null), parent: null, blockedBy: { nodes: [{ id: "C" }], pageInfo: { hasNextPage: false } } },
        }),
      ],
    ]).ask;
    const answer = await readDetails({ repo: REPO, ask, ids: ["B", "A"] });
    expect(answer.found.get("B")).toEqual({ remoteId: "B", closedBy: null, parent: "A" });
    expect(answer.found.get("A")).toEqual({ remoteId: "A", closedBy: null, parent: null, blockedBy: ["C"] });
  });

  test("a canned answer gives an issue's parent and blocked-by issues by remote id, and an issue with none an empty list", async () => {
    const ask = recordedAsk([
      [
        "graphql",
        graphqlStandIn({
          B: { ...issueNode(null), parent: { id: "A" }, blockedBy: { nodes: [{ id: "C" }, { id: "D" }] } },
          A: { ...issueNode(null), parent: null, blockedBy: { nodes: [] } },
        }),
      ],
    ]).ask;
    const answer = await readDetails({ repo: REPO, ask, ids: ["B", "A"] });
    expect(answer.found.get("B")).toEqual({ remoteId: "B", closedBy: null, parent: "A", blockedBy: ["C", "D"] });
    expect(answer.found.get("A")).toEqual({ remoteId: "A", closedBy: null, parent: null, blockedBy: [] });
  });

  test("an answer without the link fields leaves them out, so no link is changed", async () => {
    const ask = recordedAsk([["graphql", graphqlStandIn({ B: issueNode(null) })]]).ask;
    const answer = await readDetails({ repo: REPO, ask, ids: ["B"] });
    expect(answer.found.get("B")).toEqual({ remoteId: "B", closedBy: null });
  });
});

describe("the fold writes an issue's links as the syncer", () => {
  test("B with parent A and blocked by C, all held, gets a parent and a blocked_by link written by the syncer", () => {
    withStore((store) => {
      new Folder(store, ".").fold(issues("A", "B", "C"));
      new Folder(store, ".").settle([{ kind: "issue", remoteId: "B", close: false }], found({ B: { parent: "A", blockedBy: ["C"] } }));
      expect(linksOf(store, "B")).toEqual([
        { kind: "blocked_by", target: "C", by: SYNCER },
        { kind: "parent", target: "A", by: SYNCER },
      ]);
    });
  });

  test("a changed issue's links are written by the fold itself, to an issue new in the same answer", () => {
    withStore((store) => {
      new Folder(store, ".").fold(issues("B"));
      const later = issues("A", "B");
      later.issues[1] = { ...later.issues[1]!, remoteUpdatedAt: "2026-11-28T00:00:00Z" };
      new Folder(store, ".").fold(later, found({ B: { parent: "A", blockedBy: [] } }));
      expect(linksOf(store, "B")).toEqual([{ kind: "parent", target: "A", by: SYNCER }]);
    });
  });

  test("a later answer without the blocked-by removes the syncer's link, and the planner's blocked_by on B stays", () => {
    withStore((store) => {
      new Folder(store, ".").fold(issues("A", "B", "C", "D"));
      const folder = new Folder(store, ".");
      folder.settle([{ kind: "issue", remoteId: "B", close: false }], found({ B: { parent: "A", blockedBy: ["C"] } }));
      store.linkIssues(idOf(store, "B"), "blocked_by", idOf(store, "D"), PLANNER);
      new Folder(store, ".").settle([{ kind: "issue", remoteId: "B", close: false }], found({ B: { parent: "A", blockedBy: [] } }));
      expect(linksOf(store, "B")).toEqual([
        { kind: "blocked_by", target: "D", by: PLANNER },
        { kind: "parent", target: "A", by: SYNCER },
      ]);
    });
  });

  test("an answer that leaves a field out keeps that kind's links", () => {
    withStore((store) => {
      new Folder(store, ".").fold(issues("A", "B", "C"));
      new Folder(store, ".").settle([{ kind: "issue", remoteId: "B", close: false }], found({ B: { parent: "A", blockedBy: ["C"] } }));
      new Folder(store, ".").settle([{ kind: "issue", remoteId: "B", close: false }], found({ B: {} }));
      expect(linksOf(store, "B").map((link) => link.kind)).toEqual(["blocked_by", "parent"]);
    });
  });

  test("the same links reported again write no event", () => {
    withStore((store) => {
      new Folder(store, ".").fold(issues("A", "B", "C"));
      const report = found({ B: { parent: "A", blockedBy: ["C"] } });
      new Folder(store, ".").settle([{ kind: "issue", remoteId: "B", close: false }], report);
      const before = store.recentEventKinds(10_000).length;
      new Folder(store, ".").settle([{ kind: "issue", remoteId: "B", close: false }], report);
      expect(store.recentEventKinds(10_000)).toHaveLength(before);
    });
  });

  test("a linked issue the record does not hold is left out without failing", () => {
    withStore((store) => {
      new Folder(store, ".").fold(issues("A", "B"));
      expect(() => new Folder(store, ".").settle([{ kind: "issue", remoteId: "B", close: false }], found({ B: { parent: "ELSEWHERE", blockedBy: ["NOT_HELD", "A"] } }))).not.toThrow();
      expect(linksOf(store, "B")).toEqual([{ kind: "blocked_by", target: "A", by: SYNCER }]);
    });
  });

  test("a link the engine refuses, to itself or two issues blocking each other, is skipped without failing", () => {
    withStore((store) => {
      new Folder(store, ".").fold(issues("A", "B", "C"));
      store.linkIssues(idOf(store, "C"), "blocked_by", idOf(store, "B"), PLANNER);
      expect(() => new Folder(store, ".").settle([{ kind: "issue", remoteId: "B", close: false }], found({ B: { parent: "B", blockedBy: ["C", "A"] } }))).not.toThrow();
      expect(linksOf(store, "B")).toEqual([{ kind: "blocked_by", target: "A", by: SYNCER }]);
    });
  });
});

describe("the issue one duplicates", () => {
  const fold = (store: Store, node: Record<string, unknown>) => new Folder(store, ".").settle([{ kind: "issue", remoteId: "B", close: false }], new Map([["B", toDetails({ id: "B", ...issueNode(null), ...node })!]]));

  test("is a duplicate_of link by the syncer, written once, kept while the answer leaves it out and removed when GitHub drops it", () => {
    withStore((store) => {
      new Folder(store, ".").fold(issues("A", "B"));
      fold(store, { duplicateOf: { id: "A" } });
      expect(linksOf(store, "B")).toEqual([{ kind: "duplicate_of", target: "A", by: SYNCER }]);
      const before = store.recentEventKinds(10_000).length;
      fold(store, { duplicateOf: { id: "A" } });
      fold(store, {});
      expect(store.recentEventKinds(10_000)).toHaveLength(before);
      fold(store, { duplicateOf: null });
      expect(linksOf(store, "B")).toEqual([]);
    });
  });

  test("one the record does not hold is left out, and a duplicate_of the planner wrote stays", () => {
    withStore((store) => {
      new Folder(store, ".").fold(issues("A", "B"));
      store.linkIssues(idOf(store, "B"), "duplicate_of", idOf(store, "A"), PLANNER);
      fold(store, { duplicateOf: { id: "NOT_HELD" } });
      expect(linksOf(store, "B")).toEqual([{ kind: "duplicate_of", target: "A", by: PLANNER }]);
    });
  });

  test("an open one is named as its links are, so a filtered sync can take it in", () => {
    const linked = { id: "D", number: 4, state: "OPEN", repository: { nameWithOwner: "trustmybot/tmb" } };
    expect(toDetails({ id: "B", ...issueNode(null), duplicateOf: linked })!.openLinks).toEqual([{ remoteId: "D", number: 4, repository: "trustmybot/tmb" }]);
  });

  test("the link from a transferred issue to its old row stays, though GitHub reports no duplicate", () => {
    withStore((store) => {
      new Folder(store, ".").fold(issues("A"));
      new Folder(store, ".").replaced("issue", idOf(store, "A"), issues("B").issues[0]!, "2026-12-01T00:00:00Z");
      fold(store, { duplicateOf: null });
      expect(linksOf(store, "B")).toEqual([{ kind: "duplicate_of", target: "A", by: SYNCER }]);
    });
  });
});

describe("a blocked-by list longer than the remote gives at once", () => {
  /** B's details as the remote answers them: blocked by `shown`, and more past them when `more`. */
  async function readB(shown: string[], more: boolean): Promise<Map<string, RemoteDetails>> {
    const node = { ...issueNode(null), parent: null, blockedBy: { nodes: shown.map((id) => ({ id })), pageInfo: { hasNextPage: more } } };
    return (await readDetails({ repo: REPO, ask: recordedAsk([["graphql", graphqlStandIn({ B: node })]]).ask, ids: ["B"] })).found;
  }

  test("an answer cut off after C keeps every blocked_by link B held, D's past the cut too", async () => {
    const cut = await readB(["C"], true);
    withStore((store) => {
      new Folder(store, ".").fold(issues("A", "B", "C", "D"));
      new Folder(store, ".").settle([{ kind: "issue", remoteId: "B", close: false }], found({ B: { blockedBy: ["C", "D"] } }));
      new Folder(store, ".").settle([{ kind: "issue", remoteId: "B", close: false }], cut);
      expect(linksOf(store, "B")).toEqual([
        { kind: "blocked_by", target: "C", by: SYNCER },
        { kind: "blocked_by", target: "D", by: SYNCER },
      ]);
    });
  });

  test("a complete answer without D still removes D's blocked_by link", async () => {
    const complete = await readB(["C"], false);
    withStore((store) => {
      new Folder(store, ".").fold(issues("A", "B", "C", "D"));
      new Folder(store, ".").settle([{ kind: "issue", remoteId: "B", close: false }], found({ B: { blockedBy: ["C", "D"] } }));
      new Folder(store, ".").settle([{ kind: "issue", remoteId: "B", close: false }], complete);
      expect(linksOf(store, "B")).toEqual([{ kind: "blocked_by", target: "C", by: SYNCER }]);
    });
  });
});

describe("one poll mirrors the links", () => {
  const list = (items: unknown[]): Answer => ({ sent: true, status: 200, headers: { etag: `W/"${items.length}"` }, body: JSON.stringify(items) });
  const rawIssue = (name: string, number: number) => ({
    html_url: `https://github.com/trustmybot/tmb/issues/${number}`,
    node_id: name,
    number,
    title: `Issue ${name}`,
    body: "",
    state: "open",
    state_reason: null,
    user: { login: "octocat" },
    labels: [],
    assignees: [],
    created_at: "2026-11-26T00:00:00Z",
    updated_at: "2026-11-27T00:00:00Z",
  });

  test("a first import asks the new issues' links after the fold and writes them; a link to an issue not held and a refused link fail nothing", async () => {
    const nodes = {
      A: { ...issueNode(null), parent: null, blockedBy: { nodes: [{ id: "B" }] } },
      B: { ...issueNode(null), parent: { id: "A" }, blockedBy: { nodes: [{ id: "A" }, { id: "C" }, { id: "NOT_HELD" }] } },
      C: { ...issueNode(null), parent: { id: "C" }, blockedBy: { nodes: [] } },
    };
    const recorded = recordedAsk([
      ["graphql", graphqlStandIn(nodes)],
      ["/issues/comments", list([])],
      ["/pulls/comments", list([])],
      ["/issues?", list([rawIssue("A", 1), rawIssue("B", 2), rawIssue("C", 3)])],
      ["/pulls?", list([])],
      ["/milestones", list([])],
    ]);
    const [outcome] = await syncProject(dir, { askFor: () => recorded.ask, force: true });
    expect(outcome).toMatchObject({ ok: true });
    withStore((store) => {
      // A blocked by B is written first, so B blocked by A is refused and skipped.
      expect(linksOf(store, "A")).toEqual([{ kind: "blocked_by", target: "B", by: SYNCER }]);
      expect(linksOf(store, "B")).toEqual([
        { kind: "blocked_by", target: "C", by: SYNCER },
        { kind: "parent", target: "A", by: SYNCER },
      ]);
      expect(linksOf(store, "C")).toEqual([]);
    });
  });
});

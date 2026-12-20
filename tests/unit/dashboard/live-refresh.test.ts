// The page's refetches: a change to the record refetches the record's reads and never the graph
// reads, which are refetched only when the graph's commit, or the base branch it follows, moves.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { QueryClient } from "@tanstack/react-query";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

type GraphStatus = { commit: string | null; rebuilding: boolean; target: string | null; due: boolean };
type Client = {
  graphMoved(seen: GraphStatus | null, now: GraphStatus): boolean;
  refetchRecordReads(client: QueryClient): Promise<void>;
  refetchGraphReads(client: QueryClient): Promise<void>;
};

// Loaded by a non-literal path, as render-page.ts loads the page, which keeps the pages, checked by
// the dashboard's own tsconfig, out of the root typecheck.
const CLIENT = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "api", "client.ts");
const client = (await import(CLIENT)) as Client;

const RECORD = ["issues", "tasks/01ABC", "summary"];
const GRAPH = ["graph/tree?path=.", "graph/files?", "graph/file?path=src%2Fa.ts", "graph/repos"];
const STATUS = "graph/status?";

/** A query client holding one fetched answer per key, none of them due a refetch. */
function filled(): QueryClient {
  const queries = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  for (const key of [...RECORD, ...GRAPH, STATUS, "__version", "token"]) queries.setQueryData([key], { key });
  return queries;
}

const due = (queries: QueryClient) =>
  queries
    .getQueryCache()
    .getAll()
    .filter((q) => q.state.isInvalidated)
    .map((q) => q.queryKey[0] as string)
    .sort();

const at = (commit: string | null, target: string | null, rebuilding = false, due = false): GraphStatus => ({ commit, rebuilding, target, due });

describe("the page's refetches", () => {
  test("a change to the record refetches the record's reads and the workspace's repo list, and no other graph read", async () => {
    const queries = filled();
    await client.refetchRecordReads(queries);
    // A repo added to the workspace is a change to the record's settings: the Code page lists it without a reload.
    expect(due(queries)).toEqual([...RECORD, "graph/repos"].sort());
  });

  test("a move of the graph refetches every graph read but the status poll", async () => {
    const queries = filled();
    await client.refetchGraphReads(queries);
    expect(due(queries)).toEqual([...GRAPH].sort());
  });

  test("the graph moves when its commit or the base branch's changes, not on a status alike but for the rebuild", () => {
    expect(client.graphMoved(null, at("a", "a"))).toBe(false);
    expect(client.graphMoved(at("a", "a"), at("a", "a"))).toBe(false);
    expect(client.graphMoved(at("a", "b"), at("a", "b", true))).toBe(false);
    expect(client.graphMoved(at("a", "a"), at("a", "b"))).toBe(true);
    expect(client.graphMoved(at("a", "b", true), at("b", "b"))).toBe(true);
    expect(client.graphMoved(at(null, "a"), at("a", "a"))).toBe(true);
  });

  test("a rebuild that was due at the same commit, as after a change of resolution strategy, moves the graph once it is done", () => {
    expect(client.graphMoved(at("a", "a", false, true), at("a", "a", true, true))).toBe(false);
    expect(client.graphMoved(at("a", "a", true, true), at("a", "a"))).toBe(true);
    expect(client.graphMoved(at("a", "a"), at("a", "a", false, true))).toBe(false);
  });
});

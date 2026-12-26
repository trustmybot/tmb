// The Code Graph page searched by a topic, over areas and concepts taken from tmb's own graph: a person
// who knows no function's name finds what the topic is about first, in the search and in an area's filter.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import path from "node:path";
import { upsertArea, upsertConcept } from "@trustmybot/code-graph";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CodeGraphView } from "../../../src/dashboard/graph/index.ts";
import { insideColumns, listed } from "../../../src/dashboard/web/views/code/inside.ts";
import { graphAreas } from "../../../src/dashboard/routes/issue-options.ts";
import { gitRepo } from "../../lib/project.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { type HandGraph, insertGraph, LAYER } from "./graph-rows.ts";
import { textOf } from "./html-text.ts";

setDefaultTimeout(30_000);

const CODE = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "code");
const { AreaLevel } = await import(path.join(CODE, "AreaLevel.tsx"));
const { ConceptLevel } = await import(path.join(CODE, "ConceptLevel.tsx"));
const { MapLevel } = await import(path.join(CODE, "MapLevel.tsx"));
const { SearchedWords } = await import(path.join(CODE, "knowledge.tsx"));
const { groupsOf } = await import(path.join(CODE, "GraphSearch.tsx"));

const PLANNER = { kind: "agent", role: "planner", host: "h" } as never;
const ts = (...names: string[]) => ({ lang: "typescript", symbols: names.map((name) => ({ name })) });
const GRAPH: HandGraph = {
  files: {
    "docs/architecture/TRAJECTORY.md": {},
    "docs/architecture/ISSUES.md": {},
    "src/syncer/index.ts": ts(),
    "src/syncer/sync.ts": ts("syncTrigger", "syncProject", "syncProjectFeature"),
    "src/syncer/reader.ts": ts("readRemote"),
    "src/syncer/transport.ts": ts("askThroughGh"),
    "src/syncer/fold.ts": ts("Folder.fold", "Folder.closeSettledIssues"),
    "src/syncer/failed-checks.ts": ts("readFailedChecks"),
    "src/syncer/writer.ts": ts("remoteIssueWriter"),
    "src/engine/record/mirror.ts": ts("MirrorRepository"),
    "src/engine/tools/server.ts": ts("ToolSession.call"),
    "src/cli/index.ts": ts("main"),
    "tests/syncer/sync.test.ts": { ...ts("sync", "callback of `test` 'the syncer folds'"), lane: "test" },
  },
};

const HEADINGS: Record<string, string> = {
  "docs/architecture/TRAJECTORY.md": "# Trajectory\n\n## When the syncer runs\n",
  "docs/architecture/ISSUES.md": "# Issues\n\n## Closing an issue\n",
};

type Anchor = [file: string, qualifiedName: string];
const CONCEPTS: { name: string; kind: "flow" | "rule"; body: string; anchors: Anchor[]; designPage?: string }[] = [
  {
    name: "Failed check traced to its work",
    kind: "flow",
    body: "The syncer reads the finished checks of each pull request commit and keeps every failed attempt as a row.",
    anchors: [["src/syncer/failed-checks.ts", "readFailedChecks"]],
  },
  {
    name: "MCP tool call",
    kind: "flow",
    body: "ToolSession.call checks the tool name and role, and waits briefly for a sync on tools that read the record.",
    anchors: [["src/engine/tools/server.ts", "ToolSession.call"]],
  },
  {
    name: "Mirrored issue change",
    kind: "rule",
    body: "A change to an issue mirrored from the remote is written there first, and refused when it changed since the last sync.",
    anchors: [["src/syncer/writer.ts", "remoteIssueWriter"], ["src/engine/record/mirror.ts", "MirrorRepository"]],
  },
  {
    name: "Module boundaries",
    kind: "rule",
    body: "Imports point one way. The dashboard, adapters and syncer use the engine only.",
    anchors: [["src/syncer/index.ts", ""], ["src/cli/index.ts", ""]],
  },
  {
    name: "Pull request end settles the work",
    kind: "flow",
    body: "When the syncer folds a merged or closed pull request, its feature branch moves to merged or closed.",
    anchors: [["src/syncer/fold.ts", "Folder.fold"]],
    designPage: "docs/architecture/ISSUES.md#closing-an-issue",
  },
  {
    name: "Remote sync",
    kind: "flow",
    body: "syncProject polls each repo whose sync is on. readRemote reads the changed pages of each list through the user's gh, and Folder.fold writes them into the mirror as events.",
    anchors: [
      ["src/syncer/sync.ts", "syncTrigger"],
      ["src/syncer/sync.ts", "syncProject"],
      ["src/syncer/reader.ts", "readRemote"],
      ["src/syncer/transport.ts", "askThroughGh"],
      ["src/syncer/fold.ts", "Folder.fold"],
      ["src/engine/record/mirror.ts", "MirrorRepository"],
    ],
    designPage: "docs/architecture/TRAJECTORY.md#when-the-syncer-runs",
  },
];
const AREAS: { name: string; purpose: string; include: string[]; parent?: string }[] = [
  { name: "cli", purpose: "The tmb command line: entry, command table, dispatch and self-update", include: ["src/cli"] },
  { name: "engine", purpose: "The engine: record, code graph, MCP tools, gates and workspace logic", include: ["src/engine"] },
  { name: "record", purpose: "The project record in SQLite: event log and projections", include: ["src/engine/record"], parent: "engine" },
  { name: "syncer", purpose: "Reads the remote's issues, pull requests, checks and prices into the record, and writes mirrored issue changes back", include: ["src/syncer"] },
];

const global = globalThis as { window?: unknown };
let record: TestRecord;
let db: Database;

beforeAll(() => {
  record = openRecord({ base_branch: "main" });
  const commit = gitRepo(record.dir, Object.fromEntries(Object.keys(GRAPH.files).map((file) => [file, HEADINGS[file] ?? "x\n"])));
  record.builtAt(commit);
  db = record.openGraph();
  insertGraph(db, GRAPH);
  for (const { parent, ...area } of AREAS) {
    const result = upsertArea(db, PLANNER, { ...area, exclude: [], parent }, commit);
    if ("reason" in result) throw new Error(result.reason);
  }
  for (const { anchors, ...concept } of CONCEPTS) {
    const result = upsertConcept(db, PLANNER, { ...concept, anchors: anchors.map(([file, qualifiedName]) => ({ path: file, qualifiedName })) }, { repoDir: record.dir, commit });
    if (result.concept === null) throw new Error(JSON.stringify(result));
  }
});

afterEach(() => {
  delete global.window;
});

afterAll(() => {
  db.close();
  record.close();
});

const search = (query: string, area?: string) => new CodeGraphView(db, LAYER).search(query, area);
const namesOf = (entries: { name: string }[]) => entries.map((entry) => entry.name);

const BASE = { commit: "1234567890", baseBranch: "main" };
const at = (params: Record<string, string>) => (global.window = { location: { hash: `#/code?${new URLSearchParams(params)}` }, addEventListener() {}, removeEventListener() {} });
const page = (area: string, view = new CodeGraphView(db, LAYER)): string => {
  at({ area });
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(AreaLevel, { data: { ...view.area(area), ...BASE } })));
};
/** What an area's column lists with `typed` in its filter. */
const filtered = (area: string, typed: string, view = new CodeGraphView(db, LAYER)) => {
  const [column] = insideColumns({ ...view.area(area), ...BASE } as never, [], []);
  if (column?.state !== "area") throw new Error(column?.state);
  return namesOf(listed(column, { typed, shown: 8 }).rows);
};

describe("the page's search", () => {
  test.each([
    ["sync", "Remote sync"],
    ["syncer", "Remote sync"],
    ["how does sync work", "Remote sync"],
    ["How does the SYNCING work?", "Remote sync"],
    ["askThroughGh", "Remote sync"],
    ["when-the-syncer-runs", "Remote sync"],
    ["ci check failure", "Failed check traced to its work"],
    ["mcp", "MCP tool call"],
    ["what happens when an agent calls a tool", "MCP tool call"],
    ["edit issue", "Mirrored issue change"],
    ["how is an issue changed on GitHub", "Mirrored issue change"],
    ["imports", "Module boundaries"],
    ["merging", "Pull request end settles the work"],
    ["what happens after a pull request is merged", "Pull request end settles the work"],
  ])('"%s" finds the concept %s first', (query, name) => {
    expect(search(query).concepts.first[0]?.name).toBe(name);
  });

  test.each([
    ["sync", "syncer"],
    ["syncer", "syncer"],
    ["how does sync work", "syncer"],
    ["remote issues", "syncer"],
    ["how does tmb update itself", "cli"],
    ["sqlite events", "record"],
  ])('"%s" finds the area %s first', (query, name) => {
    expect(search(query).areas.first[0]?.name).toBe(name);
  });

  test("gives what an entry shows, at most five concepts, and says when there may be more", () => {
    const { concepts, areas } = search("sync");
    expect(concepts.first[0]).toEqual({ name: "Remote sync", kind: "flow", body: CONCEPTS.at(-1)!.body });
    expect(areas.first[0]).toEqual({ name: "syncer", purpose: AREAS.at(-1)!.purpose });
    const every = search("sync syncer issue check").concepts;
    expect([every.first.length, every.mayHaveMore]).toEqual([5, true]);
    expect(concepts.mayHaveMore).toBe(false);
  });

  test("ranks the name before the text before the code, and a word before another form of it", () => {
    expect(namesOf(search("record").areas.first)).toEqual(["record", "engine", "syncer"]);
    expect(namesOf(search("merged").concepts.first)).toEqual(["Pull request end settles the work"]);
    expect(namesOf(search("changed").concepts.first)).toEqual(["Mirrored issue change", "Remote sync"]);
  });

  test("lists product code before test code, whatever its name", () => {
    expect(search("sync").hits.map((hit) => hit.qualifiedName)).toEqual(["syncTrigger", "syncProject", "syncProjectFeature", "sync"]);
  });

  test("finds the names that hold any word of a query, those that hold more first", () => {
    expect(search("feature project remote").hits.map((hit) => hit.qualifiedName)).toEqual(["syncProjectFeature", "syncProject", "readRemote", "remoteIssueWriter"]);
  });

  test("a half-typed word finds what it starts in every group", () => {
    const { concepts, areas, hits } = search("sy");
    expect(namesOf(concepts.first)).toContain("Remote sync");
    expect(namesOf(areas.first)).toContain("syncer");
    expect(namesOf(hits)).toContain("syncProject");
  });

  test("a query of question words alone searches for them, and one of no word finds nothing", () => {
    expect(namesOf(search("when").concepts.first)).toContain("Pull request end settles the work");
    for (const query of ["", "  ", "?", "zzz"]) expect(search(query)).toEqual({ concepts: { first: [], mayHaveMore: false }, areas: { first: [], mayHaveMore: false }, hits: [] });
  });
});

describe("a search inside an area", () => {
  test("finds only what is in it or in an area nested in it", () => {
    const { concepts, areas, hits, note } = search("record remote sync tool", "engine");
    expect(namesOf(concepts.first).toSorted()).toEqual(["MCP tool call", "Mirrored issue change", "Remote sync"]);
    expect(namesOf(areas.first).toSorted()).toEqual(["engine", "record"]);
    expect(hits.map((hit) => hit.path)).toEqual(["src/engine/tools/server.ts"]);
    expect(note).toBeUndefined();
  });

  test("with nothing in it that matches, gives the engine's note and what matches outside", () => {
    const found = search("mcp", "syncer");
    expect(found).toMatchObject({ concepts: { first: [] }, areas: { first: [] }, hits: [] });
    expect(found.note).toBe("No concept or area in the area syncer matches, and no code in it does; search again without the area.");
    expect(found.outside).toEqual([{ kind: "concept", name: "MCP tool call" }, { kind: "area", name: "engine" }]);
    expect(groupsOf(found, "syncer")).toMatchObject([{ label: "Outside syncer", first: 0, entries: [{ kind: "Concept", name: "MCP tool call" }, { kind: "Area", name: "engine" }] }]);
  });

  test("an unknown area is a 404 that names the closest, with words and without", () => {
    for (const words of ["sync", ""]) {
      expect(() => search(words, "sincer")).toThrow(expect.objectContaining({ status: 404, code: "not_found", message: 'no area "sincer" in the code graph; the closest is syncer', data: { areas: ["syncer"] } }));
    }
    expect(search("", "syncer").hits).toEqual([]);
  });
});

describe("a query of more words than are searched", () => {
  const filler = Array.from({ length: 288 }, (_, i) => `zz${i}`);
  const ten = filler.slice(0, 10);
  const NOTE = "Searched the first 12 words";

  test("searches the first 12 distinct ones, two of them in syncProject, for the concepts and the areas", () => {
    const kept = [...ten, ...ten, "syncProject", ...filler.slice(10), "mcp", "main"].join(" ");
    const topics = (query: string) => ({ ...search(query), hits: [] });
    expect(topics(kept)).toEqual(topics("syncProject"));
    expect(topics([...filler.slice(0, 12), "syncProject"].join(" "))).toEqual(topics("zzz"));
  });

  test("says so, and a query of 12 words says nothing", () => {
    const noteOf = (query: string) => textOf(renderToStaticMarkup(createElement(SearchedWords, { query })));
    expect(noteOf(filler.join(" "))).toBe(NOTE);
    expect(noteOf(filler.slice(0, 12).join(" "))).toBe("");
  });
});

describe("an area's filter", () => {
  test("finds a concept by a topic, as the page's search does", () => {
    for (const query of ["sync", "how does sync work"]) {
      expect(filtered("syncer", query)[0]).toBe("Remote sync");
    }
  });
});

describe("the words a concept is also asked as", () => {
  test("find a concept in the search and in its area's filter, and neither they nor the concept's own page draw them", () => {
    const own = openRecord({ base_branch: "main" });
    const commit = gitRepo(own.dir, { "src/a.ts": "x\n" });
    own.builtAt(commit);
    const graph = own.openGraph();
    try {
      insertGraph(graph, { files: { "src/a.ts": ts("poll") } });
      const body = "It polls. Also asked as: How do GitHub tickets get refreshed?";
      const written = upsertConcept(graph, PLANNER, { name: "Remote sync", kind: "flow", body, anchors: [{ path: "src/a.ts", qualifiedName: "poll" }] }, { repoDir: own.dir, commit });
      expect(written.concept).not.toBeNull();
      const view = new CodeGraphView(graph, LAYER);
      expect(groupsOf(view.search("tickets"))).toMatchObject([{ label: "Concepts", entries: [{ name: "Remote sync", detail: "It polls." }] }]);

      expect(upsertArea(graph, PLANNER, { name: "syncer", purpose: "Polls", include: ["src"], exclude: [] }, commit)).toHaveProperty("area");
      expect(filtered("syncer", "tickets", view)).toEqual(["Remote sync"]);
      at({ concept: "Remote sync" });
      const html = renderToStaticMarkup(createElement(ConceptLevel, { data: { ...view.concept("Remote sync"), ...BASE } }));
      expect(html).toMatch(/<div data-concept-text[^>]*>It polls\.<\/div>/);
      for (const drawn of [page("syncer", view), html]) expect(drawn).not.toMatch(/also asked as/i);
    } finally {
      graph.close();
      own.close();
    }
  });
});

describe("an area's search words", () => {
  test("find it in the search, and no level, folder or label shows them", () => {
    const own = openRecord({ base_branch: "main" });
    const commit = gitRepo(own.dir, { "src/a.ts": "x\n", "web/b.ts": "x\n" });
    own.builtAt(commit);
    const graph = own.openGraph();
    try {
      insertGraph(graph, { files: { "src/a.ts": ts("poll"), "web/b.ts": ts("draw") } });
      for (const [name, purpose, folder] of [["syncer", "Reads the remote\n\nAlso asked as: refresh, stale tickets", "src"], ["web", "Draws", "web"]] as const) {
        expect(upsertArea(graph, PLANNER, { name, purpose, include: [folder], exclude: [] }, commit)).toHaveProperty("area");
      }
      const view = new CodeGraphView(graph, LAYER);
      expect(view.search("tickets").areas).toEqual({ first: [{ name: "syncer", purpose: "Reads the remote" }], mayHaveMore: false });
      expect(view.tree(".")!.areas.map(({ purpose }) => purpose).sort()).toEqual(["Draws", "Reads the remote"]);
      expect(graphAreas(own.dir, null)).toContainEqual({ name: "syncer", purpose: "Reads the remote" });

      at({});
      const map = renderToStaticMarkup(createElement(MapLevel, { data: { ...view.areaMap(), ...BASE } }));
      for (const html of [map, page("syncer", view)]) {
        expect(html).toContain("Reads the remote");
        expect(html).not.toMatch(/also asked as|stale tickets/i);
      }
    } finally {
      graph.close();
      own.close();
    }
  });
});

describe("what a group says of matches it does not list", () => {
  const found = (listed: number, mayHaveMore: boolean) => ({
    concepts: { first: Array.from({ length: listed }, (_, i) => ({ name: `c${i}`, kind: "flow", body: "It polls." })), mayHaveMore },
    areas: { first: Array.from({ length: listed }, (_, i) => ({ name: `a${i}`, purpose: "It polls." })), mayHaveMore },
    hits: [{ id: 1, name: "poll", qualifiedName: "poll", kind: "function", word: "Function", path: "src/a.ts", line: 1 }],
  });
  const saidOf = (listed: number, mayHaveMore: boolean) => groupsOf(found(listed, mayHaveMore)).map((group: { first: number; more?: string }) => [group.first, group.more]);

  test("says that more may match and how to narrow the search, and takes no place among the results", () => {
    expect(saidOf(1, false)).toEqual([[0, undefined], [1, undefined], [2, undefined]]);
    expect(saidOf(5, true)).toEqual([[0, "More concepts may match. Add a word to narrow the search."], [5, "More areas may match. Add a word to narrow the search."], [10, undefined]]);
  });
});

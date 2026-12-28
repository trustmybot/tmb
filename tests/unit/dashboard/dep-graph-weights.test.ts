// The file graph's lists: a file's weight stays beside its name however long the name is,
// the name cut short and the weight never shrunk away.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

setDefaultTimeout(30_000);

// Loaded by a non-literal path, as render-page.ts loads the page, which keeps the pages, checked by
// the dashboard's own tsconfig, out of the root typecheck.
const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "code");

const LONG = `src/${"a-very-long-folder-name/".repeat(4)}${"with-a-file-name-longer-than-any-column-".repeat(3)}.ts`;
const GRAPH = {
  commit: "abc",
  baseBranch: "main",
  files: [
    { path: "src/focus.ts", purpose: "", concepts: [] },
    { path: LONG, purpose: "", concepts: [] },
    { path: `${LONG}x`, purpose: "", concepts: [] },
  ],
  edges: [
    { src: 0, dst: 1, kind: "calls", weight: 12 },
    { src: 2, dst: 0, kind: "imports", weight: 7 },
  ],
};

/** The markup of the file graph focused on src/focus.ts, its files read from the cache. */
async function rendered(): Promise<string> {
  const { DepGraph } = await import(path.join(WEB, "DepGraph.tsx"));
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(["graph/files?"], GRAPH);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(DepGraph, { focus: "src/focus.ts", repo: null })));
}

/** Each element with `attr`: its class list and its text. */
const marked = (html: string, attr: string) =>
  [...html.matchAll(new RegExp(`<(\\w+)[^>]*\\b${attr}="true"[^>]*\\bclass="([^"]*)"[^>]*>([^<]*)`, "g"))].map((m) => ({ classes: m[2]!.split(" "), text: m[3]! }));

describe("the file graph's weights", () => {
  test("every listed file's weight keeps its room, and its long name is cut short", async () => {
    const html = await rendered();
    const weights = marked(html, "data-weight");
    expect(weights.map((w) => w.text).sort()).toEqual(["12", "7"]);
    for (const w of weights) expect(w.classes).toContain("shrink-0");
    const names = marked(html, "data-name");
    expect(names.length).toBe(2);
    for (const n of names) expect(n.classes).toEqual(expect.arrayContaining(["min-w-0", "truncate"]));
  });

  test("the header explains the icons to the right of its title, as every level does", async () => {
    expect(await rendered()).toMatch(/Dependency Graph<\/h2><ul role="list" aria-label="Icons"/);
  });

  test("a file in no concept says so in the side panel", async () => {
    expect(await rendered()).toMatch(/<p data-concepts="Concepts"[^>]*>Concepts: none<\/p>/);
  });
});

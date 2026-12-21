// The Code page while a read rebuilds the graph after the base branch moved: it says what it waits
// for, from GET /api/graph/status, instead of a bare "Loading…".
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

// Loaded by a non-literal path, as render-page.ts loads the page, which keeps the pages, checked by
// the dashboard's own tsconfig, out of the root typecheck.
const CODE_VIEW = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "code", "CodeView.tsx");

/** The Code page's top folder, with the graph's status as `status` and the folder not read yet. */
async function codePage(status: { commit: string | null; rebuilding: boolean; since: string | null; target: string | null }): Promise<string> {
  const { CodeView } = await import(CODE_VIEW);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, enabled: false } } });
  client.setQueryData(["graph/repos"], { repos: [] });
  client.setQueryData(["graph/status?"], status);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(CodeView, {})));
}

describe("the Code page while the graph rebuilds", () => {
  test("says which commit the graph is being updated to, and no bare Loading…", async () => {
    const html = await codePage({ commit: "1111111aaaa", rebuilding: true, since: new Date(Date.now() - 75_000).toISOString(), target: "2222222bbbbcccc" });
    expect(html).toContain("Updating the code graph to");
    // The running badge, its word and the time since the rebuild began, in sliding digits.
    expect(html).toContain('data-rebuild-badge=""');
    expect(html).toContain('data-status-tone="run"');
    expect(html).toContain("running");
    expect(Number(/data-elapsed="(\d+)"/.exec(html)?.[1])).toBeGreaterThanOrEqual(75);
    expect(html).toContain("2222222");
    expect(html).not.toContain("2222222b");
    expect(html).not.toContain("Loading…");
  });

  test("with no rebuild running, the page waits for its read as before", async () => {
    const html = await codePage({ commit: "1111111aaaa", rebuilding: false, since: null, target: "1111111aaaa" });
    expect(html).not.toContain("Updating the code graph");
    expect(html).not.toContain("data-rebuild-badge");
    expect(html).toContain("Loading…");
  });
});

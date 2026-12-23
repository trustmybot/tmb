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
async function codePage(status: { commit: string | null; rebuilding: boolean; since: string | null; target: string | null }, builds: unknown[] = []): Promise<string> {
  const { CodeView } = await import(CODE_VIEW);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, enabled: false } } });
  client.setQueryData(["graph/repos"], { repos: [] });
  client.setQueryData(["graph/status?"], status);
  client.setQueryData(["graph/builds"], { builds });
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(CodeView, {})));
}

describe("the Code page while the graph rebuilds", () => {
  test("says which commit the graph is being updated to, and no bare Loading…", async () => {
    const html = await codePage({ commit: "1111111aaaa", rebuilding: true, since: new Date(Date.now() - 75_000).toISOString(), target: "2222222bbbbcccc" });
    expect(html).toContain("Updating the code graph to");
    // The running badge, its word and the hours and minutes since the rebuild began, in sliding digits.
    expect(html).toContain('data-rebuild-badge=""');
    expect(html).toContain('data-status-tone="run"');
    expect(html).toContain("running");
    expect(Number(/data-elapsed="(\d+)"/.exec(html)?.[1])).toBeGreaterThanOrEqual(75);
    expect(html).toContain("running for 1 minute<");
    expect(html).toContain("2222222");
    expect(html).not.toContain("2222222b");
    expect(html).not.toContain("Loading…");
  });

  test("the rebuild badge shows hours and minutes only, timed from the browser's clock", async () => {
    const { RebuildBadge } = await import(path.join(path.dirname(CODE_VIEW), "RebuildBadge.tsx"));
    for (const [seconds, words, digits] of [
      [125, "2 minutes", 4],
      [4020, "1 hour 7 minutes", 4],
      [360_000, "100 hours 0 minutes", 5],
    ] as const) {
      const html = renderToStaticMarkup(createElement(RebuildBadge, { since: new Date(Date.now() - seconds * 1000).toISOString() }));
      expect(html).toContain(`running for ${words}<`);
      expect(html.match(/w-\[1ch\]/g)?.length).toBe(digits);
    }
  });

  test("while the repo's build waits behind another, the page says so with an icon and words", async () => {
    const html = await codePage({ commit: null, rebuilding: false, since: null, target: "2222222bbbbcccc" }, [{ repo: null, state: "queued", since: new Date().toISOString(), rebuild: false }]);
    expect(html).toMatch(/data-build-state="queued"[^]*?<svg[^]*?queued/);
    expect(html).toContain("waits its turn");
    expect(html).not.toContain("Loading…");
  });

  test("with no rebuild running, the page waits for its read as before", async () => {
    const html = await codePage({ commit: "1111111aaaa", rebuilding: false, since: null, target: "1111111aaaa" });
    expect(html).not.toContain("Updating the code graph");
    expect(html).not.toContain("data-rebuild-badge");
    expect(html).toContain("Loading…");
  });
});

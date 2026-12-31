// The Code page's part links, Code Graph, Files and Databases: each opens its part afresh, carrying only
// the repo, never the query string of the page it is on.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

setDefaultTimeout(30_000);

// Loaded by a non-literal path, as render-page.ts loads the page, which keeps the pages, checked by
// the dashboard's own tsconfig, out of the root typecheck.
const CODE_VIEW = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "code", "CodeView.tsx");

const PART_LINKS = ["#/code", "#/code/files", "#/code/databases"];

const global = globalThis as { window?: unknown };

/** The Code page's part links, rendered at the address `hash`; `repos` the workspace's repos. */
async function partNav(hash: string, part?: string, repos: string[] = []): Promise<string> {
  global.window = { location: { hash }, addEventListener() {}, removeEventListener() {} };
  const { CodeView } = await import(CODE_VIEW);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, enabled: false } } });
  client.setQueryData(["graph/repos"], { repos });
  client.setQueryData(["graph/status?"], { commit: "a", rebuilding: false, since: null, target: "a", due: false });
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(CodeView, { part })));
  return /<nav aria-label="Code page"[^]*?<\/nav>/.exec(html)?.[0] ?? html;
}

async function partLinks(...at: Parameters<typeof partNav>): Promise<string[]> {
  const nav = await partNav(...at);
  return Array.from(nav.matchAll(/href="([^"]*)"/g), (m) => m[1]!.replace(/&amp;/g, "&"));
}

afterEach(() => {
  delete global.window;
});

describe("the Code page's part links", () => {
  test("from a function with a search open, they carry no query string", async () => {
    expect(await partLinks("#/code?file=src%2Fa.ts&fn=f&q=pars&dir=src")).toEqual(PART_LINKS);
  });

  test("from a database's diagram, they carry no query string", async () => {
    expect(await partLinks("#/code/databases?db=shop&nodb=1", "databases")).toEqual(PART_LINKS);
  });

  test("from an open area or concept with a search, they carry no query string", async () => {
    expect(await partLinks("#/code/areas?area=billing&q=pay", "areas")).toEqual(PART_LINKS);
    expect(await partLinks("#/code/concepts?concept=Checkout", "concepts")).toEqual(PART_LINKS);
  });

  test("they are drawn as the bordered group of the other pages' tabs, the open part marked", async () => {
    const nav = await partNav("#/code/files", "files");
    const { SegmentedControl } = await import(path.join(path.dirname(CODE_VIEW), "SegmentedControl.tsx"));
    const tabs = renderToStaticMarkup(createElement(SegmentedControl, { label: "Tabs", segments: [{ value: "a", label: "A" }, { value: "b", label: "B" }], value: "a", onChange() {} }));
    const groupOf = (html: string) => /^<\w+[^>]* class="([^"]*)"/.exec(html)![1];
    expect(groupOf(nav)).toBe(groupOf(tabs)!);
    expect(Array.from(nav.matchAll(/data-tour="part-(\w+)"[^>]*aria-current="page"/g), ([, part]) => part)).toEqual(["Files"]);
  });

  test("a workspace's repo cards link each repo's part with only its name", async () => {
    global.window = { location: { hash: "#/code?q=x&db=shop" }, addEventListener() {}, removeEventListener() {} };
    const { CodeView } = await import(CODE_VIEW);
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, enabled: false } } });
    client.setQueryData(["graph/repos"], { repos: ["api", "web/app"] });
    client.setQueryData(["graph/repo-cards"], { repos: [{ repo: "api", state: "not_indexed" }, { repo: "web/app", state: "not_indexed" }] });
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(CodeView, { part: "databases" })));
    const hrefs = Array.from(html.matchAll(/href="([^"]*)"/g), (m) => m[1]!.replace(/&amp;/g, "&"));
    expect(hrefs).toContain("#/code/databases?repo=api");
    expect(hrefs).toContain("#/code/databases?repo=web%2Fapp");
    expect(hrefs.some((h) => h.includes("q=") || h.includes("db="))).toBe(false);
  });
});

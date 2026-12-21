// The Code Graph's first screen in a workspace of several repos: a card per repo with its graph's
// numbers, a language bar named in text, and a running state with a ticking clock while its graph rebuilds.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

// Loaded by a non-literal path, as render-page.ts loads the page, which keeps the pages, checked by
// the dashboard's own tsconfig, out of the root typecheck.
const CODE = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "code");
const CODE_VIEW = path.join(CODE, "CodeView.tsx");
const REPO_CARDS = path.join(CODE, "RepoCards.tsx");
const NAVIGATION = path.join(CODE, "navigation.tsx");

const global = globalThis as { window?: unknown };

type Status = { commit: string | null; rebuilding: boolean; since: string | null; target: string | null; due: boolean };

const SHOP = {
  repo: "shop",
  state: "indexed",
  commit: "abcdef0123456789",
  indexedAt: "2026-12-21T08:00:00.000Z",
  files: 1234,
  symbols: 56789,
  languages: [
    { language: "TypeScript", files: 900 },
    { language: "Python", files: 330 },
    { language: null, files: 4 },
  ],
};
const DOCS = { repo: "docs", state: "not_indexed" };
const BROKEN = { repo: "broken", state: "unreadable", reason: "file is not a database" };
const IDLE: Status = { commit: SHOP.commit, rebuilding: false, since: null, target: SHOP.commit, due: false };

/** The Code page at `hash` in a workspace of three repos, with `shop`'s graph status as `status`. */
async function codePage(hash: string, status: Status = IDLE): Promise<string> {
  global.window = { location: { hash }, addEventListener() {}, removeEventListener() {} };
  const { CodeView } = await import(CODE_VIEW);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, enabled: false } } });
  client.setQueryData(["graph/repos"], { repos: ["broken", "docs", "shop"] });
  client.setQueryData(["graph/repo-cards"], { repos: [BROKEN, DOCS, SHOP] });
  client.setQueryData(["graph/status?repo=shop"], status);
  client.setQueryData(["graph/status?repo=docs"], { commit: null, rebuilding: false, since: null, target: "1", due: true });
  client.setQueryData(["graph/status?repo=broken"], { commit: null, rebuilding: false, since: null, target: "1", due: true });
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(CodeView, {})));
}

/** The markup of `repo`'s card: from its own mark to the next card's, or to the end of the page. */
const cardOf = (html: string, repo: string) => html.split('data-repo-card="').find((part) => part.startsWith(`${repo}"`)) ?? "";

afterEach(() => {
  delete global.window;
});

describe("the language bar's shares", () => {
  test("follow the graph's order, each with its percentage of the files", async () => {
    const { languageShares, percentText } = await import(REPO_CARDS);
    const shares = languageShares(SHOP.languages);
    expect(shares.map((s: { name: string }) => s.name)).toEqual(["TypeScript", "Python", "no language"]);
    expect(shares.map((s: { percent: number }) => percentText(s.percent))).toEqual(["73%", "27%", "<1%"]);
  });

  test("beyond the most a legend names, the rest share one entry", async () => {
    const { languageShares, LEGEND_MAX } = await import(REPO_CARDS);
    const counts = Array.from({ length: LEGEND_MAX + 2 }, (_, i) => ({ language: `L${i}`, files: 10 - i }));
    const shares = languageShares(counts);
    expect(shares).toHaveLength(LEGEND_MAX);
    expect(shares.at(-1)).toMatchObject({ name: "other", files: 6 + 5 + 4 });
  });

  test("a share that rounds to 0 or 100 but is neither says so", async () => {
    const { percentText } = await import(REPO_CARDS);
    expect([percentText(0), percentText(0.4), percentText(0.5), percentText(99.4), percentText(99.93), percentText(100)]).toEqual(["0%", "<1%", "1%", "99%", ">99%", "100%"]);
  });

  test("no files gives no bar", async () => {
    const { languageShares } = await import(REPO_CARDS);
    expect(languageShares([])).toEqual([]);
  });
});

describe("the Code Graph's repo cards", () => {
  test("a workspace opens on a card per repo, each one link into its graph that sets the Repo filter", async () => {
    const html = await codePage("#/code");
    expect(html).toContain('aria-label="Repos"');
    const links = Array.from(html.matchAll(/<a [^>]*data-repo-link="([^"]+)"[^>]*href="([^"]*)"|<a [^>]*href="([^"]*)"[^>]*data-repo-link="([^"]+)"/g), (m) => [m[1] ?? m[4], m[2] ?? m[3]]);
    // One link per card, whose overlay makes the whole card its target.
    expect(cardOf(html, "shop").match(/<a /g)).toHaveLength(1);
    expect(cardOf(html, "shop")).toContain("after:inset-0");
    expect(links).toEqual([
      ["broken", "#/code?repo=broken"],
      ["docs", "#/code?repo=docs"],
      ["shop", "#/code?repo=shop"],
    ]);
    // On the databases' part, a card opens that repo's databases.
    expect(cardOf(await codePage("#/code/databases"), "shop")).toBeTruthy();
  });

  test("an indexed repo's card shows its files, symbols, languages named in text, and the commit and time it was indexed", async () => {
    const card = cardOf(await codePage("#/code"), "shop");
    expect(card).toContain(">1,234<");
    expect(card).toContain(">56,789<");
    expect(card).toContain(">Files<");
    expect(card).toContain(">Symbols<");
    expect(card).toContain('aria-label="Languages by share of files"');
    for (const [name, percent] of [["TypeScript", "73%"], ["Python", "27%"], ["no language", "&lt;1%"]]) {
      expect(card).toMatch(new RegExp(`data-language="${name}"[^]*?>${name}<[^]*?>${percent}<`));
    }
    expect(card).toContain("abcdef0");
    expect(card).toContain('dateTime="2026-12-21T08:00:00.000Z"');
    expect(card).toContain("indexed");
    expect(card).not.toContain("data-rebuild-badge");
    // The card's own spotlight, in the neutral card's default tone; no glow drawn until a pointer is over it.
    expect(card).toContain('data-spot-host=""');
    expect(card).not.toContain("data-spot-tone");
    expect(card).toMatch(/class="tmb-spot" hidden=""/);
  });

  test("the symbol count is labelled Symbols, with a toggletip that says what it counts, outside the card's link", async () => {
    const card = cardOf(await codePage("#/code"), "shop");
    expect(card).toContain('aria-label="About Symbols"');
    expect(card).toContain("it counts functions, classes, methods, modules and globals");
    const link = /<a [^]*?<\/a>/.exec(card)?.[0] ?? "";
    expect(link).not.toContain("<button");
  });

  test("a repo with no graph says so in words and still links in; one whose graph cannot be read shows no numbers", async () => {
    const html = await codePage("#/code");
    expect(cardOf(html, "docs")).toContain("No graph yet");
    expect(cardOf(html, "docs")).not.toContain("Symbols");
    expect(cardOf(html, "broken")).toContain("cannot be read");
    expect(cardOf(html, "broken")).not.toContain("Symbols");
  });

  test("while its graph rebuilds, the card shows the running badge with the time since the rebuild began, in the running tone", async () => {
    const since = new Date(Date.now() - 125_000).toISOString();
    const card = cardOf(await codePage("#/code", { commit: SHOP.commit, rebuilding: true, since, target: "fedcba9876543210", due: true }), "shop");
    expect(card).toContain('data-rebuild-badge=""');
    expect(card).toContain('data-status-tone="run"');
    expect(card).toContain("running");
    const elapsed = Number(/data-elapsed="(\d+)"/.exec(card)?.[1]);
    expect(elapsed).toBeGreaterThanOrEqual(125);
    expect(elapsed).toBeLessThan(135);
    expect(card).toContain("fedcba9");
    expect(card).toContain('data-spot-tone="run"');
    expect(card).not.toContain("abcdef0");
  });

  test("once the rebuild ends, the card is back to the indexed commit and time", async () => {
    const card = cardOf(await codePage("#/code", { ...IDLE, commit: "fedcba9876543210", target: "fedcba9876543210" }), "shop");
    expect(card).not.toContain("data-rebuild-badge");
    expect(card).not.toContain("data-elapsed");
    expect(card).toContain("abcdef0");
    expect(card).toContain("indexed");
  });

  test("a repo named in the address opens its graph, and the breadcrumb back to the cards clears the Repo filter", async () => {
    const { GlobalRegistrator } = await import("@happy-dom/global-registrator");
    const registered = !GlobalRegistrator.isRegistered;
    if (registered) GlobalRegistrator.register({ url: "http://127.0.0.1/#/code?repo=shop&dir=src" });
    try {
      const dom = globalThis as unknown as { document: { createElement(tag: string): { innerHTML: string; querySelector(s: string): { getAttribute(n: string): string | null; textContent: string } | null } }; IS_REACT_ACT_ENVIRONMENT?: boolean };
      dom.IS_REACT_ACT_ENVIRONMENT = true;
      const fetched = globalThis.fetch;
      // The graph's own reads never answer here: this test is about where the page opens, not what it reads.
      globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
      const { act } = await import("react");
      const { createRoot } = await import("react-dom/client");
      const { CodeView } = await import(CODE_VIEW);
      const { Breadcrumb } = await import(NAVIGATION);
      const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, enabled: false } } });
      client.setQueryData(["graph/repos"], { repos: ["broken", "docs", "shop"] });
      client.setQueryData(["graph/status?repo=shop"], IDLE);
      const page = dom.document.createElement("div");
      const root = createRoot(page as never);
      await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(CodeView, {}), createElement(Breadcrumb, { path: "src" }))));
      expect(page.querySelector("[data-repo-card]")).toBeNull();
      const back = page.querySelector('nav[aria-label="Path"] a');
      expect(back?.textContent).toBe("All repos");
      expect(back?.getAttribute("href")).toBe("#/code");
      await act(async () => root.unmount());
      globalThis.fetch = fetched;
    } finally {
      if (registered) await GlobalRegistrator.unregister();
    }
  });

  test("a project of one repo has no cards and opens on its graph", async () => {
    global.window = { location: { hash: "#/code" }, addEventListener() {}, removeEventListener() {} };
    const { CodeView } = await import(CODE_VIEW);
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, enabled: false } } });
    client.setQueryData(["graph/repos"], { repos: [] });
    client.setQueryData(["graph/status?"], { ...IDLE });
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(CodeView, {})));
    expect(html).not.toContain("data-repo-card");
    expect(html).toContain('aria-label="Code page"');
  });
});

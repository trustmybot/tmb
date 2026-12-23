// The Code Graph page's builds: the home page's "Build all code graphs" button, each card's own
// button outside its link, a repo's page saying in words why it has no graph with a button in place
// of a bare HTTP error, and every build state told by an icon and a word, never colour alone.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { escapeRegExp } from "./html-text.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

// Loaded by a non-literal path, as repo-cards.test.ts loads the pages, which keeps them, checked by
// the dashboard's own tsconfig, out of the root typecheck.
const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const CODE = path.join(WEB, "views", "code");

const global = globalThis as { window?: unknown };

const SHOP = { repo: "shop", state: "indexed", commit: "abcdef0123456789", indexedAt: "2026-12-21T08:00:00.000Z", files: 3, symbols: 9, languages: [{ language: "TypeScript", files: 3 }] };
const CARDS = [
  { repo: "broken", state: "unreadable", reason: "file is not a database" },
  { repo: "docs", state: "not_indexed" },
  { repo: "empty", state: "no_commit" },
  { repo: "old", state: "old_place", file: ".tmb/graphs/old.db" },
  SHOP,
];
const IDLE_STATUS = { commit: null, rebuilding: false, since: null, target: "1", due: true };

function client(builds: unknown[], statuses: Record<string, unknown> = {}): QueryClient {
  const c = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, enabled: false } } });
  c.setQueryData(["graph/repos"], { repos: CARDS.map((card) => card.repo) });
  c.setQueryData(["graph/repo-cards"], { repos: CARDS });
  c.setQueryData(["graph/builds"], { builds });
  for (const card of CARDS) c.setQueryData([`graph/status?repo=${card.repo}`], statuses[card.repo] ?? IDLE_STATUS);
  return c;
}

async function home(builds: unknown[] = CARDS.map((card) => ({ repo: card.repo, state: "idle" })), statuses: Record<string, unknown> = {}): Promise<string> {
  global.window = { location: { hash: "#/code" }, addEventListener() {}, removeEventListener() {} };
  const { CodeView } = await import(path.join(CODE, "CodeView.tsx"));
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: client(builds, statuses) }, createElement(CodeView, {})));
}

const cardOf = (html: string, repo: string) => html.split('data-repo-card="').find((part) => part.startsWith(`${repo}"`)) ?? "";
const buttonOf = (html: string, key: string) => new RegExp(`<button[^>]*data-build-button="${escapeRegExp(key)}"[^>]*>[^]*?</button>`).exec(html)?.[0] ?? "";
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

afterEach(() => {
  delete global.window;
});

describe("the Code Graph home page", () => {
  test("has one button that builds every repo's graph, above the cards", async () => {
    const html = await home();
    const all = buttonOf(html, "*");
    expect(text(all)).toContain("Index all repos");
    expect(all).not.toContain('disabled=""');
    expect(html.indexOf('data-build-button="*"')).toBeLessThan(html.indexOf('aria-label="Repos"'));
  });

  test("each card gets the button its graph needs, outside the card's link; a repo with no commit gets none and says why", async () => {
    const html = await home();
    expect(text(buttonOf(cardOf(html, "docs"), "docs"))).toContain("Index");
    expect(text(buttonOf(cardOf(html, "broken"), "broken"))).toContain("Index");
    expect(text(buttonOf(cardOf(html, "shop"), "shop"))).toContain("Re-index");
    // Rebuild from scratch is never the main button: only an item in the small menu beside Re-index.
    expect(html.match(/Rebuild from scratch/g)).toHaveLength(1);
    expect(cardOf(html, "shop")).toMatch(/data-index-menu="shop"[^]*?aria-label="More index options"[^]*?role="menu"[^]*?hidden=""[^]*?role="menuitem"[^]*?Rebuild from scratch/);
    for (const repo of ["docs", "broken", "empty"]) expect(cardOf(html, repo)).not.toContain("data-index-menu");
    expect(cardOf(html, "empty")).not.toContain("data-build-button");
    expect(text(cardOf(html, "empty"))).toContain("No commit on its base branch yet, so there is no code to index.");
    for (const repo of ["docs", "broken", "shop"]) {
      const link = /<a [^]*?<\/a>/.exec(cardOf(html, repo))?.[0] ?? "";
      expect(link).not.toContain("<button");
      // The button sits above the link's overlay, so it takes its own click and the card stays one link.
      expect(cardOf(html, repo)).toMatch(/class="relative z-10[^"]*"><button/);
    }
  });

  test("while a build runs, its buttons are disabled and the card shows the running badge's icon and word", async () => {
    const since = new Date(Date.now() - 65_000).toISOString();
    const html = await home([{ repo: "docs", state: "running", since, rebuild: false, target: null }, { repo: "shop", state: "queued", since, rebuild: true }]);
    expect(buttonOf(html, "*")).toContain('disabled=""');
    expect(buttonOf(cardOf(html, "docs"), "docs")).toContain('disabled=""');
    expect(buttonOf(cardOf(html, "shop"), "shop")).toContain('disabled=""');
    expect(buttonOf(cardOf(html, "broken"), "broken")).not.toContain('disabled=""');
    const shop = cardOf(html, "shop");
    expect(shop).toContain('data-build-state="queued"');
    expect(text(shop)).toContain("queued");
    expect(shop).toMatch(/data-status-tone="warn"[^]*?<svg/);
  });

  test("a card with no numbers says why with an icon and words: not indexed, an older graph and what to do, no commit, unreadable", async () => {
    const html = await home();
    for (const [repo, title] of [["docs", "Not indexed"], ["old", "Older graph found"], ["empty", "Nothing to index"], ["broken", "Unreadable graph"]] as const) {
      expect(cardOf(html, repo)).toMatch(new RegExp(`data-no-graph="[^"]+"[^>]*><span[^>]*><svg[^]*?</svg>${title}<`));
    }
    const old = text(cardOf(html, "old"));
    expect(old).toContain(".tmb/graphs/old.db");
    expect(old).toContain("Index this repo to build a new one");
    expect(old).not.toContain("No graph yet");
    expect(text(cardOf(html, "docs"))).not.toContain("older");
    expect(text(buttonOf(cardOf(html, "old"), "old"))).toContain("Index");
  });

  test("a repo built before is shown running while its next build runs, by either poll, and never by its last outcome", async () => {
    const since = new Date(Date.now() - 65_000).toISOString();
    const last = { repo: "shop", state: "succeeded", endedAt: "2026-12-21T09:00:00.000Z" };
    const running = { commit: SHOP.commit, rebuilding: true, since, target: "fedcba9876543210", due: true };
    for (const html of [await home([last], { shop: running }), await home([{ repo: "shop", state: "running", since, rebuild: false, target: running.target }])]) {
      const shop = cardOf(html, "shop");
      expect(shop).toContain("data-rebuild-badge");
      expect(shop).toContain("running for 1 minute<");
      expect(shop).toContain("fedcba9");
      expect(shop).not.toContain("data-build-state");
      expect(buttonOf(shop, "shop")).toContain('disabled=""');
    }
  });

  test("a repo with no graph whose build is under way does not offer to index it", async () => {
    const html = await home([{ repo: "docs", state: "queued", since: new Date().toISOString(), rebuild: false }]);
    const docs = text(cardOf(html, "docs"));
    expect(docs).toContain("queued");
    expect(docs).toContain("Its files and symbols show here once its build is done.");
    expect(docs).not.toContain("index it here");
  });

  test("done and failed each show an icon and a word; a failure shows its reason and a retry", async () => {
    const html = await home([
      { repo: "docs", state: "succeeded", endedAt: "2026-12-21T09:00:00.000Z" },
      { repo: "broken", state: "failed", endedAt: "2026-12-21T09:00:00.000Z", reason: "broken: file is not a database" },
    ]);
    const docs = cardOf(html, "docs");
    expect(docs).toMatch(/data-build-state="done"[^]*?data-status-tone="ok"[^]*?<svg[^]*?done/);
    const broken = cardOf(html, "broken");
    expect(broken).toMatch(/data-build-state="failed"[^]*?data-status-tone="bad"[^]*?<svg[^]*?failed/);
    expect(text(broken)).toContain("broken: file is not a database");
    expect(text(buttonOf(broken, "broken"))).toContain("Retry");
  });
});

describe("a repo's page with no graph to show", () => {
  async function panel(problem: string, build?: unknown): Promise<string> {
    global.window = { location: { hash: "#/code?repo=shop" }, addEventListener() {}, removeEventListener() {} };
    const { GraphProblemPanel } = await import(path.join(CODE, "GraphBuild.tsx"));
    return renderToStaticMarkup(createElement(QueryClientProvider, { client: client([]) }, createElement(GraphProblemPanel, { problem, detail: "the code graph of shop cannot be read: file is not a database", repo: "shop", build })));
  }

  test("a graph not built yet says so with a button that builds it", async () => {
    const html = await panel("not_indexed");
    expect(text(html)).toContain("This repo has no code graph yet.");
    expect(text(buttonOf(html, "shop"))).toContain("Index");
  });

  test("a graph that cannot be read says so and why, with a button", async () => {
    const html = await panel("unreadable");
    expect(text(html)).toContain("The code graph file of this repo cannot be read.");
    expect(text(html)).toContain("file is not a database");
    expect(html).toContain('data-build-button="shop"');
  });

  test("a repo with no commit says there is nothing to build, and offers no button", async () => {
    const html = await panel("no_commit");
    expect(text(html)).toContain("no commit on its base branch yet");
    expect(html).not.toContain("data-build-button");
  });

  test("while its build runs, the page shows the running badge, not a button", async () => {
    const html = await panel("building", { repo: "shop", state: "running", since: new Date().toISOString(), rebuild: false, target: null });
    expect(html).toContain("data-rebuild-badge");
    expect(html).not.toContain("data-build-button");
  });

  async function loading(error: unknown, part: { build?: unknown; underWay: boolean }): Promise<string> {
    const { GraphLoading, PartBuild } = await import(path.join(CODE, "GraphBuild.tsx"));
    const read = createElement(GraphLoading, { q: { data: undefined, error }, children: () => "the graph" });
    return renderToStaticMarkup(createElement(QueryClientProvider, { client: client([]) }, createElement(PartBuild.Provider, { value: { repo: "shop", build: undefined, ...part } }, read)));
  }

  test("a read answered building shows the build it waits for with its clock at once, and nothing twice once the page's notice says so", async () => {
    const { ApiError } = await import(path.join(WEB, "api", "index.ts"));
    const since = new Date(Date.now() - 65_000).toISOString();
    const building = new ApiError(409, { error: "building", message: "m", build: { repo: "shop", state: "running", since, rebuild: false, target: null } });
    const html = await loading(building, { build: { repo: "shop", state: "idle" }, underWay: false });
    expect(text(html)).toContain("The code graph of this repo is being built.");
    expect(html).toContain("running for 1 minute<");
    expect(await loading(building, { underWay: true })).toBe("");
  });

  test("the only repo's build is found with no repo named, by the name a workspace of one repo gives it", async () => {
    const { buildOf } = await import(path.join(CODE, "GraphBuild.tsx"));
    const shop = { repo: "shop", state: "idle" };
    expect(buildOf([shop], null)).toBe(shop);
    expect(buildOf([shop, { repo: "api", state: "idle" }], null)).toBeUndefined();
    expect(buildOf(undefined, null)).toBeUndefined();
  });

  test("the problem is read from the failed answer's error code; any other failure is none", async () => {
    const { problemOf } = await import(path.join(CODE, "GraphBuild.tsx"));
    const { ApiError } = await import(path.join(WEB, "api", "index.ts"));
    for (const code of ["not_indexed", "no_commit", "unreadable", "building"]) expect(problemOf(new ApiError(409, { error: code, message: "m" }))).toBe(code);
    expect(problemOf(new ApiError(409, { error: "refused", message: "m" }))).toBeNull();
    expect(problemOf(new Error("x"))).toBeNull();
    expect(problemOf(null)).toBeNull();
  });
});

describe("the page's reads", () => {
  test("a refused read keeps the server's words and is not tried again; a server error is", async () => {
    const { ApiError, retryRead } = await import(path.join(WEB, "api", "index.ts"));
    expect(new ApiError(409, { error: "no_commit", message: "shop has no commit" }).message).toBe("shop has no commit");
    expect(retryRead(0, new ApiError(409, { error: "no_commit", message: "m" }))).toBe(false);
    expect(retryRead(0, new ApiError(500, { error: "internal_error", message: "m" }))).toBe(true);
    expect(retryRead(3, new ApiError(500, { error: "internal_error", message: "m" }))).toBe(false);
  });

  test("a build that ends is told apart from one still under way, so the page reads the graph again", async () => {
    const { endedBuilds } = await import(path.join(WEB, "api", "index.ts"));
    const running = [{ repo: "shop", state: "running", since: "t", rebuild: false }, { repo: "api", state: "queued", since: "t", rebuild: false }];
    expect(endedBuilds(null, running)).toEqual([]);
    expect(endedBuilds(running, [{ repo: "shop", state: "succeeded", endedAt: "t" }, { repo: "api", state: "running", since: "t", rebuild: false }])).toEqual(["shop"]);
    expect(endedBuilds(running, [{ repo: "shop", state: "failed", endedAt: "t", reason: "r" }, { repo: "api", state: "succeeded", endedAt: "t" }])).toEqual(["shop", "api"]);
  });

  test("a build that began and ended between two polls has ended too; one seen ended before has not again", async () => {
    const { endedBuilds } = await import(path.join(WEB, "api", "index.ts"));
    const idle = [{ repo: "shop", state: "idle" }];
    const done = (endedAt: string) => [{ repo: "shop", state: "succeeded", endedAt }];
    expect(endedBuilds(idle, done("t1"))).toEqual(["shop"]);
    expect(endedBuilds(done("t1"), done("t2"))).toEqual(["shop"]);
    expect(endedBuilds(done("t1"), done("t1"))).toEqual([]);
    expect(endedBuilds(idle, idle)).toEqual([]);
  });
});

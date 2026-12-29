// Opens the Code page at a repo named in the address, in a DOM of its own process as
// repo-filter-render.ts does, and prints what a user would see as JSON.
//
// Usage: bun repo-cards-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

export type RepoAddressReport = { cardCount: number; backText: string | null; backHref: string | null };

type El = { textContent: string | null; getAttribute(name: string): string | null; querySelector(selector: string): El | null; querySelectorAll(selector: string): ArrayLike<El> };

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/#/code?repo=shop&dir=src" });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // The graph's own reads never answer here: this is about where the page opens, not what it reads.
  globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
  const code = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "code");
  const [{ act, createElement }, { createRoot }, { QueryClient, QueryClientProvider }, { CodeView }, { Breadcrumb }] = await Promise.all([
    import("react"),
    import("react-dom/client"),
    import("@tanstack/react-query"),
    import(path.join(code, "CodeView.tsx")),
    import(path.join(code, "navigation.tsx")),
  ]);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, enabled: false } } });
  client.setQueryData(["graph/repos"], { repos: ["broken", "docs", "shop"] });
  client.setQueryData(["graph/status?repo=shop"], { commit: "abcdef0123456789", rebuilding: false, since: null, target: "abcdef0123456789", due: false });
  const page = (globalThis as unknown as { document: { createElement(tag: string): El } }).document.createElement("div");
  const root = createRoot(page as never);
  await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(CodeView, {}), createElement(Breadcrumb, { path: "src" }))));
  const back = page.querySelector('nav[aria-label="Path"] a');
  const report: RepoAddressReport = { cardCount: page.querySelectorAll("[data-repo-card]").length, backText: back?.textContent ?? null, backHref: back?.getAttribute("href") ?? null };
  await printReport(report);
  process.exit(0);
}

await main();

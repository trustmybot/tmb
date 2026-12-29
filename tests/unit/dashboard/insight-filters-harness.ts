// The Insights page's filters over a stubbed read, their scope read from the address as the page reads it.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import path from "node:path";
import { createElement } from "react";

const INSIGHTS = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "insights");
// Non-literal paths keep the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
const { InsightFilters } = await import(path.join(INSIGHTS, "InsightFilters.tsx"));
const { useInsightScope } = await import(path.join(INSIGHTS, "reads.ts"));

const client = new QueryClient();

function Scoped() {
  return createElement(InsightFilters, { scope: useInsightScope() });
}

/** `billings` are the values the read offers in the Billing menu. */
export function ServedInsightFilters({ billings }: { billings: string[] }) {
  const options = { role: [], vendor: [], family: [], model: [], effort: [], billing: billings.map((value) => ({ value, runs: 1, sessions: 0 })), intent: [], intents: [], granularity: "day" };
  globalThis.fetch = (async (url: string) => Response.json(String(url).startsWith("/api/graph/repos") ? { repos: [] } : options)) as unknown as typeof fetch;
  return createElement(QueryClientProvider, { client }, createElement(Scoped));
}

// The Insights page's filters over a stubbed read, their scope read from the address as the page reads it, beside one chart's
// read over the same scope. Every address read is kept in `harnessReads`.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import path from "node:path";
import { createElement } from "react";

const INSIGHTS = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "insights");
// Non-literal paths keep the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
const { InsightFilters } = await import(path.join(INSIGHTS, "InsightFilters.tsx"));
const { useInsight, useInsightScope } = await import(path.join(INSIGHTS, "reads.ts"));

const client = new QueryClient();

function Scoped() {
  const scope = useInsightScope();
  useInsight("tokens", scope);
  return createElement(InsightFilters, { scope });
}

const offered = (values: string[]) => values.map((value) => ({ value, runs: 1, sessions: 0 }));

/** `billings` are the values the read offers in the Billing menu, and `families` those in the Model menu by their vendor. */
export function ServedInsightFilters({ billings = [], families = {} }: { billings?: string[]; families?: Record<string, string[]> }) {
  const reads = ((globalThis as { harnessReads?: string[] }).harnessReads ??= []);
  const optionsAt = (url: string) => {
    const vendors = new URL(url, "http://127.0.0.1").searchParams.getAll("vendor");
    const kept = Object.entries(families).flatMap(([vendor, names]) => (vendors.length === 0 || vendors.includes(vendor) ? names : []));
    return { role: [], vendor: offered(Object.keys(families)), family: offered(kept), model: [], model_id: [], effort: [], billing: offered(billings), intent: [], intents: [], granularity: "day" };
  };
  globalThis.fetch = (async (input: string) => {
    const url = String(input);
    reads.push(url);
    return Response.json(url.startsWith("/api/graph/repos") ? { repos: [] } : optionsAt(url));
  }) as unknown as typeof fetch;
  return createElement(QueryClientProvider, { client }, createElement(Scoped));
}

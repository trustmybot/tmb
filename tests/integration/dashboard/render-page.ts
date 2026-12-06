// Renders the dashboard's page against a running server, in a process of its own, and prints what
// each step showed as JSON. React keeps the timers of the window it first loaded in, so a test file
// that renders the page after another one did in the same run would see nothing; its own process
// gives each such file a fresh React.
//
// Usage: bun render-page.ts <base url> '<steps as JSON>'
// A step is { hash, texts, selectors }: the page goes to `hash`, waits until it shows every text,
// and reports its text and, for each selector, the text of each element it matches.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";

export type RenderStep = { hash: string; texts: string[]; selectors?: string[] };
export type RenderedStep = { text: string; found: Record<string, string[]> };

type Found = { textContent: string | null };
type Root = Found & { querySelectorAll(selector: string): ArrayLike<Found> };
type Dom = { document: { body: { appendChild(child: Root): void }; createElement(tag: string): Root }; window: { location: { hash: string } } };

async function main(): Promise<void> {
  const [base, stepsJson] = process.argv.slice(2);
  if (base === undefined || stepsJson === undefined) throw new Error("usage: bun render-page.ts <base url> '<steps as JSON>'");
  const steps = JSON.parse(stepsJson) as RenderStep[];
  GlobalRegistrator.register({ url: base });
  // A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
  const app = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "App.tsx");
  const [{ App }, { createRoot }, { QueryClient, QueryClientProvider }, react] = await Promise.all([import(app), import("react-dom/client"), import("@tanstack/react-query"), import("react")]);
  const dom = globalThis as unknown as Dom;
  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  createRoot(root).render(react.createElement(QueryClientProvider, { client }, react.createElement(App)));
  const out: RenderedStep[] = [];
  for (const step of steps) {
    dom.window.location.hash = step.hash;
    const deadline = Date.now() + 10_000;
    while (!step.texts.every((t) => (root.textContent ?? "").includes(t))) {
      if (Date.now() > deadline) {
        const missing = step.texts.filter((t) => !(root.textContent ?? "").includes(t));
        throw new Error(`${step.hash} never showed ${JSON.stringify(missing)}; it shows: ${(root.textContent ?? "").slice(0, 1500)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const found = Object.fromEntries((step.selectors ?? []).map((s) => [s, Array.from(root.querySelectorAll(s), (e) => e.textContent ?? "")]));
    out.push({ text: root.textContent ?? "", found });
  }
  process.stdout.write(JSON.stringify(out));
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.message : error));
    process.exit(1);
  },
);

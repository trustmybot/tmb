// Types in the Files tab's search box in a DOM of its own process, as graph-search-render.ts does, with the
// read of the paths held back, then answered, then failed, and prints what the box says each time as JSON.
//
// Usage: bun file-search-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

type Shown = { said: string[]; options: string[] };
export type FileSearchReport = Record<"loading" | "loaded" | "failed", Shown>;

type El = {
  textContent: string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  appendChild(child: El): void;
  dispatchEvent(event: Event): boolean;
  click(): void;
};
type Dom = { HTMLInputElement: { prototype: object }; IS_REACT_ACT_ENVIRONMENT?: boolean; document: { body: El; createElement(tag: string): El } };

const PATHS = { commit: "abc", baseBranch: "main", files: [{ path: "src/cart.ts", purpose: "", concepts: [] }], edges: [] };
/** How long one wait may take: the four together stay inside the test's 30 s. */
const STATE_LIMIT_MS = 5_000;

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/#/code/files" });
  const dom = globalThis as unknown as Dom;
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ act, createElement }, { createRoot }, { QueryClient, QueryClientProvider }, { FileSearch }] = await Promise.all([
    import("react"),
    import("react-dom/client"),
    import("@tanstack/react-query"),
    import(path.join(web, "views", "code", "FileSearch.tsx")),
  ]);
  /** Past the limit it returns all the same, so the report holds what shows instead and the test names the difference. */
  const waitUntil = async (isReached: () => boolean) => {
    const deadline = Date.now() + STATE_LIMIT_MS;
    while (!isReached() && Date.now() < deadline) await act(async () => void (await new Promise((done) => setTimeout(done, 10))));
  };
  const typeCart = async (read: () => Promise<Response>) => {
    globalThis.fetch = read as unknown as typeof fetch;
    const page = dom.document.createElement("div");
    dom.document.body.appendChild(page);
    const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
    await act(async () => createRoot(page as never).render(createElement(QueryClientProvider, { client }, createElement(FileSearch, { repo: null }))));
    await act(async () => page.querySelector("button")!.click());
    const field = page.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(field, "cart");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const texts = (selector: string) => Array.from(page.querySelectorAll(selector), (el) => el.textContent ?? "");
    return async (awaited: "status" | "option" | "alert"): Promise<Shown> => {
      await waitUntil(() => page.querySelector(`[role="${awaited}"]`) !== null);
      return { said: texts('[role="status"], [role="alert"]'), options: texts('[role="option"]') };
    };
  };

  let give: ((answer: Response) => void) | null = null;
  const shown = await typeCart(() => new Promise((done) => (give = done)));
  await waitUntil(() => give !== null);
  const loading = await shown("status");
  give!(Response.json(PATHS));
  const loaded = await shown("option");
  const shownOnFailure = await typeCart(async () => Response.json({ message: "the graph is locked" }, { status: 500 }));
  const failed = await shownOnFailure("alert");
  await printReport({ loading, loaded, failed } satisfies FileSearchReport);
  process.exit(0);
}

await main();

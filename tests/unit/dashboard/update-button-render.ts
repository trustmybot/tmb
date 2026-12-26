// Opens the Code Graph's first view in a DOM of its own process, as code-graph-walk-render.ts does, presses
// its Update button with and without a clipboard, and prints what is shown at each step as JSON.
//
// Usage: bun update-button-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";

export type Shown = {
  /** The buttons of the top line that are there from the start, in their order. */
  buttons: string[];
  button: { text: string; icon: string; tip: string } | null;
  dialog: { request: string; selected: string; hasFocus: boolean } | null;
  text: string;
};
export type UpdateReport = Record<"current" | "stale" | "copied" | "later" | "refused" | "noClipboard" | "closed" | "oneRepo" | "area", Shown> & { copies: string[] };

type El = { textContent: string | null; value: string; selectionStart: number; selectionEnd: number; getAttribute(name: string): string | null; querySelector(selector: string): El | null; querySelectorAll(selector: string): ArrayLike<El>; appendChild(child: El): void; click(): void };
type Dom = { IS_REACT_ACT_ENVIRONMENT?: boolean; document: { body: El; activeElement: El | null; getElementById(id: string): El | null; createElement(tag: string): El }; location: { hash: string } };

const BASE = { commit: "abcdefg", baseBranch: "main" };
const STALE = { areas: ["web"], concepts: ["Paging", "Refund\nrequest"] };

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/#/code" });
  const dom = globalThis as unknown as Dom;
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  let repos: string[] = ["shop-api"];
  let toUpdate: { areas: string[]; concepts: string[] } = { areas: [], concepts: [] };
  const answers = (): Record<string, unknown> => ({
    repos: { repos },
    status: { commit: "abcdefg", target: "abcdefg", due: false, rebuilding: false, since: null },
    builds: { builds: [] },
    "area-map": { ...BASE, areas: [{ name: "web", purpose: "The page", files: 2, status: "ok", concepts: 1 }], links: [], testFiles: 3, unplaced: 0, toUpdate },
    area: { ...BASE, name: "web", purpose: "The page", parent: null, status: "broken", statusReason: "No file.", concepts: [], areas: [], files: [], usedBy: [], uses: [] },
  });
  globalThis.fetch = (async (input: string) => Response.json(answers()[/graph\/([\w-]+)/.exec(input)![1]!])) as unknown as typeof fetch;
  const copies: string[] = [];
  const clipboard = (value: unknown) => Object.defineProperty(navigator, "clipboard", { configurable: true, value });

  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ act, createElement }, { createRoot }, { QueryClient, QueryClientProvider }, { CodeView }] = await Promise.all([
    import("react"),
    import("react-dom/client"),
    import("@tanstack/react-query"),
    import(path.join(web, "views", "code", "CodeView.tsx")),
  ]);
  const pause = (ms: number) => act(async () => void (await new Promise((done) => setTimeout(done, ms))));
  let unmount = () => {};
  let page: El;
  const load = async (hash = "#/code") => {
    await act(async () => unmount());
    dom.location.hash = hash;
    page = dom.document.createElement("div");
    dom.document.body.appendChild(page);
    const root = createRoot(page as never);
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    unmount = () => root.unmount();
    await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(CodeView, {}))));
    await pause(150);
  };
  const press = async () => {
    await act(async () => page.querySelector("[data-update] button")!.click());
    await pause(20);
  };
  const state = (): Shown => {
    const button = page.querySelector("[data-update] button");
    const field = dom.document.body.querySelector('[role="dialog"] textarea');
    return {
      buttons: Array.from(page.querySelectorAll('[data-update] button, [role="search"] button'), (el) => el.textContent ?? ""),
      button: button && { text: button.textContent ?? "", icon: button.querySelector("svg")!.getAttribute("class")!, tip: dom.document.getElementById(button.getAttribute("aria-describedby")!)!.textContent ?? "" },
      dialog: field && { request: field.value, selected: field.value.slice(field.selectionStart, field.selectionEnd), hasFocus: dom.document.activeElement === field },
      text: page.textContent ?? "",
    };
  };

  const report = { copies } as UpdateReport;
  clipboard({ writeText: async (text: string) => void copies.push(text) });
  await load();
  report.current = state();
  toUpdate = STALE;
  await load();
  report.stale = state();
  await press();
  report.copied = state();
  await pause(2100);
  report.later = state();
  clipboard({ writeText: () => Promise.reject(new Error("denied")) });
  await press();
  report.refused = state();
  clipboard(undefined);
  await load();
  await press();
  report.noClipboard = state();
  await act(async () => dom.document.body.querySelector('[role="dialog"] button')!.click());
  report.closed = state();
  repos = [];
  await load();
  await press();
  report.oneRepo = state();
  await load("#/code?area=web");
  report.area = state();

  process.stdout.write(JSON.stringify(report));
  process.exit(0);
}

await main();

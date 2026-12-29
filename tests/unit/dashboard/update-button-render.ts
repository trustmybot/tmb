// Opens the Code Graph in a DOM of its own process, as code-graph-walk-render.ts does, against answers that stand
// in for the dashboard's server, presses its Update, Stop and Copy request buttons, with and without a clipboard, and prints what is shown at each step as JSON.
//
// Usage: bun update-button-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

export type Shown = {
  /** The buttons of the top line, in their order; the search's stand from the start. */
  buttons: string[];
  button: { text: string; icon: string; disabled: boolean } | null;
  updating: { text: string; hasIcon: boolean; links: number } | null;
  tip: string | null;
  refused: string | null;
  end: { text: string; state: string; hasIcon: boolean } | null;
  dialog: { request: string; selected: string; hasFocus: boolean } | null;
};
type Moment = "current" | "stale" | "copied" | "noClipboard" | "clipboardRefused" | "closed" | "running" | "reloaded" | "onArea" | "stopping" | "ended" | "dismissed" | "endedBefore" | "refused" | "failed" | "area";
export type UpdateReport = Record<Moment, Shown> & { posts: { path: string; body: unknown; token: string | null }[]; copies: string[]; mapReads: { whileRunning: number; onceEnded: number } };

type El = { textContent: string | null; value: string; selectionStart: number; selectionEnd: number; disabled: boolean; hidden: boolean; getAttribute(name: string): string | null; querySelector(selector: string): El | null; querySelectorAll(selector: string): ArrayLike<El>; appendChild(child: El): void; click(): void };
type Dom = { IS_REACT_ACT_ENVIRONMENT?: boolean; document: { body: El; activeElement: El | null; createElement(tag: string): El }; location: { hash: string } };

const BASE = { commit: "abcdefg", baseBranch: "main" };
const STALE = { areas: ["web"], concepts: ["Paging", "Refund\nrequest"] };
const NO_NAMES = { areas: [], concepts: [] };
const RUNNING = { repo: "shop-api", state: "running", since: "2026-12-26T08:00:00.000Z", stopping: false };
const OUTCOME = { state: "done", compared: null, areas: [], concepts: [], inOtherAreas: 0, outdatedBefore: 1, newFiles: [], newFilesInOtherAreas: 0, reason: null };

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/#/code" });
  const dom = globalThis as unknown as Dom;
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  let toUpdate: { areas: string[]; concepts: string[] } = NO_NAMES;
  let update: Record<string, unknown> = { repo: "shop-api", state: "idle" };
  let refusal: string | null = null;
  let mapReads = 0;
  const posts: UpdateReport["posts"] = [];
  const answers = (): Record<string, unknown> => ({
    "graph/repos": { repos: ["shop-api"] },
    "graph/status": { commit: "abcdefg", target: "abcdefg", due: false, rebuilding: false, since: null },
    "graph/builds": { builds: [] },
    "graph/updates": { updates: [update] },
    "graph/area-map": { ...BASE, areas: [{ name: "web", purpose: "The page", files: 2, status: "ok", concepts: 1 }], links: [], testFiles: 3, unplaced: 0, toUpdate },
    "graph/area": { ...BASE, name: "web", purpose: "The page", parent: null, status: "broken", statusReason: "No file.", concepts: [], areas: [], files: [], usedBy: [], uses: [] },
    token: { token: "page-token" },
  });
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const read = /\/api\/([^?]+)/.exec(input)![1]!;
    if (init?.method === "POST") {
      posts.push({ path: read, body: JSON.parse(String(init.body)), token: new Headers(init.headers).get("x-tmb-token") });
      if (refusal !== null) return Response.json({ error: "refused", message: refusal }, { status: 409 });
      update = read.endsWith("stop") ? { ...update, stopping: true } : RUNNING;
      return Response.json({});
    }
    if (read === "graph/area-map") mapReads++;
    return Response.json(answers()[read]);
  }) as unknown as typeof fetch;

  const copies: string[] = [];
  const clipboard = (value: unknown) => Object.defineProperty(navigator, "clipboard", { configurable: true, value });
  clipboard({ writeText: async (text: string) => void copies.push(text) });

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
  let client: InstanceType<typeof QueryClient>;
  const load = async (hash = "#/code") => {
    await act(async () => unmount());
    dom.location.hash = hash;
    page = dom.document.createElement("div");
    dom.document.body.appendChild(page);
    const root = createRoot(page as never);
    client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    unmount = () => root.unmount();
    await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(CodeView, {}))));
    await pause(150);
  };
  /** The next poll of the updates, without the wait for it. */
  const poll = async () => {
    await act(async () => client.refetchQueries({ queryKey: ["graph/updates"] }));
    await pause(50);
  };
  const press = async (selector: string) => {
    await act(async () => page.querySelector(selector)!.click());
    await pause(50);
  };
  const state = (): Shown => {
    const button = page.querySelector("[data-update] button");
    const updating = page.querySelector("[data-update] [data-status-tone]");
    const end = page.querySelector("[data-update-end]");
    const field = dom.document.body.querySelector('[role="dialog"] textarea');
    return {
      buttons: Array.from(page.querySelectorAll('[data-update] button, [data-copy-request] button, [role="search"] button'), (el) => el.textContent ?? ""),
      button: button && { text: button.textContent ?? "", icon: button.querySelector("svg")!.getAttribute("class")!, disabled: button.disabled },
      updating: updating && { text: updating.querySelector(".sr-only")?.textContent ?? updating.textContent ?? "", hasIcon: updating.querySelector("svg") !== null, links: page.querySelectorAll("[data-update] a").length },
      tip: page.querySelector('[data-update] [role="tooltip"]')?.textContent ?? null,
      refused: page.querySelector('[data-update] [role="alert"]')?.textContent ?? null,
      end: end && { text: end.querySelector("span")!.textContent ?? "", state: end.getAttribute("data-update-end")!, hasIcon: end.querySelector("svg") !== null },
      dialog: field && { request: field.value, selected: field.value.slice(field.selectionStart, field.selectionEnd), hasFocus: dom.document.activeElement === field },
    };
  };

  const report = { posts, copies } as unknown as UpdateReport;
  await load();
  report.current = state();
  toUpdate = STALE;
  await load("#/code?area=web");
  report.area = state();
  await load();
  report.stale = state();
  await press("[data-copy-request] button");
  report.copied = state();
  clipboard({ writeText: () => Promise.reject(new Error("denied")) });
  await press("[data-copy-request] button");
  report.clipboardRefused = state();
  clipboard(undefined);
  await load();
  await press("[data-copy-request] button");
  report.noClipboard = state();
  await act(async () => dom.document.body.querySelector('[role="dialog"] button')!.click());
  report.closed = state();
  await press("[data-update] button");
  report.running = state();
  toUpdate = NO_NAMES;
  await load("#/code?area=web");
  report.onArea = state();
  await load();
  report.reloaded = state();
  await press("[data-update] button");
  report.stopping = state();
  const whileRunning = mapReads;
  toUpdate = { areas: ["web"], concepts: [] };
  update = { repo: "shop-api", state: "ended", endedAt: "2026-12-26T08:10:00.000Z", outcome: OUTCOME };
  await poll();
  report.mapReads = { whileRunning, onceEnded: mapReads };
  report.ended = state();
  await press('[data-update-end] button[aria-label="Dismiss"]');
  report.dismissed = state();
  await load();
  report.endedBefore = state();
  refusal = "api is being updated, and one repo is updated at a time; try again once it ended";
  await press("[data-update] button");
  report.refused = state();
  update = { ...update, endedAt: "2026-12-26T08:20:00.000Z", outcome: { ...OUTCOME, state: "failed", outdatedBefore: 0, reason: "its base branch has no commit" } };
  await poll();
  report.failed = state();

  await printReport(report);
  process.exit(0);
}

await main();

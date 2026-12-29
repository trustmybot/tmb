// Drives the page's theme against a stand-in for the project whose answers it holds back and gives
// one by one, in a DOM of its own process, and prints what the page showed at each step as JSON.
//
// Usage: bun theme-project-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { settledPage } from "../../integration/dashboard/settled.ts";
import { printReport } from "../../lib/print-report.ts";
import { NO_QUERIES } from "./drawn-page.ts";

export type Shown = { background: string | null; font: string | null; stored: string | null; failure: string | null };
export type ThemeProjectReport = Record<string, Shown> & { agreeing: Shown & { changes: string[] } };

type Dom = {
  document: { documentElement: { getAttribute(name: string): string | null }; createElement(tag: string): { id: string; textContent: string }; head: { appendChild(child: unknown): void } };
  localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  MutationObserver: new (callback: () => void) => { observe(target: unknown, init: { attributes: boolean }): void };
  Storage: { prototype: { setItem(key: string, value: string): void } };
};
type Request = { what: string; answer(values?: Record<string, string>): void; refuse(reason: string): void };

const DEFAULTS = { color_mode: "auto", background: "static", font: "jetbrains-mono", docks: "shown", identity: "shown" };

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  const { document, localStorage, MutationObserver, Storage } = globalThis as unknown as Dom;
  const html = document.documentElement;
  localStorage.setItem("tmb-background", "rain");
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ BACKGROUND, chooseTheme, connectTheme, restoreTheme, useThemeFailure }, { createElement }, { createRoot }, { flushSync }] = await Promise.all([import(path.join(web, "theme", "index.ts")), import("react"), import("react-dom/client"), import("react-dom")]);

  let failure: { kind: string; name?: string; reason: string } | null = null;
  const Probe = () => ((failure = useThemeFailure()), null);
  flushSync(() => createRoot(document.createElement("div") as never).render(createElement(Probe)));

  const requests: Request[] = [];
  const ask = (what: string) => new Promise((resolve, reject) => requests.push({ what, answer: resolve, refuse: (reason) => reject(new Error(reason)) }));
  const project = { read: () => ask("read"), save: (name: string, value: string) => ask(`${name}=${value}`) };
  const settle = settledPage(html, NO_QUERIES);
  const next = async (what: string, end: (request: Request) => void) => {
    await settle();
    const request = requests.shift();
    if (request?.what !== what) throw new Error(`expected the request ${what}, got ${request?.what}`);
    end(request);
    await settle();
  };
  const shown = (): Shown => ({ background: html.getAttribute("data-background"), font: html.getAttribute("data-font"), stored: BACKGROUND.stored(), failure: failure && `${failure.name ?? failure.kind}: ${failure.reason}` });
  const report: Record<string, unknown> = {};

  restoreTheme();
  const changes: string[] = [];
  new MutationObserver(() => changes.push(html.getAttribute("data-background") ?? "")).observe(html, { attributes: true });
  void connectTheme(project);
  await next("read", (r) => r.answer({ ...DEFAULTS, background: "rain" }));
  report["agreeing"] = { ...shown(), changes: [...new Set(changes)] };

  void connectTheme(project);
  chooseTheme("background", "aurora");
  await next("read", (r) => r.answer({ ...DEFAULTS, background: "stars", font: "geist" }));
  report["a read that answers after a choice"] = shown();
  chooseTheme("background", "static");
  await next("background=aurora", (r) => r.refuse("no"));
  report["an older choice refused while a newer one is being saved"] = shown();
  await next("background=static", (r) => r.answer());
  report["the newer one saved"] = shown();

  chooseTheme("background", "rain");
  report["a choice not yet saved"] = shown();
  await next("background=rain", (r) => r.refuse("the server refused it"));
  report["refused"] = shown();
  await next("read", (r) => r.answer({ ...DEFAULTS, background: "aurora" }));
  report["refused, once the project is read again"] = shown();
  chooseTheme("font", "system");
  await settle();
  report["the next choice"] = shown();
  await next("font=system", (r) => r.answer());

  void connectTheme(project);
  await next("read", (r) => r.refuse("no answer"));
  report["a read that failed"] = shown();
  void connectTheme(project);
  await next("read", (r) => r.answer({ ...DEFAULTS, background: "aurora" }));
  report["a read that answers after one that failed"] = shown();

  chooseTheme("background", "rain");
  await next("background=rain", (r) => r.refuse("not saved"));
  await next("read", (r) => r.refuse("no answer"));
  report["a refused choice whose read fails too"] = shown();

  const served = document.createElement("script");
  served.id = "tmb-theme";
  document.head.appendChild(served);
  localStorage.setItem("tmb-font", "system");
  served.textContent = JSON.stringify({ background: "stars", font: "Comic Sans" });
  restoreTheme();
  report["the values the page was served with"] = shown();
  served.textContent = "null";
  localStorage.setItem("tmb-background", "rain");
  restoreTheme();
  report["a page served without the project's values"] = shown();

  Storage.prototype.setItem = () => {
    throw new Error("quota");
  };
  void connectTheme(project);
  await next("read", (r) => r.answer({ ...DEFAULTS, background: "stars" }));
  report["the project's value where storage takes none"] = shown();
  await printReport(report);
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.stack : error));
    process.exit(1);
  },
);

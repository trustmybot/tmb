// Renders the page's backdrop in a DOM of its own process, as theme-menu-render.ts does, with a stand-in
// for WebGL that records what is drawn, and prints as JSON what each background shows by day and by night.
//
// Usage: bun starry-night-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

export type BackdropView = { background: string | null; image: string | null; anchor: string | null; scene: string | null; phases: number[] };
export type StarryNightReport = Record<"night" | "nightCalm" | "nightNoWebGl" | "nightAurora" | "day" | "dayNoWebGl" | "nightThenDay", BackdropView>;

type El = {
  innerHTML: string;
  style: { objectPosition: string };
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  querySelector(selector: string): El | null;
  appendChild(child: El): void;
  dispatchEvent(event: unknown): boolean;
};
type Dom = {
  document: { body: El; documentElement: El; createElement(tag: string): El };
  localStorage: { setItem(key: string, value: string): void };
  matchMedia(query: string): unknown;
  HTMLCanvasElement: { prototype: { getContext(): unknown } };
  Event: new (type: string) => unknown;
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};

const WATCH_MS = 200;
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/", width: 1440, height: 900 });
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ Backdrop }, { createRoot }, { act, createElement }] = await Promise.all([import(path.join(web, "ui", "Backdrop.tsx")), import("react-dom/client"), import("react")]);
  const dom = globalThis as unknown as Dom;
  const { document } = dom;
  dom.IS_REACT_ACT_ENVIRONMENT = true;

  let calm = false;
  let webGl = true;
  let phases: number[] = [];
  dom.matchMedia = (media: string) => ({ matches: calm && media.includes("reduce"), media, addEventListener() {}, removeEventListener() {} });
  const drawing: Record<string, unknown> = {
    isContextLost: () => false,
    getUniformLocation: (_: unknown, name: string) => name,
    getExtension: () => null,
    uniform1f: (name: string, value: number) => name === "u_phase" && phases.push(value),
  };
  const gl = new Proxy(drawing, { get: (known, name) => known[name as string] ?? (/^[A-Z]/.test(String(name)) ? 0 : () => ({})) });
  dom.HTMLCanvasElement.prototype.getContext = () => (webGl ? gl : null);

  const setMode = (mode: string) => document.documentElement.setAttribute("data-color-mode", mode);
  const view = (host: El): BackdropView => {
    const image = host.querySelector("img");
    return {
      background: host.querySelector(".tmb-backdrop")!.getAttribute("data-bg"),
      image: image && path.basename(image.getAttribute("src")!),
      anchor: image && image.style.objectPosition,
      scene: host.querySelector("canvas") && host.querySelector(".tmb-sky")!.getAttribute("data-scene"),
      phases,
    };
  };
  const show = async (mode: string, background: string, options: { calm?: boolean; webGl?: boolean; then?: string } = {}): Promise<BackdropView> => {
    calm = options.calm ?? false;
    webGl = options.webGl ?? true;
    phases = [];
    setMode(mode);
    dom.localStorage.setItem("tmb-background", background);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host as never);
    await act(async () => root.render(createElement(Backdrop)));
    await act(async () => void host.querySelector("img")?.dispatchEvent(new dom.Event("load")));
    await act(async () => settle(WATCH_MS));
    if (options.then) await act(async () => (setMode(options.then!), settle(WATCH_MS)));
    const seen = view(host);
    await act(async () => root.unmount());
    return seen;
  };

  const report: StarryNightReport = {
    night: await show("dark", "stars"),
    nightCalm: await show("dark", "stars", { calm: true }),
    nightNoWebGl: await show("dark", "stars", { webGl: false }),
    nightAurora: await show("dark", "aurora"),
    day: await show("light", "stars"),
    dayNoWebGl: await show("light", "stars", { webGl: false }),
    nightThenDay: await show("dark", "stars", { then: "light" }),
  };
  await printReport(report);
  process.exit(0);
}

await main();

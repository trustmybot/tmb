// Drives the Model menu that Insights and Runs & Gates share by keyboard in a DOM of its own process, as theme-menu-render.ts
// does, and prints as JSON what a user would see after each step.
//
// Usage: bun model-menu-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";

export type ModelMenuStep = { step: string; button: string; open: string | null; expanded: string[]; choices: string[]; focus: string; filters: Record<string, string[]>; menuLeft: string };

type El = {
  textContent: string | null;
  dataset: Record<string, string | undefined>;
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  appendChild(child: El): void;
  dispatchEvent(event: unknown): boolean;
  focus(): void;
  click(): void;
  style: { left: string };
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number };
};
type Dom = {
  document: El & { body: El; activeElement: El | null; createElement(tag: string): El };
  KeyboardEvent: new (type: string, init: { bubbles: boolean; cancelable: boolean; key: string; shiftKey?: boolean }) => { defaultPrevented: boolean };
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};

const held = (value: string | null, runs: number) => ({ value, runs, sessions: 0 });
const OPTIONS = {
  granularity: "week",
  role: [],
  vendor: [held("OpenAI", 4), { value: "Anthropic", runs: 5, sessions: 2 }, held("unknown", 1)],
  family: [held("Claude Opus", 7)],
  model: [held("claude-opus-5-5", 7)],
  effort: [held(null, 12), held("high", 2)],
};

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/#/insights" });
  // happy-dom's Web Animations cannot run motion's animations; motion then jumps each one to its end.
  const { MotionGlobalConfig } = await import("motion/react");
  MotionGlobalConfig.skipAnimations = true;
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ ModelMenu }, { NO_FILTERS }, { createRoot }, { act, createElement, useState }] = await Promise.all([
    import(path.join(web, "shared", "filters", "ModelMenu.tsx")),
    import(path.join(web, "views", "insights", "filters.ts")),
    import("react-dom/client"),
    import("react"),
  ]);
  const dom = globalThis as unknown as Dom;
  const { document, KeyboardEvent } = dom;
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  let shown: Record<string, string[]> = {};
  const Page = () => {
    const [filters, setFilters] = useState(NO_FILTERS as Record<string, string[]>);
    shown = filters;
    return createElement(ModelMenu, { filters, options: OPTIONS, onChange: (field: { key: string }, values: string[]) => setFilters({ ...filters, [field.key]: values }) });
  };
  const root = document.createElement("div");
  document.body.appendChild(root);
  await act(async () => createRoot(root as never).render(createElement(Page)));

  const button = () => document.querySelector(".tmb-settings-menu-trigger")!;
  let left = 300;
  button().getBoundingClientRect = () => ({ left, top: 80, right: left + 120, bottom: 112, width: 120, height: 32 });
  const all = (selector: string) => Array.from(document.querySelectorAll(selector));
  const steps: ModelMenuStep[] = [];
  const run = async (step: string, action: () => void) => {
    await act(async () => {
      action();
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    const active = document.activeElement;
    steps.push({
      step,
      button: button().textContent ?? "",
      open: button().getAttribute("aria-expanded"),
      expanded: all(".tmb-settings-menu-row[data-expanded]").map((row) => row.dataset["setting"] ?? ""),
      choices: all(".tmb-settings-menu-item").map((c) => `${c.querySelector("svg") ? "[check] " : ""}${c.textContent}${c.getAttribute("aria-pressed") === "true" ? " (pressed)" : ""}`),
      focus: active?.getAttribute("aria-label") ?? active?.textContent ?? "",
      filters: shown,
      menuLeft: document.querySelector(".tmb-settings-menu-layer")!.style.left,
    });
  };
  /** Presses a key as a browser does: Enter clicks the button in focus, and Tab moves on through the menu's buttons unless the menu moved it. */
  const press = (key: string) => () => {
    const active = document.activeElement!;
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key });
    active.dispatchEvent(event);
    if (event.defaultPrevented) return;
    if (key === "Enter") active.click();
    if (key === "Tab") {
      const stops = all(".tmb-settings-menu-panel button");
      stops[stops.indexOf(active) + 1]?.focus();
    }
  };

  await run("focus the button", () => button().focus());
  await run("Enter opens", press("Enter"));
  await run("Tab to Vendor", press("Tab"));
  await run("Tab to All vendors", press("Tab"));
  await run("Tab to Anthropic", press("Tab"));
  await run("Enter picks Anthropic", press("Enter"));
  await run("Tab to OpenAI", press("Tab"));
  await run("Enter picks OpenAI too", press("Enter"));
  await run("ArrowDown to Unknown", press("ArrowDown"));
  await run("ArrowDown wraps to All vendors", press("ArrowDown"));
  await run("ArrowUp wraps to Unknown", press("ArrowUp"));
  await run("ArrowLeft back to Vendor", press("ArrowLeft"));
  await run("ArrowRight enters at the first chosen", press("ArrowRight"));
  await run("ArrowLeft back to Vendor again", press("ArrowLeft"));
  await run("ArrowDown to Family", press("ArrowDown"));
  await run("ArrowDown to Model", press("ArrowDown"));
  await run("ArrowDown to Effort", press("ArrowDown"));
  await run("ArrowDown wraps to Vendor", press("ArrowDown"));
  await run("Tab to All vendors again", press("Tab"));
  await run("Enter clears the vendors", press("Enter"));
  left = 260;
  await run("Enter clears nothing, the button having moved", press("Enter"));
  await run("Escape closes", press("Escape"));
  process.stdout.write(JSON.stringify(steps));
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.stack : error));
    process.exit(1);
  },
);

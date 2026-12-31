// Drives the Model menu that Insights and Runs & Gates share by keyboard in a DOM of its own process, as theme-menu-render.ts
// does, and prints as JSON what a user would see after each step.
//
// Usage: bun model-menu-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

export type ModelMenuStep = { step: string; button: string; open: string | null; expanded: string[]; choices: string[]; focus: string; filters: Record<string, string[]>; /** How many times the page was told of a choice. */ applied: number; menuLeft: string; /** The drawing of each setting's icon, in order. */ icons: string[] };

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
  vendor: [held("OpenAI", 4), { value: "Anthropic", runs: 5, sessions: 2 }, held(null, 1)],
  family: [held("Claude", 7), held(null, 1)],
  model: [held("Opus", 7), held("unknown", 2), held(null, 1)],
  model_id: [held("claude-opus-5-6", 7)],
  effort: [held(null, 12), held("high", 2)],
};

/** What the read answers for the filters: OpenAI's family, model and model ID in place of Anthropic's once it is the one vendor chosen. */
const optionsFor = ({ vendor = [] }: Record<string, string[]>) => (vendor.join() === "OpenAI" ? { ...OPTIONS, family: [held("GPT", 4)], model: [held("Sol", 4)], model_id: [held("gpt-6.2-sol", 4)] } : OPTIONS);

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
  let applied = 0;
  const Page = () => {
    const [filters, setFilters] = useState(NO_FILTERS as Record<string, string[]>);
    shown = filters;
    const onApply = (changes: Array<[{ key: string }, string[]]>) => {
      applied += 1;
      setFilters({ ...filters, ...Object.fromEntries(changes.map(([field, values]) => [field.key, values])) });
    };
    return createElement(ModelMenu, { filters, useOptions: (chosen: Record<string, string[]>) => ({ data: optionsFor(chosen), isPlaceholderData: false }), onApply });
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
      choices: all(".tmb-settings-menu-item").map((c) => `${c.querySelector("[data-menu-mark=checkbox][data-held=all]") ? "[filled] " : ""}${c.textContent}${c.getAttribute("aria-pressed") === "true" ? " (pressed)" : ""}`),
      focus: active?.getAttribute("aria-label") ?? active?.textContent ?? "",
      filters: shown,
      applied,
      menuLeft: document.querySelector(".tmb-settings-menu-layer")!.style.left,
      icons: all("[data-setting] .tmb-settings-menu-sub-trigger").map((tile) => tile.querySelector("svg path")?.getAttribute("d") ?? ""),
    });
  };
  /** Presses a key as a browser does: Enter and Space click the button in focus, and Tab moves on through the menu's buttons unless the menu moved it. */
  const press = (key: string) => () => {
    const active = document.activeElement!;
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key });
    active.dispatchEvent(event);
    if (event.defaultPrevented) return;
    if (key === "Enter" || key === " ") active.click();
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
  await run("Space ticks Anthropic", press(" "));
  await run("Tab to OpenAI", press("Tab"));
  await run("Space ticks OpenAI too", press(" "));
  await run("ArrowDown to Not recorded", press("ArrowDown"));
  await run("ArrowDown wraps to All vendors", press("ArrowDown"));
  await run("ArrowUp wraps to Not recorded", press("ArrowUp"));
  await run("ArrowLeft back to Vendor", press("ArrowLeft"));
  await run("ArrowRight enters at the first chosen", press("ArrowRight"));
  await run("ArrowLeft back to Vendor again", press("ArrowLeft"));
  await run("ArrowDown to Family", press("ArrowDown"));
  await run("ArrowDown to Model", press("ArrowDown"));
  await run("ArrowDown to Model ID", press("ArrowDown"));
  await run("ArrowDown to Effort", press("ArrowDown"));
  await run("ArrowDown wraps to Vendor", press("ArrowDown"));
  await run("Enter applies", press("Enter"));

  const tile = (key: string) => document.querySelector(`[data-setting="${key}"] .tmb-settings-menu-sub-trigger`)!;
  const choice = (name: string) => all(".tmb-settings-menu-item").find((el) => el.textContent === name)!;
  const beside = () => document.body.dispatchEvent(new (globalThis as unknown as { Event: new (type: string, init: object) => unknown }).Event("click", { bubbles: true, cancelable: true }));
  await run("open again", () => button().click());
  await run("open Family", () => tile("family").click());
  await run("tick Claude", () => choice("Claude 7").click());
  await run("open Vendor", () => tile("vendor").click());
  await run("untick Anthropic", () => choice("Anthropic 7").click());
  await run("Family under OpenAI", () => tile("family").click());
  await run("Model under OpenAI", () => tile("model").click());
  await run("Model ID under OpenAI", () => tile("model_id").click());
  await run("a click outside applies", beside);

  await run("open to clear", () => button().click());
  await run("open Vendor to clear", () => tile("vendor").click());
  await run("All vendors clears them", () => choice("All vendors").click());
  left = 260;
  await run("clearing nothing, the button having moved", () => choice("All vendors").click());
  await run("Escape drops it", press("Escape"));
  await run("open for no vendor", () => button().click());
  await run("Vendor for no vendor", () => tile("vendor").click());
  await run("untick OpenAI", () => choice("OpenAI 4").click());
  await run("tick Not recorded", () => choice("Not recorded 1").click());
  await run("Not recorded alone applies", beside);
  await run("open and close", () => button().click());
  await run("its own button closes it", () => button().click());
  await run("open for every level", () => button().click());
  await run("Vendor for every level", () => tile("vendor").click());
  await run("untick Not recorded", () => choice("Not recorded 1").click());
  await run("tick OpenAI", () => choice("OpenAI 4").click());
  for (const [key, name] of [["family", "GPT 4"], ["model", "Sol 4"], ["model_id", "gpt-6.2-sol 4"], ["effort", "high 2"]] as const) {
    await run(`open ${key}`, () => tile(key).click());
    await run(`tick ${name}`, () => choice(name).click());
  }
  await run("a choice at every level applies", beside);
  await printReport(steps);
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.stack : error));
    process.exit(1);
  },
);

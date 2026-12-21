// Drives the dashboard's theme settings and Theme menu in a DOM of its own process, as
// data-table-render.ts does, and prints what a user would see after each step as JSON.
//
// Usage: bun theme-menu-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";

export type MenuStep = { step: string; open: string | null; expanded: string[]; groups: string[]; focus: string; colorMode: string | null };
export type SettingsReport = {
  background: { unknown: string; missing: string; kept: string; storedAfterSet: string | null; attributeAfterSet: string | null };
  font: { unknown: string; missing: string; kept: string; storedAfterSet: string | null; attributeAfterSet: string | null };
};
export type ThemeMenuReport = { settings: SettingsReport; steps: MenuStep[] };

type El = {
  className: string;
  textContent: string | null;
  dataset: Record<string, string | undefined>;
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  dispatchEvent(event: unknown): boolean;
  focus(): void;
  click(): void;
};

const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  // happy-dom's Web Animations cannot run motion's animations; motion then jumps each one to its end.
  const { MotionGlobalConfig } = await import("motion/react");
  MotionGlobalConfig.skipAnimations = true;
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ BACKGROUND, FONT }, { ThemeMenu }, { createRoot }, react] = await Promise.all([
    import(path.join(web, "theme", "index.ts")),
    import(path.join(web, "ui", "ThemeMenu.tsx")),
    import("react-dom/client"),
    import("react"),
  ]);
  const { act } = react;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const html = document.documentElement;

  const probe = (setting: typeof BACKGROUND, unknown: string, kept: string, next: string) => {
    localStorage.setItem(setting.key, unknown);
    const fromUnknown = setting.stored();
    localStorage.removeItem(setting.key);
    const fromMissing = setting.stored();
    localStorage.setItem(setting.key, kept);
    const fromKept = setting.stored();
    setting.set(next);
    return {
      unknown: fromUnknown,
      missing: fromMissing,
      kept: fromKept,
      storedAfterSet: localStorage.getItem(setting.key),
      attributeAfterSet: html.getAttribute(`data-${setting.key.replace(/^tmb-/, "")}`),
    };
  };
  const settings: SettingsReport = {
    background: probe(BACKGROUND, "lava-lamp", "aurora", "rain"),
    font: probe(FONT, "Comic Sans", "geist", "system"),
  };

  const root = document.createElement("div") as unknown as El;
  document.body.appendChild(root as unknown as Node);
  await act(async () => createRoot(root).render(react.createElement(ThemeMenu)));
  await act(() => settle());

  const button = () => document.querySelector(".tmb-theme-button") as unknown as El;
  const row = (key: string) => document.querySelector(`.tmb-theme-row[data-setting="${key}"]`) as unknown as El;
  const tile = (key: string) => row(key).querySelector(".tmb-theme-tile")!;
  const describe = (el: Element | null) => {
    if (!el || el === document.body) return "body";
    if (el.classList.contains("tmb-theme-button")) return "button";
    if (el.classList.contains("tmb-theme-panel")) return "panel";
    if (el.classList.contains("tmb-theme-tile")) return `tile:${(el.closest(".tmb-theme-row") as HTMLElement | null)?.dataset["setting"]}`;
    return el.tagName.toLowerCase();
  };
  const steps: MenuStep[] = [];
  const record = (step: string) =>
    steps.push({
      step,
      open: button().getAttribute("aria-expanded"),
      expanded: Array.from(document.querySelectorAll(".tmb-theme-row[data-expanded]"), (r) => (r as HTMLElement).dataset["setting"] ?? ""),
      groups: Array.from(document.querySelectorAll('.tmb-theme-face [role="group"]'), (g) => {
        const choices = Array.from(g.querySelectorAll("button"), (b) => `${b.textContent}${b.getAttribute("aria-pressed") === "true" ? "*" : ""}`);
        return `${g.getAttribute("aria-label")}: ${choices.join(", ")}`;
      }),
      focus: describe(document.activeElement),
      colorMode: html.getAttribute("data-color-mode"),
    });
  const run = async (step: string, action: () => void) => {
    await act(async () => {
      action();
      await settle();
    });
    record(step);
  };
  const pointer = (type: string, el: El, pointerType = "mouse") =>
    el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType }));

  record("closed");
  await run("open", () => button().click());
  await run("point at Font", () => {
    pointer("pointerover", tile("font"));
    pointer("pointerenter", tile("font"));
  });
  await run("point at Background", () => {
    pointer("pointerout", tile("font"));
    pointer("pointerover", tile("background"));
  });
  await run("pointer leaves the menu", () => {
    pointer("pointerout", tile("background"));
    pointer("pointerleave", document.querySelector(".tmb-theme-panel") as unknown as El);
  });
  await run("focus Day/Night", () => tile("colorMode").focus());
  await run("arrow up to Font", () => tile("colorMode").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })));
  await run("tap Background", () => {
    pointer("pointerover", tile("background"), "touch");
    tile("background").click();
  });
  await run("point at Font again", () => pointer("pointerover", tile("font")));
  await run("pick Geist", () => (row("font").querySelectorAll('[role="group"] button')[1] as El).click());
  await run("point at Day/Night", () => pointer("pointerover", tile("colorMode")));
  await run("pick Night", () => (row("colorMode").querySelectorAll('[role="group"] button')[1] as El).click());
  await run("Escape", () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await run("open again", () => button().click());
  await run("outside click", () => document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));

  const report: ThemeMenuReport = { settings, steps };
  process.stdout.write(JSON.stringify(report));
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.stack : error));
    process.exit(1);
  },
);

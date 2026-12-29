// Switches the dashboard between Day and Night in a DOM of its own process, against a stand-in for
// the View Transitions API whose transitions end only when told, and prints what each switch did as JSON.
//
// Usage: bun color-mode-reveal-render.ts [reveal | reduced-motion | no-api]
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

const VARIANTS = ["reveal", "reduced-motion", "no-api"] as const;
export type RevealVariant = (typeof VARIANTS)[number];
export type RevealState = { transitions: number; modes: string[]; animations: number; marked: boolean };
export type RevealReport = Record<string, RevealState>;

type Dom = {
  document: { documentElement: { getAttribute(name: string): string | null; setAttribute(name: string, value: string): void; hasAttribute(name: string): boolean; animate: unknown }; startViewTransition?: unknown };
  matchMedia(query: string): unknown;
  MutationObserver: new (callback: () => void) => { observe(target: unknown, init: { attributes: boolean; attributeFilter: string[] }): void };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
const ORIGIN = { x: 100, y: 100 };

async function main(variant: RevealVariant): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  const win = globalThis as unknown as Dom;
  const html = win.document.documentElement;
  win.matchMedia = (media: string) => ({ media, matches: variant === "reduced-motion" && media.includes("reduce"), addEventListener() {}, removeEventListener() {} });
  html.setAttribute("data-color-mode", "light");

  let transitions = 0;
  let animations = 0;
  let modes: string[] = [];
  const endings: (() => void)[] = [];
  html.animate = () => void animations++;
  if (variant !== "no-api") {
    win.document.startViewTransition = (update: () => void) => {
      transitions++;
      const updated = settle().then(update);
      return { ready: updated, finished: updated.then(() => new Promise<void>((resolve) => endings.push(resolve))) };
    };
  }
  new win.MutationObserver(() => modes.push(html.getAttribute("data-color-mode") ?? "")).observe(html, { attributes: true, attributeFilter: ["data-color-mode"] });

  const { revealColorMode } = await import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "theme", "index.ts"));
  const report: RevealReport = {};
  const during = async (step: string, act: () => void) => {
    transitions = animations = 0;
    modes = [];
    act();
    await settle();
    await settle();
    report[step] = { transitions, modes, animations, marked: html.hasAttribute("data-tmb-reveal") };
  };
  const choose = (...choices: string[]) => () => choices.forEach((mode) => revealColorMode(mode, ORIGIN));
  const end = () => endings.shift()?.();

  await during("Night", choose("dark"));
  await during("Day, Night and Day while the reveal runs", choose("light", "dark", "light"));
  await during("the first reveal ends", end);
  await during("Night then Day again while the second runs", choose("dark", "light"));
  await during("the second reveal ends", end);
  await during("Day while it is Day", choose("light"));
  await printReport(report);
}

const variant = VARIANTS.find((name) => name === (process.argv[2] ?? "reveal"));
(variant ? main(variant) : Promise.reject(new Error(`unknown mode "${process.argv[2]}"; use one of ${VARIANTS.join(", ")}`))).then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.stack : error));
    process.exit(1);
  },
);

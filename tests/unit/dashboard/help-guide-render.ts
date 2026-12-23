// Renders the Issues page's help in a DOM of its own process, as header-and-table-render.ts does, and
// prints as JSON which guides are open as a user opens and folds them, and whether the panel stays.
//
// Usage: bun help-guide-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";

export type GuideReport = { atFirst: number[]; afterThird: number[]; afterThirdAgain: number[]; openAfterLeaving: boolean; openAfterEscape: boolean };

type El = {
  hidden: boolean;
  parentElement: El;
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  appendChild(child: El): void;
  dispatchEvent(event: unknown): void;
  click(): void;
};
type Dom = {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
  document: { body: El; createElement(tag: string): El; dispatchEvent(event: unknown): void };
  PointerEvent: new (type: string, init: object) => unknown;
  KeyboardEvent: new (type: string, init: object) => unknown;
};

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/#/issues" });
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ HELP, PageHelp }, { HOVER_GRACE_MS, HOVER_OPEN_MS }, { createRoot }, { act, createElement }] = await Promise.all([
    import(path.join(web, "shared", "index.ts")),
    import(path.join(web, "shared", "HelpToggletip.tsx")),
    import("react-dom/client"),
    import("react"),
  ]);
  const dom = globalThis as unknown as Dom;
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  await act(async () => createRoot(root).render(createElement(PageHelp, { page: "Issues", help: HELP.issues })));

  const trigger = root.querySelector("[aria-controls]")!;
  const panel = root.querySelector('[role="region"]')!;
  const guides = () => Array.from(root.querySelectorAll("[data-guide]"));
  const open = () => guides().flatMap((guide, at) => (guide.querySelector("ol")!.parentElement.hidden ? [] : [at]));
  const press = (at: number) => act(async () => guides()[at]!.querySelector("button")!.click());
  const point = (target: El, type: string) => act(async () => target.dispatchEvent(new dom.PointerEvent(type, { bubbles: true, pointerType: "mouse" })));
  const wait = (ms: number) => act(async () => Bun.sleep(ms * 2));
  const isOpen = () => trigger.getAttribute("aria-expanded") === "true";

  await point(trigger, "pointerover");
  await wait(HOVER_OPEN_MS);
  if (!isOpen()) throw new Error("the panel did not open on hover");
  const atFirst = open();
  await press(2);
  const afterThird = open();
  await press(2);
  const afterThirdAgain = open();
  await point(panel, "pointerdown");
  await point(panel, "pointerout");
  await wait(HOVER_GRACE_MS);
  const openAfterLeaving = isOpen();
  await act(async () => dom.document.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  const report: GuideReport = { atFirst, afterThird, afterThirdAgain, openAfterLeaving, openAfterEscape: isOpen() };
  process.stdout.write(JSON.stringify(report));
  process.exit(0);
}

void main();

// Renders the Issues page's help in a DOM of its own process, as header-and-table-render.ts does, and
// prints as JSON which guides are open as a user opens and folds them, and whether the panel stays as
// they use the page; then the whole app's, across a filter and a page change.
//
// Usage: bun help-guide-render.ts
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";

export type GuideReport = { atFirst: number[]; afterThird: number[]; afterThirdAgain: number[]; openAfterLeaving: boolean; openAfterPressElsewhere: boolean; openAfterFocusElsewhere: boolean; openAfterEscapeTakenByAField: boolean; openAfterEscape: boolean; openAfterButton: boolean[]; termOpenAfterPressElsewhere: boolean; page: { onIssues: boolean; afterFilter: boolean; afterPageChange: boolean } };

type El = {
  hidden: boolean;
  parentElement: El;
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  appendChild(child: El): void;
  dispatchEvent(event: unknown): void;
  click(): void;
  focus(): void;
};
type Dom = {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
  document: { body: El; createElement(tag: string): El; dispatchEvent(event: unknown): void };
  PointerEvent: new (type: string, init: object) => unknown;
  KeyboardEvent: new (type: string, init: object) => { preventDefault(): void };
  location: { hash: string };
  fetch: unknown;
};

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/#/issues" });
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ App }, { HELP, HelpToggletip, PageHelp }, { HOVER_GRACE_MS, HOVER_OPEN_MS }, { createRoot }, { act, createElement }] = await Promise.all([
    import(path.join(web, "App.tsx")),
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
  const elsewhere = dom.document.createElement("button");
  dom.document.body.appendChild(elsewhere);
  const pressElsewhere = async () => {
    await point(elsewhere, "pointerdown");
    await act(async () => elsewhere.click());
  };
  await pressElsewhere();
  const openAfterPressElsewhere = isOpen();
  await act(async () => trigger.focus());
  await act(async () => elsewhere.focus());
  const openAfterFocusElsewhere = isOpen();
  const escape = (takenByAField = false) =>
    act(async () => {
      const event = new dom.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      if (takenByAField) event.preventDefault();
      dom.document.dispatchEvent(event);
    });
  await escape(true);
  const openAfterEscapeTakenByAField = isOpen();
  await escape();
  const openAfterEscape = isOpen();
  const openAfterButton: boolean[] = [];
  for (let i = 0; i < 2; i++) {
    await act(async () => trigger.click());
    openAfterButton.push(isOpen());
  }

  const termRoot = dom.document.createElement("div");
  dom.document.body.appendChild(termRoot);
  await act(async () => createRoot(termRoot).render(createElement(HelpToggletip, { term: true, page: "Symbols", help: { intro: "What it counts." }, defaultOpen: true })));
  await pressElsewhere();
  const termOpenAfterPressElsewhere = termRoot.querySelector("[aria-controls]")!.getAttribute("aria-expanded") === "true";

  dom.fetch = () => new Promise(() => {});
  const appRoot = dom.document.createElement("div");
  dom.document.body.appendChild(appRoot);
  await act(async () => createRoot(appRoot).render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(App))));
  const pageHelp = () => appRoot.querySelector(".tmb-page-help [aria-controls]")!;
  const pageHelpOpen = () => pageHelp().getAttribute("aria-expanded") === "true";
  const goTo = (hash: string) =>
    act(async () => {
      dom.location.hash = hash;
      await Bun.sleep(20);
    });
  await act(async () => pageHelp().click());
  const onIssues = pageHelpOpen();
  await goTo("#/issues?state=closed");
  const afterFilter = pageHelpOpen();
  await goTo("#/tasks");
  const page = { onIssues, afterFilter, afterPageChange: pageHelpOpen() };

  const report: GuideReport = { atFirst, afterThird, afterThirdAgain, openAfterLeaving, openAfterPressElsewhere, openAfterFocusElsewhere, openAfterEscapeTakenByAField, openAfterEscape, openAfterButton, termOpenAfterPressElsewhere, page };
  process.stdout.write(JSON.stringify(report));
  process.exit(0);
}

void main();

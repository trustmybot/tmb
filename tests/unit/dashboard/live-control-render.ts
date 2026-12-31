// Renders the header's Live control in a DOM of its own process, as header-and-table-render.ts does,
// and prints what a user would meet in it as JSON: the control with no details, then with two, closed,
// opened by a press, closed by Escape, and closed by a press outside it.
//
// Usage: bun live-control-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

export type LiveState = { tag: string | null; name: string | null; expanded: string | null; popover: string | null; rows: string[]; focusOnControl: boolean; clock: boolean };
export type LiveControlReport = { plain: LiveState; closed: LiveState; opened: LiveState; afterEscape: LiveState; afterPressOutside: LiveState; noAccount: LiveState };

type El = {
  tagName: string;
  textContent: string | null;
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  appendChild(child: El): void;
  dispatchEvent(event: Event): boolean;
  click(): void;
};
type Dom = { KeyboardEvent: new (type: string, init: { key: string; bubbles: boolean }) => Event; IS_REACT_ACT_ENVIRONMENT?: boolean; document: { body: El; activeElement: El | null; createElement(tag: string): El } };

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ LiveControl }, { identityDetails }, { PersonIcon, DeviceDesktopIcon }, { createRoot }, react] = await Promise.all([
    import(path.join(web, "ui", "LiveControl.tsx")),
    import(path.join(web, "shared", "ProjectIdentity.tsx")),
    import("@primer/octicons-react"),
    import("react-dom/client"),
    import("react"),
  ]);
  const { act, createElement } = react;
  const dom = globalThis as unknown as Dom;
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  const mount = async (details: unknown[]) => {
    const root = dom.document.createElement("div");
    dom.document.body.appendChild(root);
    await act(async () => createRoot(root).render(createElement(LiveControl, { details })));
    return root;
  };
  const state = (root: El): LiveState => {
    const live = root.querySelector("[data-live]");
    const control = live?.querySelector("button") ?? null;
    const popover = live?.querySelector('[role="dialog"]') ?? null;
    return {
      tag: (control ?? live)?.tagName.toLowerCase() ?? null,
      name: control?.getAttribute("aria-label") ?? null,
      expanded: control?.getAttribute("aria-expanded") ?? null,
      popover: popover?.getAttribute("aria-label") ?? null,
      rows: Array.from(popover?.querySelectorAll("[data-live-detail]") ?? [], (row) => `${row.querySelector("dt")?.textContent}: ${row.querySelector("dd")?.textContent}`),
      focusOnControl: control !== null && dom.document.activeElement === control,
      clock: live?.querySelector("time") !== null && live?.textContent?.includes("Live") === true,
    };
  };

  const plain = state(await mount([]));
  const root = await mount([
    { label: "Remote account", icon: PersonIcon, content: "octo-cat" },
    { label: "Machine", icon: DeviceDesktopIcon, content: "build-box" },
  ]);
  const control = root.querySelector("[data-live] button")!;
  const closed = state(root);
  await act(async () => control.click());
  const opened = state(root);
  await act(async () => root.querySelector('[role="dialog"]')!.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  const afterEscape = state(root);
  await act(async () => control.click());
  await act(async () => dom.document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })));
  const afterPressOutside = state(root);
  const unset = await mount(identityDetails({ account: null, all: false, logins: [], machine: "build-box", user: null }));
  await act(async () => unset.querySelector("[data-live] button")!.click());
  const report: LiveControlReport = { plain, closed, opened, afterEscape, afterPressOutside, noAccount: state(unset) };
  await printReport(report);
  process.exit(0);
}

void main();

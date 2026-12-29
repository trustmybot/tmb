// Renders an issue's note box in a DOM of its own process, as issue-filters-render.ts does, saves a
// note, a decision chosen by arrow key, and a note chosen back by click, and prints what a user
// would see after each step, and every body sent, as JSON.
//
// Usage: bun composer-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";
import { drawnPage } from "./drawn-page.ts";

export type ComposerView = {
  step: string;
  selects: number;
  group: string | null;
  labelText: string;
  labelWraps: boolean;
  options: Array<{ name: string; role: string | null; checked: string | null; tabStop: boolean; bold: boolean; focused: boolean }>;
  submit: string;
};
export type ComposerRun = { views: ComposerView[]; sent: Array<{ url: string; body: unknown }> };

type El = {
  textContent: string | null;
  value: string;
  previousElementSibling: El | null;
  classList: { contains(name: string): boolean };
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  dispatchEvent(event: unknown): boolean;
  focus(): void;
  click(): void;
};
type Dom = {
  document: { body: { appendChild(child: El): void }; createElement(tag: string): El; activeElement: El | null };
  HTMLTextAreaElement: { prototype: object };
  Event: new (type: string, init: object) => unknown;
  KeyboardEvent: new (type: string, init: object) => unknown;
  fetch: unknown;
};

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  const dom = globalThis as unknown as Dom;
  const sent: ComposerRun["sent"] = [];
  dom.fetch = async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === "POST") sent.push({ url, body: JSON.parse(init.body ?? "null") });
    return { ok: true, status: 200, json: async () => ({ token: "t" }) };
  };
  const composer = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "issues", "Composer.tsx");
  const [{ Composer }, { createRoot }, react, query] = await Promise.all([
    import(composer),
    import("react-dom/client"),
    import("react"),
    import("@tanstack/react-query"),
  ]);
  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  const client = new query.QueryClient();
  const settle = drawnPage(root, client);
  createRoot(root).render(
    react.createElement(query.QueryClientProvider, { client }, react.createElement(Composer, { id: "I1", open: true, issue: { updated_at: "u" } })),
  );
  await settle();

  const group = () => root.querySelector("[role=radiogroup]");
  const options = () => Array.from(root.querySelectorAll("[role=radiogroup] button"));
  const submit = () => root.querySelector("button[type=submit]")!;
  const views: ComposerView[] = [];
  const view = (step: string) =>
    views.push({
      step,
      selects: root.querySelectorAll("select").length,
      group: group()?.getAttribute("aria-label") ?? null,
      labelText: group()?.previousElementSibling?.textContent ?? "",
      labelWraps: !(group()?.previousElementSibling?.classList.contains("whitespace-nowrap") ?? false),
      options: options().map((b) => ({
        name: b.textContent ?? "",
        role: b.getAttribute("role"),
        checked: b.getAttribute("aria-checked"),
        tabStop: b.getAttribute("tabindex") === "0",
        bold: b.classList.contains("font-semibold"),
        focused: dom.document.activeElement === b,
      })),
      submit: submit().textContent ?? "",
    });
  const save = async (text: string) => {
    const area = root.querySelector("textarea")!;
    // React ignores a value set through the element's own setter, which it tracks.
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(area, text);
    area.dispatchEvent(new dom.Event("input", { bubbles: true }));
    await settle();
    submit().click();
    await settle();
  };
  const press = async (key: string) => {
    const at = options().find((b) => b.getAttribute("aria-checked") === "true")!;
    at.focus();
    at.dispatchEvent(new dom.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    await settle();
  };

  view("loaded");
  await save("first");
  await press("ArrowRight");
  view("arrow right");
  await save("second");
  view("decision saved");
  await press("ArrowRight");
  options()[0]!.click();
  await settle();
  view("note clicked");
  await save("third");
  await printReport({ views, sent } satisfies ComposerRun);
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.message : error));
    process.exit(1);
  },
);

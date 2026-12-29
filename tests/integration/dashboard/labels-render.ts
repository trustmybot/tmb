// Uses the dashboard's page as a person would, against a running server and in a process of its own,
// as render-page.ts does, and prints what the page showed after each action as JSON.
//
// Usage: bun labels-render.ts <base url> <hash> '<actions as JSON>'
// An action clicks the button of that name, turns the checkbox of that name on or off, types into the field of that name, waits for a text, or saves
// a list, of labels or of what is sent, as another open page would.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";
import { contentOf } from "./manage-card.ts";
import { DEADLINE_MS, newsTurn, settledPage } from "./settled.ts";

export type LabelsAction = { click: string } | { check: string } | { type: string; text: string } | { wait: string } | { savedElsewhere: { list: unknown; read: unknown } } | { syncElsewhere: { push: string[]; read: string[] } };
export type LabelsView = { title: string; text: string; dock: string[]; alerts: { row: string | null; text: string }[]; rows: Record<string, string>; areas: string[]; buttons: string[]; disabled: string[]; fields: Record<string, string>; links: Record<string, string>; selects: number };

type El = {
  textContent: string | null;
  value: string;
  disabled: boolean;
  getAttribute(name: string): string | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  closest(selector: string): El | null;
  dispatchEvent(event: Event): boolean;
  click(): void;
};
type Dom = { document: { title: string; body: { appendChild(child: El): void }; createElement(tag: string): El }; window: { location: { hash: string } } };

async function main(): Promise<void> {
  const [base, hash, actionsJson] = process.argv.slice(2);
  if (base === undefined || hash === undefined || actionsJson === undefined) throw new Error("usage: bun labels-render.ts <base url> <hash> '<actions as JSON>'");
  GlobalRegistrator.register({ url: base });
  // A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
  const app = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "App.tsx");
  const [{ App }, { createRoot }, { QueryClient, QueryClientProvider }, react] = await Promise.all([import(app), import("react-dom/client"), import("@tanstack/react-query"), import("react")]);
  const dom = globalThis as unknown as Dom;
  dom.window.location.hash = hash;
  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  createRoot(root).render(react.createElement(QueryClientProvider, { client }, react.createElement(App)));
  const settle = settledPage(dom.document.body, client);
  const turn = newsTurn(client);

  const { page, within } = contentOf(hash, dom.document.body, root);
  const all = (selector: string) => Array.from(page().querySelectorAll(within(selector)));
  const text = (el: El) => (el.textContent ?? "").trim();
  const nameOf = (el: El) => el.getAttribute("aria-label") ?? text(el);
  const until = async <T>(what: string, find: () => T | undefined | false): Promise<T> => {
    const deadline = Date.now() + DEADLINE_MS;
    for (;;) {
      const found = find();
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`the page never showed ${what}; it shows: ${text(page()).slice(0, 1500)}`);
      await turn();
    }
  };

  const saveElsewhere = async (route: string, body: unknown): Promise<void> => {
    const { token } = (await (await fetch("/api/token")).json()) as { token: string };
    const res = await fetch(`/api/${route}`, { method: "POST", headers: { "content-type": "application/json", "x-tmb-token": token }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`the other page's save answered ${res.status}`);
  };
  const act = async (action: LabelsAction): Promise<void> => {
    if ("click" in action) (await until(`the button ${action.click}`, () => all("main button").find((b) => nameOf(b) === action.click && !b.disabled))).click();
    else if ("check" in action) (await until(`the checkbox ${action.check}`, () => all('main input[type="checkbox"]').find((el) => nameOf(el) === action.check && !el.disabled))).click();
    else if ("type" in action) {
      const field = await until(`the field ${action.type}`, () => all("main input").find((el) => nameOf(el) === action.type));
      // React ignores a value set through the element's own setter, which it tracks.
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, action.text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    } else if ("savedElsewhere" in action) await saveElsewhere("labels", action.savedElsewhere);
    else if ("syncElsewhere" in action) await saveElsewhere("sync", action.syncElsewhere);
    else await until(action.wait, () => text(page()).includes(action.wait));
    await settle();
  };

  const views: LabelsView[] = [];
  for (const action of JSON.parse(actionsJson) as LabelsAction[]) {
    await act(action);
    views.push({
      title: dom.document.title,
      text: text(page()),
      dock: Array.from(root.querySelectorAll('nav [aria-current="page"]')).map(text),
      alerts: all('main [role="alert"]').map((el) => ({ row: el.closest("[data-label-row]")?.getAttribute("data-label-row") ?? null, text: text(el) })),
      rows: Object.fromEntries(all("main [data-label-row]").map((el) => [el.getAttribute("data-label-row"), text(el)])),
      areas: all("main [data-graph-area]").map(text),
      buttons: all("main button").map(nameOf),
      disabled: all("main button").filter((b) => b.disabled).map(nameOf),
      fields: Object.fromEntries(all("main input").map((el) => [nameOf(el), el.value])),
      links: Object.fromEntries(all("main a").map((el) => [text(el), el.getAttribute("href") ?? ""])),
      selects: all("select").length,
    });
  }
  await printReport(views);
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.message : error));
    process.exit(1);
  },
);

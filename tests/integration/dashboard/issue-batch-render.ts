// Selects issues on the dashboard's Issues page and changes them together, as a person would, against a running server and
// in a process of its own, as new-issue-render.ts does, and prints what the page showed after each step as JSON.
//
// Usage: bun issue-batch-render.ts <base url> <hash> '<steps as JSON>'
// A step presses the head's checkbox, a row (with Shift, or by Space), a button by its name, a menu's items, or turns a menu's wheel to each of them and keeps the last by its button unless the menu `stays` open, a key where the focus is, or beside everything, goes to another address, or changes an issue by its id as another page would.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";
import { DEADLINE_MS, newsTurn, settledPage } from "./settled.ts";

export type BatchStep = { box: true } | { row: string; shift?: true; space?: true } | { press: string } | { menu: string; items: string[]; stays?: true } | { key: "Escape" | "Enter" | "Tab" } | { outside: true } | { goTo: string } | { elsewhere: string; change: Record<string, unknown> };
export type BatchView = {
  hash: string;
  box: { name: string | null; checked: boolean; mixed: string | null } | null;
  /** Each row in the order shown: its title, whether it is pinned, whether its checkbox is on, null for none, and the changes not saved. */
  rows: Array<{ title: string; pinned: boolean; selected: boolean | null; changes?: string[] }>;
  pinButtons: number;
  count: string | null;
  live: string | null;
  /** The head's buttons by name, a disabled one in brackets. */
  head: string[];
  /** The open menu's items: the name, and whether it is checked, or turned to in a wheel. */
  menu: Array<[string, string | null]>;
  report: string | null;
  failures: Array<{ text: string; href: string | null }>;
  /** How often the list was read so far. */
  listReads: number;
  /** The changes sent so far. */
  writes: Array<{ path: string; body: Record<string, unknown> }>;
};

/** The items of the open menu, a list's or a wheel's. */
const ITEMS = '[role="menu"]:not([hidden]) [role^="menuitem"], [data-header-button] [role="option"]';

type El = {
  textContent: string | null;
  checked: boolean;
  disabled: boolean;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  dispatchEvent(event: Event): boolean;
  focus(): void;
  click(): void;
};
type Dom = {
  document: { body: El & { appendChild(child: El): void }; createElement(tag: string): El; activeElement: El | null };
  window: { location: { hash: string } };
  MouseEvent: new (type: string, init: object) => Event;
  KeyboardEvent: new (type: string, init: object) => Event;
};

async function main(): Promise<void> {
  const [base, hash, stepsJson] = process.argv.slice(2);
  if (base === undefined || hash === undefined || stepsJson === undefined) throw new Error("usage: bun issue-batch-render.ts <base url> <hash> '<steps as JSON>'");
  GlobalRegistrator.register({ url: base });
  const writes: BatchView["writes"] = [];
  let listReads = 0;
  const serverFetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "POST") writes.push({ path: String(input), body: JSON.parse(String(init.body)) as Record<string, unknown> });
    else if (/\/api\/issues(\?|$)/.test(String(input))) listReads += 1;
    return serverFetch(input, init);
  }) as typeof fetch;
  // A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
  const app = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "App.tsx");
  const [{ App }, { createRoot }, { QueryClient, QueryClientProvider }, react] = await Promise.all([import(app), import("react-dom/client"), import("@tanstack/react-query"), import("react")]);
  const dom = globalThis as unknown as Dom;
  dom.window.location.hash = hash;
  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  createRoot(root as never).render(react.createElement(QueryClientProvider, { client }, react.createElement(App)));
  const settle = settledPage(dom.document.body, client);
  const turn = newsTurn(client);

  const all = (selector: string, from: El = root) => Array.from(from.querySelectorAll(selector));
  const text = (el: El | null | undefined) => (el?.textContent ?? "").trim();
  const named = (el: El) => el.getAttribute("aria-label") ?? text(el);
  const until = async <T>(what: string, find: () => T | undefined | null | false): Promise<T> => {
    const deadline = Date.now() + DEADLINE_MS;
    for (;;) {
      const found = find();
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`the page never showed ${what}; it shows: ${text(root).slice(0, 1500)}`);
      await turn();
    }
  };
  const box = () => root.querySelector('[data-tour="select-issues"] input');
  const rows = () => all("li[data-hover-highlight-row]");
  const titleOf = (row: El) => text(row.querySelector("[data-row-title] > a"));
  const button = (name: string) => all("[data-list-header] button, [data-batch-report] button").find((el) => named(el) === name && !el.disabled);

  const act = async (step: BatchStep): Promise<void> => {
    if ("box" in step) (await until("the head's checkbox", box)).click();
    else if ("row" in step) {
      const row = await until(`the row ${step.row}`, () => rows().find((el) => titleOf(el) === step.row));
      if (step.space) row.dispatchEvent(new dom.KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
      else row.dispatchEvent(new dom.MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: step.shift === true }));
    } else if ("press" in step) (await until(`the button ${step.press}`, () => button(step.press))).click();
    else if ("menu" in step) {
      (await until(`the button ${step.menu}`, () => button(step.menu))).click();
      for (const item of step.items) (await until(`the item ${item}`, () => all(ITEMS).find((el) => [text(el), text(el.querySelector("span.truncate"))].includes(item) && !el.disabled))).click();
      await settle();
      if (step.items.length > 0 && !step.stays && root.querySelector("[data-header-button] [role=dialog]")) button(step.menu)!.click();
    } else if ("key" in step) (dom.document.activeElement ?? dom.document.body).dispatchEvent(new dom.KeyboardEvent("keydown", { key: step.key, bubbles: true, cancelable: true }));
    else if ("outside" in step) dom.document.body.click();
    else if ("goTo" in step) dom.window.location.hash = step.goTo;
    else {
      const { token } = (await (await serverFetch(new URL("/api/token", base))).json()) as { token: string };
      const { issue } = (await (await serverFetch(new URL(`/api/issues/${step.elsewhere}`, base))).json()) as { issue: { updated_at: string } };
      const answer = await serverFetch(new URL(`/api/issues/${step.elsewhere}/edit`, base), { method: "POST", headers: { "content-type": "application/json", "x-tmb-token": token, origin: new URL(base).origin }, body: JSON.stringify({ updated_at: issue.updated_at, ...step.change }) });
      if (!answer.ok) throw new Error(`the change elsewhere was refused: ${await answer.text()}`);
    }
    await settle();
    await until("the end of the change", () => client.isMutating() === 0);
    await settle();
  };

  const views: BatchView[] = [];
  await until("the issues", () => rows().length > 0);
  await settle();
  for (const step of JSON.parse(stepsJson) as BatchStep[]) {
    await act(step);
    const head = box();
    const count = root.querySelector("[data-selected-count]");
    views.push({
      hash: dom.window.location.hash,
      box: head && { name: head.getAttribute("aria-label"), checked: head.checked, mixed: head.getAttribute("aria-checked") },
      rows: rows().map((row) => ({ title: titleOf(row), pinned: row.hasAttribute("data-pinned-row"), selected: row.querySelector("input[type=checkbox]")?.checked ?? null, ...(row.querySelector("[data-row-change]") && { changes: all("[data-row-change]", row).map(text) }) })),
      pinButtons: all("[data-pin]").length,
      count: count && text(count),
      live: count?.getAttribute("aria-live") ?? null,
      head: all("[data-list-header] button:not([role])").map((el) => (el.disabled ? `[${named(el)}]` : named(el))),
      menu: all(ITEMS).map((el) => [text(el.querySelector("span.truncate") ?? el), el.getAttribute("aria-checked") ?? el.getAttribute("aria-selected")]),
      report: text(root.querySelector("[data-batch-report] p")) || null,
      failures: all("[data-batch-failure]").map((el) => ({ text: text(el), href: el.querySelector("a")!.getAttribute("href") })),
      listReads,
      writes: [...writes],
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

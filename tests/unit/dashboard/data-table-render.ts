// Renders the dashboard's DataTable in a DOM of its own process, types the filter text when one is
// given, clicks a column's header once, then once more, and prints the rows and the header's aria-sort after each step as JSON. Its own process,
// as render-page.ts says, gives it a fresh React whatever other test file rendered first.
//
// Usage: bun data-table-render.ts '<rows as JSON>' '<columns as JSON>' <header to click> [filter text]
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";
import { drawnPage } from "./drawn-page.ts";

export type TableStep = { rows: string[][]; ariaSort: string | null };

type El = {
  textContent: string | null;
  value?: string;
  dispatchEvent(event: unknown): boolean;
  getAttribute(name: string): string | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  querySelector(selector: string): El | null;
  click(): void;
};
type Dom = { document: { body: { appendChild(child: El): void }; createElement(tag: string): El } };

async function main(): Promise<void> {
  const [rowsJson, columnsJson, header, filter] = process.argv.slice(2);
  if (rowsJson === undefined || columnsJson === undefined || header === undefined) throw new Error("usage: bun data-table-render.ts '<rows>' '<columns>' <header>");
  GlobalRegistrator.register();
  // A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
  const table = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "DataTable.tsx");
  const [{ DataTable }, { createRoot }, react] = await Promise.all([import(table), import("react-dom/client"), import("react")]);
  const dom = globalThis as unknown as Dom;
  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  const settle = drawnPage(root);
  createRoot(root).render(react.createElement(DataTable, { rows: JSON.parse(rowsJson), columns: JSON.parse(columnsJson) }));

  const th = () => Array.from(root.querySelectorAll("th")).find((h) => h.textContent === header);
  const step = (): TableStep => ({
    rows: Array.from(root.querySelectorAll("tbody tr"), (tr) => Array.from(tr.querySelectorAll("td"), (td) => td.textContent ?? "")),
    ariaSort: th()?.getAttribute("aria-sort") ?? null,
  });
  await settle();
  if (filter !== undefined) {
    root.querySelector("button[aria-expanded]")?.click();
    await settle();
    const input = root.querySelectorAll("input")[0];
    if (!input) throw new Error("no filter input");
    // React tracks the value it last set, so the native setter makes the change visible to onChange.
    const setValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set;
    setValue?.call(input, filter);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
  }
  const out: TableStep[] = [step()];
  for (let i = 0; i < 2; i++) {
    const button = th()?.querySelectorAll("button")[0];
    if (!button) throw new Error(`no header button "${header}"; the table shows: ${root.textContent}`);
    button.click();
    await settle();
    out.push(step());
  }
  await printReport(out);
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.message : error));
    process.exit(1);
  },
);

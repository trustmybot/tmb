// Renders the dashboard's DataTable with pins in a DOM of its own process, clicks the Name header
// twice and then a row's pin button, and prints each step's rows and the toggles asked for as JSON.
//
// Usage: bun data-table-pins-render.ts '<rows as JSON>' '<pinned names as JSON>' <name of the row to toggle>
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { drawnPage } from "./drawn-page.ts";

export type PinStep = { pinned: string[]; listed: string[] };
export type PinRun = { steps: PinStep[]; toggled: Array<{ name: string; pinned: boolean }> };

type El = {
  textContent: string | null;
  getAttribute(name: string): string | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  click(): void;
};
type Dom = { document: { body: { appendChild(child: El): void }; createElement(tag: string): El } };
type Row = Record<string, unknown>;

async function main(): Promise<void> {
  const [rowsJson, pinnedJson, target] = process.argv.slice(2);
  if (rowsJson === undefined || pinnedJson === undefined || target === undefined) throw new Error("usage: bun data-table-pins-render.ts '<rows>' '<pinned>' <name>");
  GlobalRegistrator.register();
  const table = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "DataTable.tsx");
  const [{ DataTable }, { createRoot }, react] = await Promise.all([import(table), import("react-dom/client"), import("react")]);
  const rows = JSON.parse(rowsJson) as Row[];
  const pinnedNames = JSON.parse(pinnedJson) as string[];
  const toggled: PinRun["toggled"] = [];
  const pins = {
    rows: pinnedNames.map((name) => rows.find((r) => r["name"] === name) ?? { name }),
    keyOf: (r: Row) => String(r["name"]),
    nameOf: (r: Row) => String(r["name"]),
    toggle: (r: Row, pinned: boolean) => toggled.push({ name: String(r["name"]), pinned }),
    busy: false,
    error: null,
  };
  const columns = [
    { key: "name", header: "Name" },
    { key: "count", header: "Count" },
  ];
  const dom = globalThis as unknown as Dom;
  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  const settle = drawnPage(root);
  createRoot(root).render(react.createElement(DataTable, { rows, columns, pins }));

  const names = (selector: string) => Array.from(root.querySelectorAll(selector), (tr) => tr.querySelectorAll("td")[1]?.textContent ?? "");
  const step = (): PinStep => ({ pinned: names("tbody[data-pinned-rows] tr[data-pinned-row]"), listed: names("tbody:not([data-pinned-rows]) tr") });
  const header = () => Array.from(root.querySelectorAll("th")).find((h) => h.textContent === "Name")?.querySelectorAll("button")[0];
  await settle();
  const steps = [step()];
  for (let i = 0; i < 2; i++) {
    header()?.click();
    await settle();
    steps.push(step());
  }
  const button = Array.from(root.querySelectorAll("button[data-pin]")).find((b) => (b.getAttribute("aria-label") ?? "").endsWith(` ${target}`));
  if (!button) throw new Error(`no pin button for ${target}`);
  button.click();
  await settle();
  process.stdout.write(JSON.stringify({ steps, toggled } satisfies PinRun));
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.message : error));
    process.exit(1);
  },
);

// The dashboard's DataTable on @tanstack/react-table 9: it renders its rows, filters them by the text
// typed, and sorts them by a column when its header is clicked.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TableStep } from "./data-table-render.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const DATA_TABLE = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "DataTable.tsx");
const RENDER = path.join(import.meta.dir, "data-table-render.ts");

const columns = [
  { key: "name", header: "Name" },
  { key: "count", header: "Count" },
];
const rows = [
  { name: "beta", count: 2 },
  { name: "alpha", count: 10 },
  { name: "gamma", count: 1 },
];

async function clickThrough(header: string, data: object[] = rows, filter?: string): Promise<TableStep[]> {
  const args = [RENDER, JSON.stringify(data), JSON.stringify(columns), header, ...(filter === undefined ? [] : [filter])];
  const proc = Bun.spawn(["bun", ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`data-table-render.ts exited ${code}: ${err}`);
  return JSON.parse(out) as TableStep[];
}

describe("DataTable", () => {
  test("DataTable renders every row in the order given, with unsorted headers", async () => {
    const { DataTable } = await import(DATA_TABLE);
    const html = renderToStaticMarkup(createElement(DataTable, { rows, columns }));
    expect(html.match(/<tbody>.*<\/tbody>/s)?.[0].match(/<tr/g)?.length).toBe(3);
    expect(html.indexOf("beta")).toBeLessThan(html.indexOf("alpha"));
    expect(html.indexOf("alpha")).toBeLessThan(html.indexOf("gamma"));
    expect(html.match(/aria-sort="none"/g)?.length).toBe(2);
    expect(html).toContain('aria-label="Search: Filter rows"');
  });

  test("DataTable keeps its main column at a readable width, so the card scrolls before it squeezes", async () => {
    const { DataTable } = await import(DATA_TABLE);
    const html = renderToStaticMarkup(createElement(DataTable, { rows, columns: [{ key: "name", header: "Name", main: true, truncate: true }, ...columns.slice(1)] }));
    const nameCell = html.match(/<td class="([^"]*)"[^>]*>beta/)?.[1] ?? "";
    expect(nameCell.split(" ")).toEqual(expect.arrayContaining(["w-full", "min-w-72", "max-w-0", "truncate"]));
    expect(html).toContain("overflow-x-auto");
  });

  test("DataTable shows a column only from the width its hideBelow names", async () => {
    const { DataTable } = await import(DATA_TABLE);
    for (const [width, hidden] of [["lg", "max-lg:hidden"], ["xl", "max-xl:hidden"], ["2xl", "max-2xl:hidden"]] as const) {
      const html = renderToStaticMarkup(createElement(DataTable, { rows, columns: [columns[0], { ...columns[1], hideBelow: width }] }));
      expect(html.split(hidden).length - 1).toBe(1 + rows.length);
    }
  });

  test("DataTable gives each row the tone its rowTone names, for the spotlight", async () => {
    const { DataTable } = await import(DATA_TABLE);
    const html = renderToStaticMarkup(createElement(DataTable, { rows, columns, rowTone: (r: { count: number }) => (r.count > 1 ? "run" : undefined) }));
    expect(html.match(/data-spot-tone="([a-z]+)"/g)).toEqual(['data-spot-tone="run"', 'data-spot-tone="run"']);
  });

  test("DataTable with no rows shows its empty state", async () => {
    const { DataTable } = await import(DATA_TABLE);
    expect(renderToStaticMarkup(createElement(DataTable, { rows: [], columns }))).toContain("No Rows Yet");
  });

  test("DataTable sorts a text column ascending, then descending, on header clicks", async () => {
    const steps = await clickThrough("Name");
    expect(steps.map((s) => s.rows.map((r) => r[0]))).toEqual([
      ["beta", "alpha", "gamma"],
      ["alpha", "beta", "gamma"],
      ["gamma", "beta", "alpha"],
    ]);
    expect(steps.map((s) => s.ariaSort)).toEqual(["none", "ascending", "descending"]);
  });

  test("DataTable sorts a number column by value, descending first", async () => {
    const steps = await clickThrough("Count");
    expect(steps.map((s) => s.rows.map((r) => r[1]))).toEqual([
      ["2", "10", "1"],
      ["10", "2", "1"],
      ["1", "2", "10"],
    ]);
    expect(steps.map((s) => s.ariaSort)).toEqual(["none", "descending", "ascending"]);
  });

  test("DataTable sorts a number column with an empty value by number, the empty value lowest", async () => {
    const data = [{ name: "a", count: 2 }, { name: "b", count: 10 }, { name: "c", count: null }, { name: "d", count: 1 }];
    const steps = await clickThrough("Count", data);
    expect(steps.map((s) => s.rows.map((r) => r[1]))).toEqual([
      ["2", "10", "—", "1"],
      ["10", "2", "1", "—"],
      ["—", "1", "2", "10"],
    ]);
    expect(steps.map((s) => s.ariaSort)).toEqual(["none", "descending", "ascending"]);
  });

  test("DataTable renders an empty value as a muted dash", async () => {
    const { DataTable } = await import(DATA_TABLE);
    const html = renderToStaticMarkup(createElement(DataTable, { rows: [{ name: "a", count: null }, { name: "b" }], columns }));
    expect(html.match(/<span class="text-fg-muted">—<\/span>/g)?.length).toBe(2);
  });

  test("DataTable's filter matches number and string cells", async () => {
    const data = [{ name: "beta", count: 2 }, { name: "alpha", count: 10 }, { name: "gamma", count: null }];
    expect((await clickThrough("Name", data, "10"))[0]?.rows.map((r) => r[0])).toEqual(["alpha"]);
    expect((await clickThrough("Name", data, "AMM"))[0]?.rows.map((r) => r[0])).toEqual(["gamma"]);
  });

  test("DataTable sorts text with numbers in it in natural order, version 9's alphanumeric sort", async () => {
    const steps = await clickThrough("Name", [{ name: "task 10" }, { name: "task 9" }, { name: "task 100" }]);
    expect(steps[1]?.rows.map((r) => r[0])).toEqual(["task 9", "task 10", "task 100"]);
  });
});

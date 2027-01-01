// The dashboard's DataTable on @tanstack/react-table 9: it renders its rows, filters them by the text
// typed, and sorts them by a column when its header is clicked.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { closePageWindow, openPageWindow } from "../../lib/page-window.ts";
import type { TableStep } from "./data-table-render.ts";

setDefaultTimeout(30_000);

const DATA_TABLE = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "DataTable.tsx");
const RENDER = path.join(import.meta.dir, "data-table-render.ts");
const SKIN = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "theme", "skin.css");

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

  test("DataTable gives its main column the room left and keeps 40 characters of it on a card from 48rem, so the card scrolls before it squeezes", async () => {
    const { DataTable } = await import(DATA_TABLE);
    const html = renderToStaticMarkup(createElement(DataTable, { rows, columns: [{ key: "name", header: "Name", main: true, truncate: true }, ...columns.slice(1)] }));
    const nameCell = html.match(/<td class="([^"]*)"[^>]*>beta/)?.[1] ?? "";
    expect(nameCell.split(" ")).toEqual(expect.arrayContaining(["w-full", "max-w-0", "@min-[48rem]:min-w-[calc(40ch+2rem)]", "truncate"]));
    const countCell = html.match(/<td class="([^"]*)"[^>]*>2</)?.[1] ?? "";
    expect(countCell.split(" ")).toContain("whitespace-nowrap");
    expect(countCell.split(" ")).not.toContain("w-full");
    expect(html).toMatch(/class="[^"]*@container[^"]*overflow-x-auto/);
  });

  test("a number column and its heading stand at the right, in digits of equal width, its sort arrow before its name", async () => {
    const { DataTable } = await import(DATA_TABLE);
    const html = renderToStaticMarkup(createElement(DataTable, { rows, columns: [columns[0], { ...columns[1], align: "end" }] }));
    const cells = [...html.matchAll(/<td class="([^"]*)"/g)].map((cell) => ["text-right", "tabular-nums"].map((name) => cell[1]!.split(" ").includes(name)));
    expect(cells.slice(0, 2)).toEqual([[false, false], [true, true]]);
    const [first, second] = html.split("<th ").slice(1).map((heading) => heading.split("</th>")[0]!);
    expect([first!.includes("justify-end"), second!.includes("justify-end")]).toEqual([false, true]);
    expect(second!.indexOf("<svg")).toBeLessThan(second!.indexOf("</svg>" + columns[1]!.header));
  });

  test("the figures of Conversations and Days are number columns", async () => {
    const { CONVERSATION_MEASURE_COLUMNS, DAY_MEASURE_COLUMNS } = await import(path.join(path.dirname(DATA_TABLE), "..", "views", "runs", "RunsView.tsx"));
    const numbers = (of: { key: string; align?: string }[]) => of.filter(({ align }) => align === "end").map(({ key }) => key);
    expect(numbers(CONVERSATION_MEASURE_COLUMNS)).toEqual(["sessions", "runs", "unmeasured", "tokens", "amount"]);
    expect(numbers(DAY_MEASURE_COLUMNS)).toEqual(["runs", "unmeasured", "tokens", "duration_ms"]);
  });

  test("DataTable marks no more content to the side while the table fits its card", async () => {
    const { DataTable } = await import(DATA_TABLE);
    expect(renderToStaticMarkup(createElement(DataTable, { rows, columns }))).not.toContain("data-table-more");
  });

  test("DataTable sizes its header text, row height and sort arrow from the skin's tokens, at the body text's size", async () => {
    const { DataTable } = await import(DATA_TABLE);
    const html = renderToStaticMarkup(createElement(DataTable, { rows, columns }));
    const th = html.match(/<th[^>]*class="([^"]*)"/)?.[1] ?? "";
    const button = html.match(/<button[^>]*data-sort-target=""[^>]*class="([^"]*)"/)?.[1] ?? "";
    expect(th.split(" ")).toContain("text-(length:--tmb-table-head-text)");
    expect(th.split(" ")).not.toContain("text-xs");
    expect(button.split(" ")).toContain("h-(--tmb-table-head-h)");
    expect(html).toContain("size-(--tmb-table-sort-icon)");
    const skin = readFileSync(SKIN, "utf8");
    expect(skin).toMatch(/--tmb-table-head-text:\s*0\.875rem;/);
    expect(skin).toMatch(/--tmb-table-head-h:\s*[\d.]+rem;/);
    expect(skin).toMatch(/--tmb-table-sort-icon:\s*[\d.]+em;/);
  });

  test("DataTable shows a column only once its card is as wide as its hideBelow names", async () => {
    const { DataTable } = await import(DATA_TABLE);
    for (const [width, hidden] of [["sm", "@max-[40rem]:hidden"], ["md", "@max-[48rem]:hidden"], ["lg", "@max-[70rem]:hidden"], ["xl", "@max-[80rem]:hidden"], ["laptop", "@max-[82rem]:hidden"], ["2xl", "@max-[96rem]:hidden"], ["monitor", "@max-[100rem]:hidden"], ["3xl", "@max-[120rem]:hidden"]] as const) {
      const html = renderToStaticMarkup(createElement(DataTable, { rows, columns: [columns[0], { ...columns[1], hideBelow: width }] }));
      expect(html.split(hidden).length - 1).toBe(1 + rows.length);
    }
  });

  test("a compact DataTable pads its header and cells less and keeps 32 characters of the main column", async () => {
    const { DataTable } = await import(DATA_TABLE);
    const withMain = [{ ...columns[0], main: true }, columns[1]];
    const draw = (compact: boolean) => renderToStaticMarkup(createElement(DataTable, { rows, columns: withMain, compact }));
    const cells = withMain.length * (1 + rows.length);
    expect(draw(false).match(/(?<=[ "])px-4(?=[ "])/g)).toHaveLength(cells);
    expect(draw(true).match(/(?<=[ "])px-2\.5(?=[ "])/g)).toHaveLength(cells);
    expect(draw(true)).not.toMatch(/[ "]px-4[ "]/);
    expect(draw(false)).toContain("min-w-[calc(40ch+2rem)]");
    expect(draw(true)).toContain("min-w-[calc(32ch+1.25rem)]");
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

describe("a DataTable whose own filter matches none of its rows", () => {
  type El = { textContent: string | null; value: string; querySelector(selector: string): El | null; querySelectorAll(selector: string): Iterable<El>; appendChild(child: El): void; dispatchEvent(event: Event): boolean; focus(): void; click(): void; remove(): void };
  const dom = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean; document: { body: El; activeElement: El | null; createElement(tag: string): El } };
  const FILTERED = "No Matching RowsFilter in force: “zeta”.Clear filter";

  let act: typeof import("react").act;
  let root: { render(node: unknown): void; unmount(): void };
  let box: El;
  let DataTable: never;

  beforeAll(async () => {
    openPageWindow({ url: "http://127.0.0.1/#/runs" });
    dom.IS_REACT_ACT_ENVIRONMENT = true;
    ({ act } = await import("react"));
    ({ DataTable } = (await import(DATA_TABLE)) as { DataTable: never });
    const { createRoot } = await import("react-dom/client");
    box = dom.document.createElement("div");
    dom.document.body.appendChild(box);
    root = createRoot(box as never);
  });
  afterAll(async () => {
    await act(async () => root.unmount());
    box.remove();
    await closePageWindow();
  });

  const draw = (data: object[]) => act(async () => root.render(createElement(DataTable, { rows: data, columns, empty: "nothing recorded" } as never)));
  const body = () => box.querySelector("tbody")!.textContent;
  const field = () => box.querySelector('input[aria-label="Filter rows"]');
  const clearButton = () => [...box.querySelectorAll("button")].find((button) => button.textContent === "Clear filter");
  async function filterBy(text: string): Promise<void> {
    if (field() === null) await act(async () => box.querySelector('[aria-label="Search: Filter rows"]')!.click());
    await act(async () => {
      // React tracks the value it last set, so the native setter makes the change visible to onChange.
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field()), "value")!.set!.call(field(), text);
      field()!.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  test("names the text typed, and its button clears it, shows every row and gives the focus to the filter field", async () => {
    await draw(rows);
    await filterBy("zeta");
    expect(body()).toBe(FILTERED);
    await act(async () => {
      clearButton()!.focus();
      clearButton()!.click();
    });
    expect(body()).toBe("beta2alpha10gamma1");
    expect(field()!.value).toBe("");
    expect(dom.document.activeElement === field()).toBe(true);
  });

  test("shows the page's own empty state only once it is given no rows", async () => {
    await draw(rows);
    await filterBy("zeta");
    expect(body()).toBe(FILTERED);
    await draw([]);
    expect(body()).toBe("nothing recorded");
    expect(clearButton()).toBeUndefined();
  });
});

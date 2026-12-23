// The DataTable's pinned rows: drawn above the list in the same table under a "Pinned" label, never
// repeated below, kept on top whatever the sort, and told apart from unpinned rows by the pin's
// shape and by words, not by colour alone.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PinRun } from "./data-table-pins-render.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const DATA_TABLE = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "DataTable.tsx");
const RENDER = path.join(import.meta.dir, "data-table-pins-render.ts");

type Row = Record<string, unknown>;
const columns = [
  { key: "name", header: "Name" },
  { key: "count", header: "Count" },
];
const rows: Row[] = [
  { name: "beta", count: 2 },
  { name: "alpha", count: 10 },
  { name: "gamma", count: 1 },
];

function pinsOf(pinned: Row[], error: string | null = null) {
  return { rows: pinned, keyOf: (r: Row) => String(r["name"]), nameOf: (r: Row) => String(r["name"]), toggle: () => {}, busy: false, error };
}

async function markup(pinned: Row[], error: string | null = null, shown: Row[] = rows): Promise<string> {
  const { DataTable } = await import(DATA_TABLE);
  return renderToStaticMarkup(createElement(DataTable, { rows: shown, columns, pins: pinsOf(pinned, error) }));
}

const pinnedSection = (html: string) => html.match(/<tbody data-pinned-rows[^>]*>.*?<\/tbody>/s)?.[0] ?? "";
const listSection = (html: string) => html.match(/<tbody>.*?<\/tbody>/s)?.[0] ?? "";

describe("DataTable's pinned rows", () => {
  test("a pinned row shows above the list under Pinned and is not repeated below", async () => {
    const html = await markup([rows[2]!]);
    const pinned = pinnedSection(html);
    const listed = listSection(html);
    expect(pinned).toContain(">Pinned<");
    expect(pinned).toContain("gamma");
    expect(listed).not.toContain("gamma");
    expect(listed).toContain("beta");
    expect(html.indexOf("data-pinned-rows")).toBeLessThan(html.indexOf("beta"));
  });

  test("a pinned row that the filters leave out still shows above the list", async () => {
    const html = await markup([{ name: "delta", count: 7 }], null, [rows[0]!]);
    expect(pinnedSection(html)).toContain("delta");
    expect(listSection(html)).toContain("beta");
  });

  test("each row's pin button is named Pin or Unpin and the row's name, and the two states differ by icon shape and words", async () => {
    const html = await markup([rows[2]!]);
    expect(html).toContain('aria-label="Unpin gamma"');
    expect(html).toContain('aria-label="Pin beta"');
    expect(html).toContain('aria-label="Pin alpha"');
    expect(html.match(/data-pin="pinned"[^>]*aria-pressed="true"/g)?.length).toBe(1);
    expect(html.match(/data-pin="unpinned"[^>]*aria-pressed="false"/g)?.length).toBe(2);
    const pinnedRow = pinnedSection(html).match(/<tr [^>]*data-pinned-row="".*?<\/tr>/s)?.[0] ?? "";
    expect(pinnedRow).toContain('<span class="sr-only">Pinned</span>');
    expect(pinnedRow).toContain("octicon-pin-fill");
    expect(listSection(html)).toContain("octicon-pin");
    expect(listSection(html)).not.toContain("octicon-pin-fill");
  });

  test("a row that cannot be pinned has no pin button, and the others keep theirs", async () => {
    const { DataTable } = await import(DATA_TABLE);
    const html = renderToStaticMarkup(createElement(DataTable, { rows, columns, pins: { ...pinsOf([]), canPin: (r: Row) => r["name"] !== "beta" } }));
    expect(listSection(html)).toContain("beta");
    expect(html).not.toContain('aria-label="Pin beta"');
    expect(html).toContain('aria-label="Pin alpha"');
  });

  test("no pins draws no Pinned section, and a refused pin shows its message in words", async () => {
    const none = await markup([]);
    expect(none).not.toContain(">Pinned<");
    const refused = await markup([], "issues keeps at most 3 pinned rows per repo; unpin one before pinning another");
    expect(refused).toContain("issues keeps at most 3 pinned rows per repo");
  });

  test("pinned rows stay on top whatever the sort, and the pin button asks to toggle its row", async () => {
    const proc = Bun.spawn(["bun", RENDER, JSON.stringify(rows), JSON.stringify(["gamma"]), "alpha"], { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) throw new Error(`data-table-pins-render.ts exited ${code}: ${err}`);
    const run = JSON.parse(out) as PinRun;
    expect(run.steps.map((s) => s.pinned)).toEqual([["gamma"], ["gamma"], ["gamma"]]);
    expect(run.steps.map((s) => s.listed)).toEqual([
      ["beta", "alpha"],
      ["alpha", "beta"],
      ["beta", "alpha"],
    ]);
    expect(run.toggled).toEqual([{ name: "alpha", pinned: false }]);
  });
});

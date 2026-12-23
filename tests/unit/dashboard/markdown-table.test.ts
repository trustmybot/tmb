// A table written in Markdown is drawn as the dashboard's list tables are: DataTable's glass panel,
// row lines, header and row padding, with the alignment its author wrote and its own sideways scroll.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const SOURCE = ["Intro", "", "| Name | Middle | Count | Plain |", "| :--- | :---: | ---: | --- |", "| `alpha` | [docs](https://example.com) | 1 | x |", "| beta | b | 2 | y |"].join("\n");

const classesOf = (html: string, tag: string) => (new RegExp(`<${tag}\\b[^>]*?class="([^"]*)"`).exec(html)?.[1] ?? "").split(" ");
const having = (classes: string[], pattern: RegExp) => classes.filter((c) => pattern.test(c)).sort();
const SPACING = /^(?:max-sm:)?p[xy]?-/;
const LINE = /border/;

describe("a table written in Markdown", () => {
  let markdown: string;
  let list: string;

  beforeAll(async () => {
    const { Markdown } = await import(path.join(WEB, "ui", "Markdown.tsx"));
    const { DataTable } = await import(path.join(WEB, "shared", "DataTable.tsx"));
    markdown = renderToStaticMarkup(createElement(Markdown, null, SOURCE));
    list = renderToStaticMarkup(createElement(DataTable, { rows: [{ name: "alpha" }, { name: "beta" }], columns: [{ key: "name", header: "Name" }], filter: false }));
  });

  test("sits in the list tables' glass panel, with the same table layout", () => {
    expect(markdown).toMatch(/<div[^>]*class="tmb-card [^"]*"[^>]*><table/);
    expect(classesOf(markdown, "table").sort()).toEqual(classesOf(list, "table").sort());
  });

  test("shows only the outer card's glass when it sits in a card, so the glass is not laid twice", () => {
    expect(markdown).toMatch(/class="tmb-card tmb-markdown-table /);
    const nested = /\.tmb-card \.tmb-markdown-table \{([^}]*)\}/.exec(readFileSync(path.join(WEB, "theme", "skin.css"), "utf8"))?.[1] ?? "";
    expect(nested).toMatch(/\bbackground: none;/);
    expect(nested).toMatch(/\s-webkit-backdrop-filter: none;/);
    expect(nested).toMatch(/\sbackdrop-filter: none;/);
  });

  test("draws the list tables' row lines and padding, and no cell grid", () => {
    const cell = classesOf(markdown, "td");
    const listCell = classesOf(list, "td");
    expect(having(cell, LINE)).toEqual(having(listCell, LINE));
    expect(having(cell, SPACING)).toEqual(having(listCell, SPACING));
    expect(cell).toContain("align-top");
    expect(cell).not.toContain("border");
    expect(markdown.match(/<tr class="group\/row"/g)).toHaveLength(3);
  });

  test("draws the list tables' header: its text, height, line and padding", () => {
    const head = classesOf(markdown, "th");
    const listHead = classesOf(list, "th");
    const listButton = classesOf(list, "button");
    expect(head).toEqual(expect.arrayContaining(listHead.filter((c) => c !== "p-0")));
    expect(head).toContain("h-(--tmb-table-head-h)");
    expect(listButton).toContain("h-(--tmb-table-head-h)");
    expect(having(head, LINE)).toEqual(having(listButton, LINE));
    expect(having(head, /^(?:max-sm:)?px-/)).toEqual(having(listButton, /^(?:max-sm:)?px-/));
  });

  test("keeps each column's written alignment, in the header and the rows", () => {
    const aligns = (tag: string) => [...markdown.matchAll(new RegExp(`<${tag}\\b[^>]*>`, "g"))].slice(0, 4).map((m) => /text-align:(\w+)/.exec(m[0])?.[1] ?? null);
    expect(aligns("th")).toEqual(["left", "center", "right", null]);
    expect(aligns("td")).toEqual(["left", "center", "right", null]);
  });

  test("scrolls sideways inside its panel, which the keyboard reaches and a screen reader names", () => {
    const panel = /<div[^>]*tmb-card[^>]*>/.exec(markdown)?.[0] ?? "";
    expect(panel).toContain("overflow-x-auto");
    expect(panel).toContain('tabindex="0"');
    expect(panel).toContain('role="group"');
    expect(panel).toContain('aria-label="Table"');
    expect(panel).toContain("focus-visible:outline-2");
  });

  test("has no sorting and no hover highlight, and keeps the code and link styles in its cells", () => {
    expect(markdown).not.toContain("<button");
    expect(markdown).not.toContain("aria-sort");
    expect(markdown).not.toContain("data-hover-highlight");
    expect(markdown).toMatch(/<td[^>]*><code class="rounded-chip/);
    expect(markdown).toMatch(/<td[^>]*><a class="tmb-link"/);
  });
});

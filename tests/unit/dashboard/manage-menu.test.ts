// The Issues page's Manage button: a gear alone, named Manage by its label and tooltip, and a menu that links
// Milestones, Labels and Types, each a word beside an icon.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const COMPONENT = path.join(WEB, "views", "issues", "ManageMenu.tsx");
const { ManageMenu, MANAGE_LABEL, MANAGED_PAGES } = await import(COMPONENT);
const { PAGE_NAME } = await import(path.join(WEB, "shared", "index.ts"));

const globals = globalThis as { window?: unknown };
afterEach(() => {
  delete globals.window;
});
const markup = () => {
  globals.window = { location: { hash: "" } };
  return renderToStaticMarkup(createElement(ManageMenu));
};
const words = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]*>/g, "");
const icons = (html: string) => [...html.matchAll(/<svg\b[^>]*>/g)].map(([tag]) => /aria-hidden="true"/.test(tag));

describe("the Manage button", () => {
  test("is named by one constant, the word Manage", () => {
    expect(MANAGE_LABEL).toBe("Manage");
    expect(readFileSync(COMPONENT, "utf8").match(/'Manage'/g)).toHaveLength(1);
  });

  test("shows a gear alone, with no word and no chevron, is named Manage by its label and tooltip, and opens a menu", () => {
    const [, attrs, inner] = /<button\b([^>]*)>([\s\S]*?)<\/button>/.exec(markup())!;
    expect(words(inner!)).toBe("");
    expect(icons(inner!)).toEqual([true]);
    expect(inner).toContain("octicon-gear");
    expect(inner).not.toContain("octicon-chevron-down");
    expect(attrs).toContain(`aria-label="${MANAGE_LABEL}"`);
    expect(attrs).toContain(`title="${MANAGE_LABEL}"`);
    expect(attrs).toContain('aria-haspopup="menu"');
    expect(attrs).toContain('aria-expanded="false"');
    expect(attrs).toContain('data-tour="manage-issues"');
  });

  test("is as wide as it is tall, like the header's icon-only buttons", () => {
    const classes = /<button\b[^>]*\bclass="([^"]*)"/.exec(markup())![1]!.split(/\s+/);
    expect(classes).toContain("size-(--tmb-ctl-h)");
  });

  test("comes after the New issue button in the Issues page's actions", () => {
    const view = readFileSync(path.join(WEB, "views", "issues", "IssuesView.tsx"), "utf8");
    expect(view).toMatch(/New issue\s*<\/Button>\s*<ManageMenu \/>/);
    expect(view.match(/<ManageMenu \/>/g)).toHaveLength(1);
  });

  test("is a control without the glass fill", () => {
    const classes = /<button\b[^>]*\bclass="([^"]*)"/.exec(markup())![1]!.split(/\s+/);
    expect(classes).toContain("tmb-control");
    expect(classes).not.toContain("tmb-glass");
  });
});

describe("the Manage menu", () => {
  const items = () => [...markup().matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map(([, attrs, inner]) => ({ attrs: attrs!, inner: inner! }));

  test("is a named menu the button controls, closed until the button is pressed", () => {
    const html = markup();
    const menu = /<div\b[^>]*role="menu"[^>]*>/.exec(html)![0];
    expect(menu).toContain(`aria-label="${MANAGE_LABEL}"`);
    expect(menu).toContain("hidden");
    expect(/aria-controls="([^"]*)"/.exec(html)![1]).toBe(/\bid="([^"]*)"/.exec(menu)![1]!);
  });

  test("links Milestones, Labels and Types at their addresses, in that order", () => {
    expect(MANAGED_PAGES.map(({ page }: { page: string }) => page)).toEqual(["milestones", "labels", "types"]);
    expect(items().map(({ attrs }) => /href="([^"]*)"/.exec(attrs)![1])).toEqual(["#/milestones", "#/labels", "#/types"]);
    expect(items().every(({ attrs }) => attrs.includes('role="menuitem"'))).toBe(true);
  });

  test("shows each page's name from PAGE_NAME beside one icon, never an icon alone", () => {
    expect(items().map(({ inner }) => words(inner))).toEqual(MANAGED_PAGES.map(({ page }: { page: string }) => PAGE_NAME[page]));
    expect(items().map(({ inner }) => words(inner))).toEqual(["Milestones", "Labels", "Types"]);
    expect(items().map(({ inner }) => icons(inner))).toEqual([[true], [true], [true]]);
  });
});

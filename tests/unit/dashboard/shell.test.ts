// The dashboard's shell: the floating dock and the compact tab bar that replaced the underline tabs,
// the page named Code Graph on its unchanged `code` route, and the glass header.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

// Loaded by a non-literal path, as render-page.ts loads the page, which keeps the pages, checked by
// the dashboard's own tsconfig, out of the root typecheck.
const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const { TABS } = await import(path.join(WEB, "App.tsx"));
const { PageDock, PageTabBar, AppHeader, clockText } = await import(path.join(WEB, "ui", "index.ts"));
const { HELP, PAGE_NAME } = await import(path.join(WEB, "shared", "index.ts"));

const ROUTES = ["overview", "insights", "issues", "tasks", "runs", "audit", "code"];
const LABELS = ["Overview", "Insights", "Issues", "Tasks", "Runs &amp; Gates", "Audit", "Code Graph"];

type Link = { href: string; current: boolean; html: string };

function links(html: string): Link[] {
  return [...html.matchAll(/<a\b([^>]*)>(.*?)<\/a>/g)].map(([, attrs, inner]) => ({
    href: /href="([^"]*)"/.exec(attrs!)![1]!,
    current: /aria-current="page"/.test(attrs!),
    html: inner!,
  }));
}

const navs = {
  dock: (active: string) => renderToStaticMarkup(createElement(PageDock, { tabs: TABS, active, magnify: false })),
  "tab bar": (active: string) => renderToStaticMarkup(createElement(PageTabBar, { tabs: TABS, active, animate: false })),
};

describe.each(Object.entries(navs))("the %s", (_name, render) => {
  test("has one link per page, in order, each to its hash route with its label", () => {
    const found = links(render("overview"));
    expect(found.map((l) => l.href)).toEqual(ROUTES.map((r) => `#/${r}`));
    found.forEach((l, i) => expect(l.html).toContain(LABELS[i]!));
  });

  test.each(ROUTES)("marks only the current page %s with aria-current", (active) => {
    const found = links(render(active));
    expect(found.filter((l) => l.current).map((l) => l.href)).toEqual([`#/${active}`]);
  });

  test("names the code page Code Graph on the code route", () => {
    const code = links(render("code")).find((l) => l.href === "#/code")!;
    expect(code.html).toContain("Code Graph");
    expect(code.current).toBe(true);
  });

  test("is a labelled navigation landmark", () => {
    expect(render("overview")).toMatch(/<nav[^>]*aria-label="[^"]+"/);
  });
});

describe("the dock's current tile", () => {
  const skin = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
  const rule = (selector: string) => {
    const at = skin.search(new RegExp(`(^|[\\s,}])${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{`, "m"));
    return at === -1 ? "" : skin.slice(skin.indexOf("{", at) + 1, skin.indexOf("}", at));
  };

  test("a tile at rest changes its look at once, so the page left behind is never still marked when frames stall", () => {
    expect(rule(".tmb-dock-item")).toContain("aspect-ratio");
    expect(rule(".tmb-dock-item")).not.toMatch(/transition/);
  });

  test("hover and keyboard focus still ease in their own looks", () => {
    expect(skin).toMatch(/\.tmb-dock-item:hover,\s*\.tmb-dock-item:focus-visible\s*\{\s*transition:[^}]*border-color/);
  });
});

describe("the Code Graph name", () => {
  test("the tabs name the code route Code Graph", () => {
    expect(TABS.map(([key]: readonly [string]) => key)).toEqual(ROUTES);
    expect(TABS.find(([key]: readonly [string]) => key === "code")[1]).toBe("Code Graph");
    expect(PAGE_NAME.code).toBe("Code Graph");
  });

  test("the help copy for the code page names the Code Graph", () => {
    expect(HELP.code.intro).toContain("Code Graph");
  });
});

describe("the header", () => {
  const html = renderToStaticMarkup(createElement(AppHeader));

  test("shows both tmb-brand marks, one per colour mode, and the dashboard's name", () => {
    expect(html).toContain("trustmybot-mark-dark");
    expect(html).toContain("trustmybot-mark-light");
    expect(html).toContain("TMB Dashboard");
  });

  test("is a card-radius glass bar", () => {
    expect(html).toMatch(/<header[^>]*class="[^"]*tmb-glass-bar[^"]*rounded-card/);
  });

  test("the live clock reads HH:MM:SS", () => {
    expect(clockText(new Date(2026, 0, 2, 3, 4, 5))).toBe("03:04:05");
    expect(clockText(new Date(2026, 0, 2, 23, 59, 9))).toBe("23:59:09");
  });
});

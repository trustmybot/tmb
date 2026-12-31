// The dashboard's shell: the floating dock and the compact tab bar,
// the page named Code Graph on its unchanged `code` route, and the glass header.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { textOf } from "./html-text.ts";

setDefaultTimeout(30_000);

// Loaded by a non-literal path, as render-page.ts loads the page, which keeps the pages, checked by
// the dashboard's own tsconfig, out of the root typecheck.
const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const { TABS } = await import(path.join(WEB, "App.tsx"));
const { PageDock, PageTabBar, SideDock, SideTabRow, AppHeader, clockText } = await import(path.join(WEB, "ui", "index.ts"));
const { SLOGAN } = await import(path.join(WEB, "ui", "AppHeader.tsx"));
const { HELP, PAGE_NAME } = await import(path.join(WEB, "shared", "index.ts"));

const ROUTES = ["overview", "live", "messages", "insights", "trajectory", "code"];
const LABELS = ["Overview", "Live", "Messages", "Insights", "Trajectory", "Code Graph"];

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

describe("the side dock", () => {
  const skin = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
  const rule = (selector: string) => skin.slice(skin.indexOf(`  ${selector} {`)).split("}")[0]!;
  const props = { label: "Parts", tabs: TABS, active: "trajectory", hrefOf: (key: string) => `#/${key}` };
  const side = renderToStaticMarkup(createElement(SideDock, props));

  test("draws the page dock's own tiles on the same glass bar", () => {
    const page = navs.dock("trajectory");
    const named = (html: string) => links(html).map(({ href, current, html: tile }) => ({ href, current, name: textOf(tile), icon: /<path[^>]*\bd="([^"]*)"/.exec(tile)?.[1] }));
    expect(named(side)).toEqual(named(page));
    const classes = (html: string) => /<nav[^>]*class="([^"]*)"/.exec(html)![1]!.split(" ");
    expect(classes(side)).toEqual([...classes(page), "tmb-side-dock"]);
  });

  test("takes its width from one skin token, 88 px at the default text size, which its tiles fill and the page's left margin follows", () => {
    expect(Number(/--tmb-side-dock-width:\s*([\d.]+)rem;/.exec(skin)?.[1]) * 16).toBe(88);
    expect(rule(".tmb-side-dock")).toContain("width: var(--tmb-side-dock-width);");
    expect(skin).toMatch(/--tmb-side-dock-room:\s*calc\([^;]*var\(--tmb-side-dock-width\)/);
    expect(rule(".tmb-beside-side-dock:has(.tmb-side-dock)")).toContain("var(--tmb-side-dock-room)");
    expect(side).not.toMatch(/<(?:a|nav)[^>]*style=/);
    expect(rule(".tmb-dock-name")).toContain("white-space: nowrap;");
  });

  test("has tiles taller than the page dock's shape would make them, their height, icon and label scaling with the text", () => {
    const rem = (token: string) => Number(new RegExp(`${token}:\\s*([\\d.]+)rem;`).exec(skin)?.[1]);
    expect(rem("--tmb-side-dock-tile-h")).toBeGreaterThan(rem("--tmb-side-dock-width") / 1.6);
    expect(rule(".tmb-side-dock .tmb-dock-item")).toMatch(/height:\s*var\(--tmb-side-dock-tile-h\);\s*aspect-ratio:\s*auto;/);
    expect(rem("--tmb-side-dock-icon")).toBeGreaterThan(0);
    expect(rule(".tmb-side-dock .tmb-dock-item > svg")).toContain("width: var(--tmb-side-dock-icon);");
    expect(rem("--tmb-side-dock-label")).toBeGreaterThan(0);
    expect(rule(".tmb-side-dock")).toContain("font-size: var(--tmb-side-dock-label);");
  });

  test("marks the current tile by a fill, a border and a heavier name, not by colour alone", () => {
    const current = /\.tmb-dock-item\[aria-current="page"\] \{([^}]*)\}/.exec(skin)![1]!;
    expect(Number(/font-weight:\s*(\d+)/.exec(current)![1])).toBeGreaterThan(Number(/font-weight:\s*(\d+)/.exec(rule(".tmb-dock-item"))![1]));
    expect(skin).toMatch(/\.tmb-selected,\s*\.tmb-dock-item\[aria-current="page"\] \{[^}]*border-color:[^}]*background:/);
  });

  test("keeps clear of the header and the page dock, scrolls inside itself, and shows a focus ring", () => {
    expect(rule(".tmb-side-nav")).toMatch(/minmax\(var\(--tmb-side-dock-top\), 1fr\) minmax\(0, auto\) minmax\(var\(--tmb-dock-clearance\), 1fr\)/);
    expect(rule(".tmb-side-dock")).toMatch(/max-height:\s*100%;\s*overflow-y:\s*auto/);
    expect(rule(".tmb-side-dock .tmb-dock-item:focus-visible")).toMatch(/outline:\s*2px solid var\(--tmb-teal\)/);
  });

  test("becomes, on a narrow screen, a row that scrolls inside itself with the current one filled, bordered and heavier", () => {
    const row = renderToStaticMarkup(createElement(SideTabRow, props));
    expect(row).toMatch(/<nav[^>]*class="tmb-segments [^"]*max-w-full/);
    expect(row).toMatch(/href="#\/trajectory" aria-current="page" class="[^"]*border [^"]*tmb-selected font-semibold/);
    expect(row.match(/tmb-selected/g)).toHaveLength(1);
  });
});

describe("the Code Graph name", () => {
  test("the tabs name the code route Code Graph", () => {
    expect(TABS.map(([key]: readonly [string]) => key)).toEqual(ROUTES);
    expect(TABS.find(([key]: readonly [string]) => key === "code")[1]).toBe("Code Graph");
    expect(PAGE_NAME.code).toBe("Code Graph");
  });

  test("the tour of the code page names the Code Graph", () => {
    expect(HELP.code.map(({ title }: { title: string }) => title)).toContain("Make the Code Graph");
  });
});

describe("the header", () => {
  const html = renderToStaticMarkup(createElement(AppHeader));

  test("shows both tmb-brand marks, one per colour mode, and the dashboard's name", () => {
    expect(html).toContain("trustmybot-mark-dark");
    expect(html).toContain("trustmybot-mark-light");
    expect(html).toContain("Trust My Bot");
  });

  const slogan = /<p\b[^>]*data-slogan[^>]*>.*?<\/p>/.exec(html)?.[0] ?? "";
  const sloganClasses = (/class="([^"]*)"/.exec(slogan)?.[1] ?? "").split(" ");

  test("shows the slogan once, between the title and the controls, as plain text that is no heading and no link", () => {
    expect(textOf(slogan)).toBe("Designed for Agents, Trusted by Humans");
    expect(textOf(slogan)).toBe(SLOGAN);
    expect(html.split(SLOGAN)).toHaveLength(2);
    expect(html.indexOf("</a>")).toBeLessThan(html.indexOf(slogan));
    expect(html.indexOf(slogan)).toBeLessThan(html.indexOf("ml-auto"));
    expect(slogan).not.toMatch(/<(a|h[1-6])\b/);
  });

  test("draws the slogan centred on one line in the muted text token, with no colour, gradient or animation of its own", () => {
    expect(sloganClasses).toEqual(expect.arrayContaining(["flex-1", "text-center", "whitespace-nowrap", "text-fg-muted"]));
    expect(sloganClasses.filter((c) => /gradient|animate|transition|bg-|tmb-tone|truncate/.test(c))).toEqual([]);
    expect(slogan).not.toContain("style=");
  });

  test("hides the slogan below the xl breakpoint, where the title and controls keep their layout, the controls on one line at phone width", () => {
    expect(sloganClasses).toEqual(expect.arrayContaining(["hidden", "xl:block"]));
    expect(html).toMatch(/<header[^>]*class="tmb-glass-bar relative z-\[5\] flex flex-wrap items-center gap-x-4 gap-y-2 rounded-card px-3\.5 py-2"/);
    expect(html).toMatch(/<div class="ml-auto flex min-w-0 items-center gap-x-2 sm:flex-wrap sm:gap-x-3\.5 sm:gap-y-2">/);
  });

  test("is a card-radius glass bar", () => {
    expect(html).toMatch(/<header[^>]*class="[^"]*tmb-glass-bar[^"]*rounded-card/);
  });

  test("the live clock reads HH:MM:SS", () => {
    expect(clockText(new Date(2026, 0, 2, 3, 4, 5))).toBe("03:04:05");
    expect(clockText(new Date(2026, 0, 2, 23, 59, 9))).toBe("23:59:09");
  });
});

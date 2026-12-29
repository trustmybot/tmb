// The Back button: every link back to a parent page is the one control, an anchor holding a
// chevron and the parent page's name, and no page writes a back link of its own.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { textOf } from "./html-text.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const COMPONENT = path.join(WEB, "shared", "BackButton.tsx");
const { BackButton } = await import(COMPONENT);

const markup = (props: { page: string; params?: Record<string, string> }) => renderToStaticMarkup(createElement(BackButton, props));
const classesOf = (html: string, tag: string) => new RegExp(`<${tag}\\b[^>]*\\bclass="([^"]*)"`).exec(html)![1]!.split(/\s+/);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sources(full);
    return /\.(tsx?|css|html)$/.test(name) ? [full] : [];
  });
}

/** What a hand-written back link looks like: a left arrow character, an anchor opening with a left arrow or chevron icon, or a name that starts "Back to". */
const HAND_WRITTEN: Record<string, RegExp> = {
  "a left arrow character": /←|&larr;|&#8592;|&#x2190;|\\u2190/i,
  "an anchor that opens with a left arrow or chevron icon": /<a\b[^>]*>\s*<(?:ArrowLeftIcon|ChevronLeftIcon)\b/,
  'an accessible name that starts "Back to"': /aria-label=(?:"|\{[`'"])Back to\b/,
};
const handWritten = (text: string) => Object.keys(HAND_WRITTEN).filter((what) => HAND_WRITTEN[what]!.test(text));

describe("the Back button", () => {
  test("is an anchor to the parent page, named \"Back to <page>\", showing a chevron and the page's name", () => {
    const html = markup({ page: "issues" });
    expect(html).toMatch(/^<a [^>]*>.*<\/a>$/s);
    expect(html).toContain('href="#/issues"');
    expect(html).toContain('aria-label="Back to Issues"');
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"[^>]*octicon-chevron-left|octicon-chevron-left[^>]*aria-hidden="true"/);
    expect(textOf(html)).toBe("Issues");
  });

  test("carries what the parent's address keeps, and none when there is nothing to keep", () => {
    expect(markup({ page: "milestones", params: { state: "closed" } })).toContain('href="#/milestones?state=closed"');
    expect(markup({ page: "milestones" })).toContain('href="#/milestones"');
  });

  test("is a control of the header buttons' fill, height and radius, in the default text colour with no underline", async () => {
    const classes = classesOf(markup({ page: "issues" }), "a");
    expect(classes).toEqual(expect.arrayContaining(["tmb-control", "h-(--tmb-ctl-h)", "text-fg", "no-underline"]));
    expect(markup({ page: "issues" })).toContain('data-hover-highlight-host=""');
    expect(classes).not.toContain("tmb-glass");
    expect(classes).not.toContain("tmb-link");
    expect(classes.filter((name) => /^rounded/.test(name))).toEqual([]);
    expect(classes).toEqual(expect.arrayContaining(["hover:border-(--tmb-line-strong)", "active:translate-y-px", "focus-visible:outline-2", "focus-visible:outline-(--tmb-teal)"]));
    // The header's Theme button is the same control class, at the same height.
    const menu = readFileSync(path.join(WEB, "ui", "SettingsMenu.tsx"), "utf8");
    expect(menu).toMatch(/className="tmb-settings-menu-trigger tmb-control\b/);
    expect(menu).not.toMatch(/tmb-settings-menu-trigger[^"]*\btmb-glass\b/);
    const skin = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
    expect(skin).toMatch(/\.tmb-settings-menu-trigger,[^{]*\{[^}]*height: var\(--tmb-ctl-h\)/);
  });
});

describe("the Insights work mix card's Back control", () => {
  test("is a button showing the Back button's chevron", () => {
    const card = readFileSync(path.join(WEB, "views", "insights", "WorkMixCards.tsx"), "utf8");
    expect(card).toMatch(/<Button\b[^<]*\bleadingVisual=\{ChevronLeftIcon\}/);
    expect(card).not.toContain("ArrowLeftIcon");
  });
});

describe("no page writes a back link of its own", () => {
  test("the check reads a hand-written back link in each of its forms", () => {
    expect(handWritten('<a href="#/issues">← Issues</a>')).toEqual(["a left arrow character"]);
    expect(handWritten('<a href="#/issues">&larr; Issues</a>')).toEqual(["a left arrow character"]);
    expect(handWritten("<a href={pageHref('issues')} className=\"tmb-link\">\n  <ArrowLeftIcon size={16} />\n  Issues\n</a>")).toEqual(["an anchor that opens with a left arrow or chevron icon"]);
    expect(handWritten('<a href="#/issues" aria-label="Back to Issues">Issues</a>')).toEqual(['an accessible name that starts "Back to"']);
    expect(handWritten("<a href={href} aria-label={`Back to ${name}`}>")).toEqual(['an accessible name that starts "Back to"']);
    expect(handWritten('<Button leadingVisual={ArrowLeftIcon} onClick={close}>Back</Button>')).toEqual([]);
    expect(handWritten("<button>Back to tmb's defaults</button>")).toEqual([]);
  });

  test("only the component holds one", () => {
    const found = sources(WEB)
      .filter((file) => file !== COMPONENT)
      .flatMap((file) => handWritten(readFileSync(file, "utf8")).map((what) => `${path.relative(WEB, file)}: ${what}. Use BackButton from shared.`));
    expect(found).toEqual([]);
    expect(handWritten(readFileSync(COMPONENT, "utf8"))).not.toEqual([]);
  });
});

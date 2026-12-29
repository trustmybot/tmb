// The Issues page's Manage button: a gear alone, named Manage by its label and tooltip, that opens the Manage
// drawer at the address of its first card; and the cards of that drawer, Milestones, Labels, Types and Sync.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { textOf } from "./html-text.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const COMPONENT = path.join(WEB, "views", "issues", "ManageMenu.tsx");
const { ManageButton, MANAGE_LABEL, MANAGE_BUTTON_ID, MANAGED_PAGES, managedPageOf, manageHref, manageCloseHref, MILESTONE_STATE_PARAM, milestoneTabParams, movedMilestonesHref } = await import(COMPONENT);
const { ISSUE_TABS } = await import(path.join(WEB, "views", "issues", "IssueList.tsx"));
const read = (...file: string[]) => readFileSync(path.join(WEB, ...file), "utf8");

const globals = globalThis as { window?: unknown };
afterEach(() => {
  delete globals.window;
});
const at = (hash: string) => {
  globals.window = { location: { hash } };
};
const markup = (open = false) => {
  at("");
  return renderToStaticMarkup(createElement(ManageButton, { open }));
};
const icons = (html: string) => [...html.matchAll(/<svg\b[^>]*>/g)].map(([tag]) => /aria-hidden="true"/.test(tag));

describe("the Manage button", () => {
  test("is named by one constant, the word Manage", () => {
    expect(MANAGE_LABEL).toBe("Manage");
    expect(readFileSync(COMPONENT, "utf8").match(/'Manage'/g)).toHaveLength(1);
  });

  test("shows a gear alone, with no word and no chevron, is named Manage by its label and tooltip, and opens a dialog", () => {
    const [, attrs, inner] = /<button\b([^>]*)>([\s\S]*?)<\/button>/.exec(markup())!;
    expect(textOf(inner!)).toBe("");
    expect(icons(inner!)).toEqual([true]);
    expect(inner).toContain("octicon-gear");
    expect(inner).not.toContain("octicon-chevron-down");
    expect(attrs).toContain(`aria-label="${MANAGE_LABEL}"`);
    expect(attrs).toContain(`title="${MANAGE_LABEL}"`);
    expect(attrs).toContain('aria-haspopup="dialog"');
    expect(attrs).toContain('aria-expanded="false"');
    expect(attrs).toContain('data-tour="manage-issues"');
    expect(attrs).toContain(`id="${MANAGE_BUTTON_ID}"`);
  });

  test("says the drawer is open while it is", () => {
    expect(markup(true)).toContain('aria-expanded="true"');
  });

  test("has no menu: it is the one element drawn, with no link and no menu role", () => {
    const html = markup(true);
    expect(html).toMatch(/^<button\b[^>]*>[\s\S]*<\/button>$/);
    expect(html).not.toMatch(/role="menu(?:item)?"|<a\b/);
    expect(readFileSync(COMPONENT, "utf8")).not.toMatch(/role="menu|MENU_ITEM/);
  });

  test("is as wide as it is tall, like the other icon-only buttons on the list's bar", () => {
    const classes = /<button\b[^>]*\bclass="([^"]*)"/.exec(markup())![1]!.split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(["h-(--tmb-bar-control)", "min-w-(--tmb-bar-control)"]));
  });

  test("comes after the New issue button in the Issues page's actions", () => {
    const view = read("views", "issues", "IssuesView.tsx");
    expect(view).toMatch(/aria-label=\{NEW_ISSUE\}[^]*?<\/button>\s*<ManageButton open=\{managing\} \/>/);
    expect(view.match(/<ManageButton\b/g)).toHaveLength(1);
  });

  test("is plain on the bar, with no box and no glass fill", () => {
    const classes = /<button\b[^>]*\bclass="([^"]*)"/.exec(markup())![1]!.split(/\s+/);
    expect(classes).not.toContain("tmb-control");
    expect(classes).not.toContain("tmb-glass");
  });

  test("opens the drawer at the Milestones address, keeping the list's tab, search and filters and the header's choices", () => {
    at("#/issues?q=crash&label=bug&state=closed&repo=api");
    expect(manageHref()).toBe("#/milestones?q=crash&label=bug&state=closed&repo=api&milestone_state=open");
    at("#/issues?q=crash&state=active");
    expect(manageHref()).toBe("#/milestones?q=crash&state=active&milestone_state=open");
    at("#/issues");
    expect(manageHref()).toBe("#/milestones");
  });
});

describe("the Issues list behind the Manage drawer", () => {
  test("the Milestones card's tab has a parameter of its own, one named constant apart from the Issues list's", () => {
    expect(MILESTONE_STATE_PARAM).toBe("milestone_state");
    expect(MILESTONE_STATE_PARAM).not.toBe(ISSUE_TABS.key);
    expect(readFileSync(COMPONENT, "utf8").match(/'milestone_state'/g)).toHaveLength(1);
    for (const file of [["views", "milestones", "MilestonesView.tsx"], ["views", "milestones", "MilestoneView.tsx"], ["views", "manage", "ManageDrawer.tsx"]]) {
      expect({ file, named: /'state'|\{ state:/.test(read(...file)) }).toEqual({ file, named: false });
    }
  });

  test.each(["#/issues", "#/issues?state=closed", "#/issues?q=crash&label=bug&state=active&sort=title&repo=api"])("is at the same address after the drawer opens and closes: %s", (issues) => {
    at(issues);
    at(manageHref());
    expect(manageCloseHref()).toBe(issues);
  });

  test("keeps its tab while the Milestones card changes its own, in each card's address", () => {
    for (const card of ["milestones", "labels", "types", "sync"]) {
      at(`#/${card}?q=crash&state=active`);
      expect(milestoneTabParams("closed")).toEqual({ milestone_state: "closed" });
      at(`#/${card}?q=crash&state=active&milestone_state=closed`);
      expect(milestoneTabParams("open")).toEqual({ milestone_state: "open" });
      expect(manageCloseHref()).toBe("#/issues?q=crash&state=active");
    }
  });

  test("the card's Open tab is left out of an address with no tab of the Issues list", () => {
    at("#/milestones?q=crash&milestone_state=closed");
    expect(milestoneTabParams("open")).toEqual({ milestone_state: null });
    expect(milestoneTabParams("closed")).toEqual({ milestone_state: "closed" });
    expect(manageCloseHref()).toBe("#/issues?q=crash");
  });

  test("an address from before the card had its own parameter moves to the card's, and no other address moves", () => {
    at("#/milestones?state=closed&q=beta&repo=api");
    expect(movedMilestonesHref()).toBe("#/milestones?q=beta&repo=api&milestone_state=closed");
    for (const hash of ["#/milestones", "#/milestones?state=active", "#/milestones?state=closed&milestone_state=open", "#/milestones?state=closed&milestone_state=closed", "#/labels?milestone_state=closed"]) {
      at(hash);
      expect({ hash, moved: movedMilestonesHref() }).toEqual({ hash, moved: null });
    }
  });

  test("the drawer moves such an address when it opens, and one milestone's page goes back to the card's own parameter", () => {
    const drawer = read("views", "manage", "ManageDrawer.tsx");
    expect(drawer).toContain("page === 'milestones' ? movedMilestonesHref() : null");
    expect(drawer).toContain("if (moved !== null) replaceHash(moved);");
    expect(read("views", "milestones", "MilestoneView.tsx")).toContain("params={closed ? { [MILESTONE_STATE_PARAM]: 'closed' } : undefined}");
  });
});

describe("the Manage drawer's cards", () => {
  test("are Milestones, Labels, Types and Sync, in that order", () => {
    expect(MANAGED_PAGES.map(({ page }: { page: string }) => page)).toEqual(["milestones", "labels", "types", "sync"]);
  });

  test("each address of an old page opens its card, and one milestone's own address stays a page", () => {
    expect(["milestones", "labels", "types", "sync"].map((tab) => managedPageOf(tab))).toEqual(["milestones", "labels", "types", "sync"]);
    expect(managedPageOf("milestones", "01ABC")).toBeNull();
    expect(["issues", "pulls", "overview", ""].map((tab) => managedPageOf(tab))).toEqual([null, null, null, null]);
  });

  test("the app draws the Issues page with the drawer over it at those addresses, and no page of their own", () => {
    const app = read("App.tsx");
    expect(app).toMatch(/managed !== null \|\| tab === 'issues'\) return <TrajectoryArea page="issues"><IssuesView managing=\{managed !== null\} \/><ManageDrawer page=\{managed\} \/><\/TrajectoryArea>/);
    expect(app).not.toMatch(/<(?:MilestonesView|LabelsView|TypesView|SyncView)\b/);
    expect(app).toMatch(/case 'milestones': return <TrajectoryArea page="issues"><MilestoneView id=\{id!\} \/>/);
  });

  test("each card is headed by an icon beside its name from PAGE_NAME and scrolls on its own, four side by side", () => {
    const drawer = read("views", "manage", "ManageDrawer.tsx");
    expect(drawer).toMatch(/<CardIcon size=\{16\} aria-hidden="true"[^>]*\/>\s*\{PAGE_NAME\[card\]\}/);
    expect(drawer).toMatch(/CARD_BODY = '[^']*\boverflow-y-auto\b/);
    expect(drawer).toMatch(/className="grid h-full [^"]*\bgrid-flow-col\b/);
    expect(drawer).toContain("MANAGED_PAGES.map(");
  });

  test("the four views hold no page title or Back button", () => {
    for (const file of [["views", "milestones", "MilestonesView.tsx"], ["views", "labels", "LabelsView.tsx"], ["views", "types", "TypesView.tsx"], ["views", "sync", "SyncView.tsx"]]) {
      const source = read(...file);
      expect({ file, back: source.includes("BackButton"), title: /<h2\b/.test(source) }).toEqual({ file, back: false, title: false });
    }
    expect(read("views", "milestones", "MilestoneView.tsx")).toContain('<BackButton page="milestones"');
  });

  test("the drawer has no coloured or gradient text and no glass fill", () => {
    for (const source of [read("views", "manage", "ManageDrawer.tsx"), read("shared", "Drawer.tsx")]) {
      expect(source).not.toMatch(/\btmb-glass\b|bg-clip-text|text-transparent|gradient|text-(?:accent|success|danger|attention)\b/);
      expect(source).not.toMatch(/\brounded-(?!(?:[trbl]-)?(?:card|control|inner|chip|none)\b)/);
    }
  });
});

// Renders the dashboard's header and a DataTable in a DOM of their own process, as theme-menu-render.ts
// does, and prints what a user would meet in them as JSON: the header's controls in order, its home
// link, its help button, and a sortable header cell before and after a click.
//
// Usage: bun header-and-table-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";

export type SortCell = { thClass: string; button: { tag: string; className: string; text: string }; arrowClass: string | null; ariaSort: string | null };
export type HeaderReport = {
  controls: string[];
  help: { className: string; label: string | null; panelInHeader: boolean } | null;
  home: { tag: string; href: string | null; name: string | null; tabIndex: number; className: string; heading: string | null; images: number } | null;
  focusable: boolean;
  sort: { before: SortCell; after: SortCell };
};

type El = {
  tagName: string;
  className: string;
  textContent: string | null;
  tabIndex: number;
  children: ArrayLike<El>;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  appendChild(child: El): void;
  focus(): void;
  click(): void;
};
type Dom = { IS_REACT_ACT_ENVIRONMENT?: boolean; document: { body: El; activeElement: El | null; createElement(tag: string): El } };

const controlName = (el: El): string => {
  if (el.className.split(" ").includes("tmb-page-help")) return "Help";
  if (el.getAttribute("aria-label") === "Theme settings" || el.querySelector("[aria-label=\"Theme settings\"]")) return "Theme";
  if (el.hasAttribute("data-live")) return "Live";
  if (el.getAttribute("data-filter") !== null) return "Repo";
  return el.textContent ?? el.tagName;
};

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/#/issues/7" });
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ AppHeader }, { DataTable }, { HELP, PageHelp }, { createRoot }, react] = await Promise.all([
    import(path.join(web, "ui", "AppHeader.tsx")),
    import(path.join(web, "shared", "DataTable.tsx")),
    import(path.join(web, "shared", "index.ts")),
    import("react-dom/client"),
    import("react"),
  ]);
  const { act, createElement } = react;
  const dom = globalThis as unknown as Dom;
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  const filter = createElement("span", { "data-filter": "" }, "Repo");
  const rows = [{ ended: "2026-12-20" }, { ended: "2026-12-21" }];
  await act(async () =>
    createRoot(root).render(
      createElement("div", null, createElement(AppHeader, { home: "#/overview", help: createElement(PageHelp, { page: "Overview", help: HELP.overview }), filter }), createElement(DataTable, { rows, columns: [{ key: "ended", header: "Ended" }], filter: false })),
    ),
  );

  const controls = Array.from(root.querySelector("header .ml-auto")?.children ?? [], controlName);
  const helpButton = root.querySelector("header .tmb-page-help button");
  const help = helpButton && {
    className: helpButton.className,
    label: helpButton.getAttribute("aria-label"),
    panelInHeader: root.querySelector(`header #${CSS.escape(helpButton.getAttribute("aria-controls") ?? "")}`) !== null,
  };
  const link = root.querySelector("header a");
  link?.focus();
  const home = link && {
    tag: link.tagName.toLowerCase(),
    href: link.getAttribute("href"),
    name: link.getAttribute("aria-label"),
    tabIndex: link.tabIndex,
    className: link.className,
    heading: link.querySelector("h1")?.textContent ?? null,
    images: link.querySelectorAll("img").length,
  };

  const cell = (): SortCell => {
    const th = root.querySelector("th")!;
    const button = th.querySelector("button")!;
    return {
      thClass: th.className,
      button: { tag: button.tagName.toLowerCase(), className: button.className, text: button.textContent ?? "" },
      arrowClass: button.querySelector("svg")?.getAttribute("class") ?? null,
      ariaSort: th.getAttribute("aria-sort"),
    };
  };
  const before = cell();
  await act(async () => root.querySelector("th button")!.click());
  const report: HeaderReport = { controls, help, home, focusable: dom.document.activeElement === link, sort: { before, after: cell() } };
  process.stdout.write(JSON.stringify(report));
  process.exit(0);
}

void main();

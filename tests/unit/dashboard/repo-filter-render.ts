// Drives the header's Repo filter in a DOM of its own process, as theme-menu-render.ts does, over a
// stubbed /api/graph/repos, and prints what a user would see after each step as JSON.
//
// Usage: bun repo-filter-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";
import { printReport } from "../../lib/print-report.ts";

export type MenuView = {
  shown: boolean;
  hash: string;
  label: string | null;
  expanded: string | null;
  items: Array<{ name: string; selected: string | null }>;
  /** What the open menu says is chosen, in words. */
  said: string | null;
  focus: string;
};
export type RepoFilterReport = {
  steps: Array<{ step: string } & MenuView>;
  dockHrefs: string[];
  links: { page: string; entity: string; choosingOnTasks: string; choosingOnCode: string; choosingAll: string; withAccount: { page: string; choosingOnCode: string; fresh: string; read: string } };
};

type El = {
  textContent: string | null;
  tagName: string;
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  dispatchEvent(event: unknown): boolean;
  click(): void;
  classList: { contains(name: string): boolean };
};
type Dom = {
  document: El & { body: El & { appendChild(child: El): void }; activeElement: El | null; createElement(tag: string): El };
  location: { hash: string };
  KeyboardEvent: new (type: string, init: { bubbles: boolean; key: string }) => unknown;
};

const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [shared, ui, { createRoot }, react, { QueryClient, QueryClientProvider }, { CodeIcon, HomeIcon }] = await Promise.all([
    import(path.join(web, "shared", "index.ts")),
    import(path.join(web, "ui", "index.ts")),
    import("react-dom/client"),
    import("react"),
    import("@tanstack/react-query"),
    import("@primer/octicons-react"),
  ]);
  const { createElement } = react;
  const dom = globalThis as unknown as Dom;
  const { document, location, KeyboardEvent } = dom;

  let repos: string[] = [];
  globalThis.fetch = (async (url: string) => {
    if (String(url) === "/api/graph/repos") return new Response(JSON.stringify({ repos }), { headers: { "content-type": "application/json" } });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  const view = (): MenuView => {
    const menu = document.querySelector("[data-repo-menu]");
    const trigger = menu?.querySelector('button[aria-haspopup="dialog"]') ?? null;
    const active = document.activeElement;
    return {
      shown: menu !== null,
      hash: location.hash,
      label: menu?.querySelector("[data-repo-chosen]")?.textContent ?? null,
      expanded: trigger?.getAttribute("aria-expanded") ?? null,
      items: Array.from(menu?.querySelectorAll('[role="option"]') ?? [], (item) => ({ name: item.textContent ?? "", selected: item.getAttribute("aria-selected") })),
      said: menu?.querySelector("[data-wheel-menu-chosen]")?.textContent ?? null,
      focus: active === trigger && trigger !== null ? "trigger" : active?.getAttribute("role") === "listbox" ? "wheel" : (active?.tagName.toLowerCase() ?? "none"),
    };
  };

  const steps: RepoFilterReport["steps"] = [];
  const record = (step: string) => steps.push({ step, ...view() });
  const run = async (step: string, action: () => void) => {
    action();
    await settle();
    record(step);
  };
  const mount = async (hash: string, workspace: string[]) => {
    repos = workspace;
    location.hash = hash;
    const root = document.createElement("div");
    document.body.appendChild(root);
    const client = new QueryClient();
    const app = createRoot(root);
    app.render(createElement(QueryClientProvider, { client }, createElement(shared.RepoFilter)));
    await settle(200);
    return () => app.unmount();
  };
  const trigger = () => document.querySelector('[data-repo-menu] button[aria-haspopup="dialog"]')!;
  const key = (target: El, k: string) => target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: k }));

  let unmount = await mount("#/tasks", ["solo"]);
  record("one repo");
  await unmount();

  unmount = await mount("#/tasks", []);
  record("project of one repo");
  await unmount();

  unmount = await mount("#/tasks?state=done&repo=nope", ["shop", "tools/lint"]);
  record("unknown repo in the address");
  await run("unknown repo, open", () => trigger().click());
  await unmount();

  unmount = await mount("#/runs?repo=tools%2Flint", ["shop", "tools/lint"]);
  record("tools/lint chosen");
  await run("open", () => trigger().click());
  await run("arrow down wraps to the first", () => key(document.activeElement!, "ArrowDown"));
  await run("arrow down", () => key(document.activeElement!, "ArrowDown"));
  await run("escape", () => key(document.activeElement!, "Escape"));
  await run("open by keyboard", () => key(trigger(), "ArrowDown"));
  await run("arrow up", () => key(document.activeElement!, "ArrowUp"));
  await run("enter keeps shop", () => key(document.activeElement!, "Enter"));
  await unmount();

  location.hash = "#/tasks/T1?repo=shop";
  const nav = document.createElement("div");
  document.body.appendChild(nav);
  const tabs = [["overview", "Overview", HomeIcon], ["code", "Code Graph", CodeIcon]] as const;
  createRoot(nav).render(createElement(ui.PageDock, { tabs, active: "overview", magnify: false, hrefOf: (k: string) => shared.pageHref(k) }));
  await settle();
  const dockHrefs = Array.from(nav.querySelectorAll("a"), (a) => a.getAttribute("href") ?? "");

  location.hash = "#/code?repo=shop&dir=src&file=src%2Fa.ts";
  const choosingOnCode = shared.hrefChoosing("tools/lint");
  location.hash = "#/code?repo=shop&dir=src&account=mona";
  const withAccount = {
    page: shared.pageHref("pulls", { state: "open" }),
    choosingOnCode: shared.hrefChoosing(null),
    fresh: shared.freshHref("code/databases"),
    read: shared.repoRead("issues/new?x=1", "shop"),
  };
  location.hash = "#/tasks?state=done&repo=shop";
  const links = {
    withAccount,
    page: shared.pageHref("issues"),
    entity: shared.hrefFor("pull_request", "P1"),
    choosingOnTasks: shared.hrefChoosing("tools/lint"),
    choosingOnCode,
    choosingAll: shared.hrefChoosing(null),
  };

  await printReport({ steps, dockHrefs, links } satisfies RepoFilterReport);
  process.exit(0);
}

await main();

// Renders a pull request's page in a DOM of its own process, as drawer-render.ts does, and prints as JSON what
// folding an issue's card leaves: after a press on the issue's title link, on the fold button, and on the header.
//
// Usage: bun issue-group-fold-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";

export type FoldState = { expanded: string | null; bodyHidden: boolean; taskRows: number };
export type FoldReport = { atFirst: FoldState; afterTitleLink: FoldState; afterButton: FoldState; afterHeader: FoldState; otherGroupAfterButton: FoldState; buttonControlsBody: boolean };

type El = { click(): void; hidden: boolean; id: string; getAttribute(name: string): string | null; querySelector(selector: string): El | null; querySelectorAll(selector: string): ArrayLike<El> };

const task = (id: string, issue: { id: string; title: string; state: string } | null) => ({
  id, title: `Task ${id}`, state: "done", kind: "code", intent: null, commit_sha: null, agent_runs: 0, closed_at: null, host: null, model: null, requested_model: null, work_ms: null, issue,
  tokens: { total: null, runs: 0, notMeasured: 0 },
  amount: { totals: [], partial: false, runs: 0, priced: 0, estimates: 0 },
});

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  const dom = globalThis as unknown as { document: { body: El & { appendChild(child: unknown): void }; createElement(tag: string): unknown }; IS_REACT_ACT_ENVIRONMENT: boolean };
  const [{ PullRequestPage }, { createRoot }, { act, createElement }] = await Promise.all([
    import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "pulls", "PullRequestView.tsx")),
    import("react-dom/client"),
    import("react"),
  ]);
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  const [goal, second] = [{ id: "i1", title: "The goal", state: "open" }, { id: "i2", title: "A second goal", state: "closed" }];
  const detail = {
    pull_request: { id: "p1", url: "https://github.com/o/r/pull/1", state: "open", feature_id: "f1", feature_name: "feat/charts", closes: "[]", opened_at: "2026-12-20T10:00:00Z", updated_at: "2026-12-20T10:00:00Z" },
    failed_checks: [],
    issues: [],
    issue_tasks: [],
    tasks: [task("t1", goal), task("t2", goal), task("t3", second)],
  };
  const root = dom.document.createElement("div");
  dom.document.body.appendChild(root);
  await act(async () => createRoot(root as never).render(createElement(PullRequestPage, { detail })));

  const groups = dom.document.body.querySelectorAll("[data-issue-group]");
  const stateOf = (group: El): FoldState => {
    const button = group.querySelector("button[aria-expanded]");
    const body = dom.document.body.querySelector(`[id="${button?.getAttribute("aria-controls")}"]`);
    return { expanded: button?.getAttribute("aria-expanded") ?? null, bodyHidden: body?.hidden ?? true, taskRows: body?.querySelectorAll("[data-task-row]").length ?? 0 };
  };
  const press = async (selector: string): Promise<FoldState> => {
    await act(async () => groups[0]!.querySelector(selector)!.click());
    return stateOf(groups[0]!);
  };
  const button = groups[0]!.querySelector("button[aria-expanded]")!;
  const report: FoldReport = {
    atFirst: stateOf(groups[0]!),
    afterTitleLink: await press('a[href="#/issues/i1"]'),
    afterButton: await press("button[aria-expanded]"),
    otherGroupAfterButton: stateOf(groups[1]!),
    afterHeader: await press("[data-group-header]"),
    buttonControlsBody: groups[0]!.querySelector(`[id="${button.getAttribute("aria-controls")}"]`) !== null,
  };
  console.log(JSON.stringify(report));
  process.exit(0);
}

await main();

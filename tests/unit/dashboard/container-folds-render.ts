// Renders the issue's, the pull request's and the task's page over a seeded record, in a DOM of its own process as
// drawer-render.ts does, and prints as JSON what presses on their containers' buttons and entries leave open.
//
// Usage: bun container-folds-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Database } from "bun:sqlite";
import path from "node:path";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Actor } from "../../../src/engine/index.ts";
import { openRecord } from "../../lib/record.ts";
import { printReport } from "../../lib/print-report.ts";
import { foldTask } from "./record-fixtures.ts";

/** A container's button, if it shows one, and which of its entries that fold are open, in order. */
export type ContainerState = { button: string | null; label: string | null; open: boolean[] };
export type FoldsReport = {
  comments: Record<"first" | "afterExpand" | "afterOneClosed" | "afterExpandAgain" | "afterCollapse" | "afterOneOpened", ContainerState>;
  tasks: {
    first: ContainerState;
    /** While no read has been answered yet. */
    expanded: ContainerState & { intents: number; loading: number; reads: number };
    loaded: ContainerState & { entries: number; nestedOpen: number; mostReadsAtOnce: number; pageLinks: number };
    afterNestedOpened: ContainerState;
    afterCollapse: ContainerState & { rows: number };
  };
  oneTask: ContainerState;
  taskPage: Record<"spec" | "runs", ContainerState>;
  linked: { open: boolean; otherOpen: boolean; scrolledTo: boolean };
  linkedAbandoned: { groupOpen: boolean; open: boolean; scrolledTo: boolean };
};

type El = { click(): void; open: boolean; textContent: string; closest(selector: string): El | null; getAttribute(name: string): string | null; querySelector(selector: string): El | null; querySelectorAll(selector: string): Iterable<El> };
type Dom = { document: { body: El & { appendChild(child: unknown): void }; createElement(tag: string): El }; IS_REACT_ACT_ENVIRONMENT: boolean; location: { hash: string }; Element: { prototype: { scrollIntoView(this: El): void } }; fetch: unknown };

const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "h" };
const HUMAN: Actor = { kind: "human" };
const LONG = "It runs past the length of a short note by some way, so that it is folded to its first line and opens to the rest.";
const DONE_TASKS = 12;
const web = (file: string) => path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", file);

function seed() {
  const record = openRecord();
  const { store } = record;
  const issue = store.createIssue(HUMAN, { title: "The goal", body: "The description." });
  const comments = (["note", "decision"] as const).map((kind) => store.appendComment(HUMAN, { issueId: issue, kind, body: LONG }));
  store.appendComment(HUMAN, { issueId: issue, kind: "note", body: "Short." });
  const feature = store.createFeature(PLANNER, { name: "feat/one", baseBranch: "main", baseCommit: "base" });
  const spec = JSON.stringify({ intent: "The intent." });
  const done = Array.from({ length: DONE_TASKS }, (_, n) => {
    const id = store.appendTask(PLANNER, { issueId: issue, title: `Done ${n}`, state: "in_progress", featureId: feature, spec });
    for (const startedAt of ["2026-12-20T10:00:00.000Z", "2026-12-20T11:00:00.000Z"]) store.appendRun(WORKER, { taskId: id, role: "worker", startedAt });
    return foldTask(store, PLANNER, id, `c${n}`);
  });
  const [dropped] = ["Dropped", "Dropped too"].map((title) => store.appendTask(PLANNER, { issueId: issue, title, state: "abandoned", spec }));
  const db = new Database(record.path, { readonly: true });
  return { queries: new RecordQueries(db), issue, comments: comments as [string, string], done, dropped: dropped!, close: () => (db.close(), record.close()) };
}

async function main(): Promise<void> {
  const seeded = seed();
  const { queries } = seeded;
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  const dom = globalThis as unknown as Dom;
  const [{ IssuePage }, { PullRequestPage }, { TaskPage }, { createRoot }, { act, createElement }, { QueryClient, QueryClientProvider }] = await Promise.all([
    import(web("views/issues/IssuePage.tsx")),
    import(web("views/pulls/PullRequestView.tsx")),
    import(web("views/tasks/TaskPage.tsx")),
    import("react-dom/client"),
    import("react"),
    import("@tanstack/react-query"),
  ]);
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  const scrolledTo = new Set<El>();
  dom.Element.prototype.scrollIntoView = function () {
    scrolledTo.add(this);
  };

  let reads = 0;
  let mostReadsAtOnce = 0;
  const waiting: Array<() => void> = [];
  dom.fetch = async (url: string) => {
    if (!url.startsWith("/api/tasks/")) return new Promise(() => {}); // the menus' choices, which no press here needs
    reads += 1;
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
      mostReadsAtOnce = Math.max(mostReadsAtOnce, waiting.length);
    });
    return Response.json(queries.taskDetail(url.slice("/api/tasks/".length)));
  };
  const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));

  async function draw(hash: string, page: never, props: object): Promise<El> {
    dom.location.hash = hash;
    const root = dom.document.createElement("div");
    dom.document.body.appendChild(root);
    await act(async () => createRoot(root as never).render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(page, props))));
    await settle();
    return root;
  }
  const containerOf = (root: El, title: string) => root.querySelector(`[data-container="${title}"]`)!;
  const allButton = (container: El) => [...container.querySelectorAll("button")].find((button) => /^(Expand|Collapse) all$/.test(button.textContent)) ?? null;
  const own = (container: El) => [...container.querySelectorAll("details")].filter((details) => details.closest("[data-opened-task]") === null);
  const stateOf = (container: El): ContainerState => {
    const button = allButton(container);
    return { button: button?.textContent ?? null, label: button?.getAttribute("aria-label") ?? null, open: own(container).map((details) => details.open) };
  };
  const press = async (target: El) => {
    await act(async () => target.click());
    await settle();
  };
  const pressAll = (container: El) => press(allButton(container)!);

  const issueProps = { id: seeded.issue, detail: { ...queries.issueDetail(seeded.issue), changed_on_remote: [] } };
  const issuePage = await draw(`#/issues/${seeded.issue}`, IssuePage as never, issueProps);
  const comments = containerOf(issuePage, "Comments");
  const after = async (step: () => Promise<void>) => (await step(), stateOf(comments));
  const summaryAt = (at: number) => own(comments)[at]!.querySelector("summary")!;
  const commentStates = {
    first: stateOf(comments),
    afterExpand: await after(() => pressAll(comments)),
    afterOneClosed: await after(() => press(summaryAt(1))),
    afterExpandAgain: await after(() => pressAll(comments)),
    afterCollapse: await after(() => pressAll(comments)),
    afterOneOpened: await after(() => press(summaryAt(2))),
  };

  const tasks = containerOf(issuePage, "Tasks");
  const opened = () => [...tasks.querySelectorAll("[data-opened-task]")];
  const firstTasks = stateOf(tasks);
  await pressAll(tasks);
  const expanded = {
    ...stateOf(tasks),
    intents: opened().filter((task) => task.textContent.includes("The intent.")).length,
    loading: opened().filter((task) => task.textContent.includes("Loading")).length,
    reads,
  };
  while (waiting.length > 0) {
    waiting.splice(0).forEach((answer) => answer());
    await settle();
  }
  const nested = () => [...tasks.querySelectorAll("[data-timeline] details")];
  const loaded = {
    ...stateOf(tasks),
    entries: nested().length,
    nestedOpen: nested().filter((details) => details.open).length,
    mostReadsAtOnce,
    pageLinks: opened().filter((task) => task.textContent.includes("Open this task's page")).length,
  };
  await press(nested()[0]!.querySelector("summary")!);
  const afterNestedOpened = stateOf(tasks);
  await pressAll(tasks);
  const afterCollapse = { ...stateOf(tasks), rows: [...tasks.querySelectorAll("[data-task-row]")].length };

  const pullRequest = { id: "p1", url: "https://github.com/o/r/pull/1", state: "open", closes: null, body: "One line.", opened_at: "2026-12-20T10:00:00Z", updated_at: "2026-12-20T10:00:00Z" };
  const { task_groups, tasks_usage } = queries.issueDetail(seeded.issue)! as { task_groups: Array<{ tasks: unknown[] }>; tasks_usage: unknown };
  const onePage = await draw("#/pulls/p1", PullRequestPage as never, { detail: { pull_request: pullRequest, failed_checks: [], issues: [], issue_tasks: [], tasks: task_groups[0]!.tasks.slice(0, 1), tasks_usage, remote_edits: [] } });
  const taskPage = await draw(`#/tasks/${seeded.done[0]}`, TaskPage as never, { detail: queries.taskDetail(seeded.done[0]!) });

  const commentIn = (root: El, id: string) => root.querySelector(`a[href*="entry=${id}"]`)!.closest("li")!;
  const isOpen = (entry: El) => entry.querySelector("details")!.open;
  const [note, decision] = seeded.comments;
  const linkedPage = await draw(`#/issues/${seeded.issue}?entry=${decision}`, IssuePage as never, issueProps);
  const linked = { open: isOpen(commentIn(linkedPage, decision)), otherOpen: isOpen(commentIn(linkedPage, note)), scrolledTo: scrolledTo.has(commentIn(linkedPage, decision)) };
  const abandonedPage = await draw(`#/issues/${seeded.issue}?entry=${seeded.dropped}`, IssuePage as never, issueProps);
  const droppedRow = abandonedPage.querySelector('[data-task-row="abandoned"]')!;
  const linkedAbandoned = { groupOpen: droppedRow.closest("details")!.open, open: isOpen(droppedRow), scrolledTo: scrolledTo.has(droppedRow) };

  const report: FoldsReport = {
    comments: commentStates,
    tasks: { first: firstTasks, expanded, loaded, afterNestedOpened, afterCollapse },
    oneTask: stateOf(containerOf(onePage, "Tasks")),
    taskPage: { spec: stateOf(containerOf(taskPage, "Spec")), runs: stateOf(containerOf(taskPage, "Runs & Gates")) },
    linked,
    linkedAbandoned,
  };
  await printReport(report);
  seeded.close();
  process.exit(0);
}

await main();

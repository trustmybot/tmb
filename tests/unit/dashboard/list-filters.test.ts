// The Tasks, Runs & Gates and Audit pages' filter bars, built from the same shared pieces as the
// Issues page: one menu per categorical field of the rows, filters alone and combined, no sort control
// among the filters but a sort on every column header, the search, filters and sort kept in the
// address, a chosen value marked by a check, aria-checked and a named chip, and the links other
// pages already make into a filtered list still showing the same rows.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import type { ListStep, ListView } from "./list-filters-render.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const RENDER = path.join(import.meta.dir, "list-filters-render.ts");

type Row = Record<string, unknown>;
type Field = { key: string; label: string; multi?: boolean; noneLabel?: string; name?: (v: string) => string; values: (row: Row) => string[] };
type Facets = {
  applyFilters(rows: Row[], fields: readonly Field[], choice: Record<string, string[]>): Row[];
  facetOptions(rows: Row[], fields: readonly Field[], choice: Record<string, string[]>, field: Field): Array<{ value: string; name: string; count: number }>;
  NO_VALUE: string;
};
type Column = { key: string; header: string; main?: boolean; hideBelow?: string; sortValue?: (row: Row) => unknown };

let facets: Facets;
beforeAll(async () => {
  facets = (await import(path.join(WEB, "shared", "filters", "facets.ts"))) as Facets;
});

async function render(file: string, exportName: string, props: unknown, hash: string, steps: ListStep[] = []): Promise<ListView[]> {
  const proc = Bun.spawn(["bun", RENDER, file, exportName, JSON.stringify(props), hash, JSON.stringify(steps)], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`list-filters-render.ts exited ${code}: ${err}`);
  return JSON.parse(out) as ListView[];
}

const agent = (role: string, host = "claude-code") => ({ kind: "agent", role, host, session: "s" });
const ids = (rows: Row[]) => rows.map((r) => r["id"]);
const column = (view: ListView, rows: string[][], header: string) => {
  const at = view.headers.findIndex((h) => h.text === header);
  return rows.map((r) => r[at]);
};
const cell = (view: ListView, header: string) => column(view, view.rows, header);
const visibleCell = (view: ListView, header: string) => column(view, view.visibleRows, header);

const TASKS: Row[] = [
  { id: "t1", title: "Alpha task", state: "in_progress", kind: "code", branch: "tmb/a", issue_id: "i1", issue_title: "Issue One", feature_id: "f1", feature_name: "feat/one", last_check: "passed", agent_runs: 4, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-04T00:00:00Z" },
  { id: "t2", title: "Bravo task", state: "done", kind: "docs", branch: "tmb/b", issue_id: "i1", issue_title: "Issue One", feature_id: "f1", feature_name: "feat/one", last_check: null, agent_runs: 0, created_at: "2026-01-02T00:00:00Z", updated_at: "2026-01-02T00:00:00Z" },
  { id: "t3", title: "Charlie task", state: "in_review", kind: "code", branch: "tmb/c", issue_id: "i2", issue_title: "Issue Two", feature_id: null, feature_name: null, last_check: "failed", agent_runs: 12, created_at: "2026-01-03T00:00:00Z", updated_at: "2026-01-03T00:00:00Z" },
  { id: "t4", title: "Delta task", state: "done", kind: "code", branch: "tmb/d", issue_id: "i2", issue_title: "Issue Two", feature_id: "f2", feature_name: "feat/two", last_check: "passed", agent_runs: 3, created_at: "2026-01-04T00:00:00Z", updated_at: "2026-01-05T00:00:00Z" },
];

describe("the Tasks page", () => {
  let fields: Field[];
  let columns: Column[];
  beforeAll(async () => {
    const mod = (await import(path.join(WEB, "views", "tasks", "TasksView.tsx"))) as { taskFilters(rows: Row[]): Field[]; TASK_COLUMNS: Column[] };
    fields = mod.taskFilters(TASKS);
    columns = mod.TASK_COLUMNS;
  });
  const filtered = (choice: Record<string, string[]>) => ids(facets.applyFilters(TASKS, fields, choice));

  test("filters by state, kind, feature branch and issue, alone and combined", () => {
    expect(fields.map((f) => f.key)).toEqual(["state", "kind", "feature", "issue", "agent_runs"]);
    expect(filtered({ state: ["done"] })).toEqual(["t2", "t4"]);
    expect(filtered({ kind: ["docs"] })).toEqual(["t2"]);
    expect(filtered({ feature: ["f1"] })).toEqual(["t1", "t2"]);
    expect(filtered({ feature: [facets.NO_VALUE] })).toEqual(["t3"]);
    expect(filtered({ issue: ["i2"] })).toEqual(["t3", "t4"]);
    expect(filtered({ state: ["done"], kind: ["code"], issue: ["i2"] })).toEqual(["t4"]);
    expect(filtered({ state: ["done"], feature: [facets.NO_VALUE] })).toEqual([]);
  });

  test("names a feature branch and an issue by their names, not their ids", () => {
    expect(facets.facetOptions(TASKS, fields, {}, fields.find((f) => f.key === "feature")!).map((o) => o.name)).toEqual(["feat/one", "feat/two", "No feature branch"]);
    expect(facets.facetOptions(TASKS, fields, {}, fields.find((f) => f.key === "issue")!).map((o) => o.name)).toEqual(["Issue One", "Issue Two"]);
  });

  test("agent runs keeps the tasks with strictly more than the number, combined with the other filters", () => {
    expect(filtered({ agent_runs: ["3"] })).toEqual(["t1", "t3"]);
    expect(filtered({ agent_runs: ["0"] })).toEqual(["t1", "t3", "t4"]);
    expect(filtered({ agent_runs: ["12"] })).toEqual([]);
    expect(filtered({ agent_runs: ["2"], state: ["done"] })).toEqual(["t4"]);
    expect(facets.facetOptions(TASKS, fields, { agent_runs: ["3"] }, fields.find((f) => f.key === "kind")!).map((o) => [o.value, o.count])).toEqual([["code", 2], ["docs", 0]]);
  });

  test("the title is the main column, and state sorts by its rank", () => {
    expect(columns.filter((c) => c.main).map((c) => c.header)).toEqual(["Title"]);
    const rank = columns.find((c) => c.key === "state")!.sortValue!;
    expect([TASKS[0]!, TASKS[2]!, TASKS[1]!].map(rank)).toEqual([0, 1, 4]);
  });

  describe("in a browser", () => {
    let steps: ListView[];
    const step = (name: string) => steps.find((s) => s.step === name)!;
    beforeAll(async () => {
      steps = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?repo=shop", [
        { menu: "kind", item: "Code" },
        { menu: "state", item: "Done" },
        { header: "Title" },
        { removeChip: 0 },
      ]);
    });

    test("shows every task, most recently updated first, with menus and no sort control among the filters", () => {
      const loaded = step("loaded");
      expect(cell(loaded, "Title")).toEqual(["Delta task", "Alpha task", "Charlie task", "Bravo task"]);
      expect(Object.keys(loaded.menus)).toEqual(["state", "kind", "feature", "issue"]);
      expect(loaded.selects).toBe(0);
      expect(loaded.sortWords).toBe(false);
      expect(loaded.headers.every((h) => h.button)).toBe(true);
      expect(loaded.headers.find((h) => h.text === "Updated")!.ariaSort).toBe("descending");
    });

    test("keeps each row's state tone for its spotlight", () => {
      expect(step("loaded").spotTones).toEqual(["ok", "run", "warn", "ok"]);
    });

    test("a chosen value shows a check, aria-checked and a named chip, and filters combine in the address", () => {
      const kind = step("kind Code");
      expect(kind.hash).toBe("#/tasks?repo=shop&kind=code");
      expect(kind.menus["kind"]!.items.find((i) => i.name === "Code")).toMatchObject({ role: "menuitemradio", checked: "true", checkShown: true });
      expect(kind.menus["kind"]!.items.find((i) => i.name === "Docs")).toMatchObject({ checked: "false", checkShown: false });
      expect(kind.chips).toEqual(["Kind: Code|Remove filter Kind: Code"]);
      const both = step("state Done");
      expect(both.hash).toBe("#/tasks?repo=shop&kind=code&state=done");
      expect(cell(both, "Title")).toEqual(["Delta task"]);
    });

    test("a header sorts, kept in the address; removing the first chip, State, drops only its value", () => {
      expect(step("header Title").hash).toBe("#/tasks?repo=shop&kind=code&state=done&sort=title&order=asc");
      const removed = step("chip 0 removed");
      expect(removed.hash).toBe("#/tasks?repo=shop&kind=code&sort=title&order=asc");
      expect(cell(removed, "Title")).toEqual(["Alpha task", "Charlie task", "Delta task"]);
    });

    test("a reload of a copied link restores the search, filters and sort", async () => {
      const [reloaded] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?q=task&state=done&sort=title&order=desc");
      expect(cell(reloaded!, "Title")).toEqual(["Delta task", "Bravo task"]);
      expect(reloaded!.headers.find((h) => h.text === "Title")!.ariaSort).toBe("descending");
      expect(reloaded!.chips).toEqual(["State: Done|Remove filter State: Done"]);
    });

    test("links from a feature branch, an issue or the Overview still show the same tasks", async () => {
      const [feature] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?feature=f1");
      expect(cell(feature!, "Title")).toEqual(["Alpha task", "Bravo task"]);
      expect(feature!.chips).toEqual(["Feature branch: feat/one|Remove filter Feature branch: feat/one"]);
      const [issue] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?issue=i2&kind=code");
      expect(cell(issue!, "Title")).toEqual(["Delta task", "Charlie task"]);
      const [inProgress] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?state=in_progress");
      expect(cell(inProgress!, "Title")).toEqual(["Alpha task"]);
    });

    test("a typed number of agent runs filters with the repo, the search and the other filters, in a chip and the address", async () => {
      const typed = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?repo=shop&q=task", [
        { type: "agent_runs", text: "3" },
        { menu: "state", item: "In review" },
        { removeChip: 1 },
        { type: "agent_runs", text: "007" },
        { clear: true },
        { type: "agent_runs", text: "0" },
        { type: "agent_runs", text: "" },
      ]);
      const at = (name: string) => typed.find((s) => s.step === name)!;
      expect(at("loaded").numbers["agent_runs"]).toEqual({ label: "Agent runs more than", text: "", invalid: "false", refusal: null, described: false });
      expect(cell(at("loaded"), "Agent runs")).toEqual(["3", "4", "12", "0"]);
      expect(at("type 3").hash).toBe("#/tasks?repo=shop&q=task&agent_runs=3");
      expect(cell(at("type 3"), "Title")).toEqual(["Alpha task", "Charlie task"]);
      expect(at("type 3").chips).toEqual(["Agent runs: more than 3|Remove filter Agent runs: more than 3"]);
      expect(at("state In review").hash).toBe("#/tasks?repo=shop&q=task&agent_runs=3&state=in_review");
      expect(cell(at("state In review"), "Title")).toEqual(["Charlie task"]);
      expect(at("chip 1 removed").hash).toBe("#/tasks?repo=shop&q=task&state=in_review");
      expect(at("chip 1 removed").numbers["agent_runs"]!.text).toBe("");
      expect(at("type 007").chips).toEqual(["State: In review|Remove filter State: In review", "Agent runs: more than 7|Remove filter Agent runs: more than 7"]);
      expect(at("cleared").hash).toBe("#/tasks?repo=shop");
      expect(at("cleared").numbers["agent_runs"]!.text).toBe("");
      expect(at("cleared").rows).toHaveLength(4);
      expect(cell(at("type 0"), "Title")).toEqual(["Delta task", "Alpha task", "Charlie task"]);
      expect(at("type ").rows).toHaveLength(4);
      expect(at("type ").hash).toBe("#/tasks?repo=shop");
    });

    test("a value that is not a whole number 0 or above is refused in words beside the field and filters nothing", async () => {
      const values = ["-1", "2.5", "many", "1e3"];
      const typed = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?agent_runs=3", values.map((text) => ({ type: "agent_runs", text })));
      expect(typed[0]!.rows).toHaveLength(2);
      for (const [i, text] of values.entries()) {
        const refused = typed[i + 1]!;
        expect(refused.numbers["agent_runs"]).toEqual({ label: "Agent runs more than", text, invalid: "true", refusal: "Type a whole number, 0 or above. This filter is not applied.", described: true });
        expect(refused.rows).toHaveLength(4);
        expect(refused.chips).toEqual([]);
      }
    });

    test("a copied link restores the agent runs filter and its sort by number, and an empty result names it", async () => {
      const [sorted] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?agent_runs=2&sort=agent_runs&order=desc");
      expect(cell(sorted!, "Agent runs")).toEqual(["12", "4", "3"]);
      expect(sorted!.numbers["agent_runs"]!.text).toBe("2");
      const [empty] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?agent_runs=12");
      expect(empty!.emptyDescription).toBe("Filters in force: Agent runs: more than 12.");
    });

    test("filters that leave no task name themselves and offer Clear filters", async () => {
      const [empty] = await render("views/tasks/TasksView.tsx", "TaskList", { rows: TASKS }, "#/tasks?state=done&kind=docs&issue=i2");
      expect(empty!.empty).toBe("No tasks match these filters");
      expect(empty!.emptyDescription).toBe("Filters in force: State: Done, Kind: Docs, Issue: Issue Two.");
      expect(empty!.emptyActions).toEqual(["Clear filters"]);
    });
  });
});

const RUNS: Row[] = [
  { id: 1, task_id: "t1", task_title: "Alpha task", feature_id: "f1", feature_name: "feat/one", role: "worker", host: "claude-code", model: "opus", outcome: "finished", started_at: "2026-01-01T10:00:00Z", ended_at: "2026-01-01T10:05:00Z", created_by: agent("worker"), tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 } },
  { id: 2, task_id: "t2", task_title: "Bravo task", role: "reviewer", host: "codex", model: "gpt", outcome: null, started_at: "2026-01-03T10:00:00Z", ended_at: null, created_by: agent("reviewer", "codex"), tokens: null },
  { id: 3, task_id: "t1", task_title: "Alpha task", role: "worker", host: "claude-code", model: null, outcome: "stopped", stop_cause: "max_turns", started_at: "2026-01-02T10:00:00Z", ended_at: "2026-01-02T11:00:00Z", created_by: agent("worker"), tokens: null },
];
const CHECKS: Row[] = [
  { id: 1, task_id: "t1", task_title: "Alpha task", feature_id: "f1", feature_name: "feat/one", commit_sha: "abc1234", result: "failed", commands: [{ status: "failed" }, { status: "passed" }], started_at: "2026-01-04T10:00:00Z", ended_at: "2026-01-04T10:01:00Z", created_by: agent("worker") },
];

describe("the Runs & Gates page", () => {
  let fields: Field[];
  let rows: Row[];
  beforeAll(async () => {
    const mod = (await import(path.join(WEB, "views", "runs", "RunsView.tsx"))) as { RUN_FILTERS: Field[]; runsAndChecks(runs: Row[], checks: Row[]): Row[] };
    fields = mod.RUN_FILTERS;
    rows = mod.runsAndChecks(RUNS, CHECKS);
  });
  const filtered = (choice: Record<string, string[]>) => ids(facets.applyFilters(rows, fields, choice));

  test("lists agent runs and check runs together, each with its kind, role, host and outcome", () => {
    expect(rows.map((r) => [r["id"], r["kind"], r["role"], r["host"], r["status"]])).toEqual([
      ["run:1", "run", "worker", "claude-code", "finished"],
      ["run:2", "run", "reviewer", "codex", "running"],
      ["run:3", "run", "worker", "claude-code", "stopped"],
      ["check:1", "check", "worker", "claude-code", "failed"],
    ]);
  });

  test("filters by kind, role, outcome, model and host, alone and combined", () => {
    expect(fields.map((f) => f.key)).toEqual(["kind", "role", "outcome", "model", "host"]);
    expect(filtered({ kind: ["check"] })).toEqual(["check:1"]);
    expect(filtered({ role: ["reviewer"] })).toEqual(["run:2"]);
    expect(filtered({ outcome: ["running"] })).toEqual(["run:2"]);
    expect(filtered({ model: [facets.NO_VALUE] })).toEqual(["run:3"]);
    expect(filtered({ host: ["claude-code"] })).toEqual(["run:1", "run:3", "check:1"]);
    expect(filtered({ kind: ["run"], role: ["worker"], outcome: ["stopped"] })).toEqual(["run:3"]);
    expect(filtered({ kind: ["check"], host: ["codex"] })).toEqual([]);
  });

  test("the Model filter counts an agent run with no model recorded, and never a check run", () => {
    const model = fields.find((f) => f.key === "model")!;
    const counts = (choice: Record<string, string[]>) => facets.facetOptions(rows, fields, choice, model).map((o) => [o.name, o.count]);
    expect(counts({})).toEqual([["gpt", 1], ["opus", 1], ["No model", 1]]);
    expect(counts({ kind: ["check"] })).toEqual([["gpt", 0], ["opus", 0], ["No model", 0]]);
  });

  describe("in a browser", () => {
    let steps: ListView[];
    const step = (name: string) => steps.find((s) => s.step === name)!;
    beforeAll(async () => {
      steps = await render("views/runs/RunsView.tsx", "RunList", { runs: RUNS, checks: CHECKS }, "#/runs", [{ menu: "kind", item: "Agent run" }, { menu: "role", item: "worker" }, { header: "Duration" }]);
    });

    test("shows newest first, with the outcome's reason in words, and no sort control among the filters", () => {
      const loaded = step("loaded");
      expect(cell(loaded, "Kind")).toEqual(["Check", "Agent run", "Agent run", "Agent run"]);
      expect(cell(loaded, "Outcome").map((o) => o!.replace("runningrunning", "running"))).toEqual(["failed1 of 2 failed", "running", "stoppedmax turns", "finished"]);
      expect(Object.keys(loaded.menus)).toEqual(["kind", "role", "outcome", "model", "host"]);
      expect(loaded.selects).toBe(0);
      expect(loaded.sortWords).toBe(false);
      expect(loaded.headers.every((h) => h.button)).toBe(true);
      expect(loaded.headers.find((h) => h.text === "Started")!.ariaSort).toBe("descending");
    });

    test("a check run's Model and Tokens show nothing, and an agent run missing them keeps its dash", () => {
      expect(visibleCell(step("loaded"), "Model")).toEqual(["", "gpt", "—", "opus"]);
      expect(visibleCell(step("loaded"), "Tokens")).toEqual(["", "—", "—", "15"]);
    });

    test("a screen reader is told a check run's blank Model and Tokens do not apply", () => {
      const NOT_APPLICABLE = "not applicable to a check run";
      expect(cell(step("loaded"), "Model")).toEqual([NOT_APPLICABLE, "gpt", "—", "opus"]);
      expect(cell(step("loaded"), "Tokens")).toEqual([NOT_APPLICABLE, "—", "—", "15"]);
    });

    test("the feature branch shows, is searched and sorts the same for a check run as for an agent run", async () => {
      expect(cell(step("loaded"), "Feature branch")).toEqual(["feat/one", "—", "—", "feat/one"]);
      const [found] = await render("views/runs/RunsView.tsx", "RunList", { runs: RUNS, checks: CHECKS }, "#/runs?q=feat/one");
      expect(cell(found!, "Kind")).toEqual(["Check", "Agent run"]);
      const [sorted] = await render("views/runs/RunsView.tsx", "RunList", { runs: RUNS, checks: CHECKS }, "#/runs?sort=feature_name&order=desc");
      expect(cell(sorted!, "Feature branch")).toEqual(["feat/one", "feat/one", "—", "—"]);
    });

    test("filters combine and a header sorts, all kept in the address and restored on reload", async () => {
      expect(step("role worker").hash).toBe("#/runs?kind=run&role=worker");
      expect(step("role worker").chips).toEqual(["Kind: Agent run|Remove filter Kind: Agent run", "Role: worker|Remove filter Role: worker"]);
      const sorted = step("header Duration");
      expect(sorted.hash).toBe("#/runs?kind=run&role=worker&sort=duration&order=desc");
      expect(cell(sorted, "Started").length).toBe(2);
      expect(cell(sorted, "Task")).toEqual(["Alpha task", "Alpha task"]);
      const [reloaded] = await render("views/runs/RunsView.tsx", "RunList", { runs: RUNS, checks: CHECKS }, sorted.hash);
      expect(reloaded!.rows).toEqual(sorted.rows);
      expect(reloaded!.chips).toEqual(sorted.chips);
      expect(reloaded!.headers.find((h) => h.text === "Duration")!.ariaSort).toBe("descending");
    });
  });
});

const AUDIT: Row[] = [
  { id: 1, what: "setting:base_branch", detail: "via onboarding", value: "dev", created_by: { kind: "human" }, author: "human", created_at: "2026-01-01T00:00:00Z" },
  { id: 2, what: "waiver", detail: "abc: flaky test", value: null, created_by: agent("planner"), author: "planner", created_at: "2026-01-03T00:00:00Z" },
  { id: 3, what: "review_mark", detail: "task pass on abc", value: null, created_by: agent("reviewer", "codex"), author: "reviewer", created_at: "2026-01-02T00:00:00Z" },
];

describe("the Audit page", () => {
  let fields: Field[];
  beforeAll(async () => {
    fields = ((await import(path.join(WEB, "views", "audit", "AuditView.tsx"))) as { AUDIT_FILTERS: Field[] }).AUDIT_FILTERS;
  });
  const filtered = (choice: Record<string, string[]>) => ids(facets.applyFilters(AUDIT, fields, choice));

  test("filters by kind of entry, actor and host, alone and combined", () => {
    expect(fields.map((f) => f.key)).toEqual(["kind", "role", "host"]);
    expect(filtered({ kind: ["setting"] })).toEqual([1]);
    expect(filtered({ role: ["human"] })).toEqual([1]);
    expect(filtered({ host: [facets.NO_VALUE] })).toEqual([1]);
    expect(filtered({ host: ["claude-code"] })).toEqual([2]);
    expect(filtered({ kind: ["review_mark"], role: ["reviewer"], host: ["codex"] })).toEqual([3]);
    expect(filtered({ kind: ["waiver"], role: ["reviewer"] })).toEqual([]);
  });

  describe("in a browser", () => {
    let steps: ListView[];
    const step = (name: string) => steps.find((s) => s.step === name)!;
    beforeAll(async () => {
      steps = await render("views/audit/AuditView.tsx", "AuditList", { rows: AUDIT }, "#/audit", [{ menu: "kind", item: "Waiver" }, { menu: "kind", item: "Any kind" }, { header: "What" }]);
    });

    test("shows newest first, with no sort control among the filters", () => {
      const loaded = step("loaded");
      expect(cell(loaded, "What")).toEqual(["waiver", "review_mark", "setting:base_branch"]);
      expect(Object.keys(loaded.menus)).toEqual(["kind", "role", "host"]);
      expect(loaded.menus["kind"]!.items.map((i) => i.name)).toEqual(["Any kind", "Review mark", "Setting change", "Waiver"]);
      expect(loaded.selects).toBe(0);
      expect(loaded.sortWords).toBe(false);
      expect(loaded.headers.every((h) => h.button)).toBe(true);
    });

    test("a chosen kind is checked and named in a chip; Any kind drops it; a header sorts in the address", async () => {
      const waiver = step("kind Waiver");
      expect(waiver.hash).toBe("#/audit?kind=waiver");
      expect(cell(waiver, "What")).toEqual(["waiver"]);
      expect(waiver.chips).toEqual(["Kind: Waiver|Remove filter Kind: Waiver"]);
      expect(waiver.menus["kind"]!.items.find((i) => i.name === "Waiver")).toMatchObject({ checked: "true", checkShown: true });
      expect(step("kind Any kind").chips).toEqual([]);
      const sorted = step("header What");
      expect(sorted.hash).toBe("#/audit?sort=what&order=asc");
      expect(cell(sorted, "What")).toEqual(["review_mark", "setting:base_branch", "waiver"]);
      const [reloaded] = await render("views/audit/AuditView.tsx", "AuditList", { rows: AUDIT }, "#/audit?q=flaky&sort=what&order=asc");
      expect(cell(reloaded!, "What")).toEqual(["waiver"]);
    });
  });
});

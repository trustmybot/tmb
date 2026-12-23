// Runs & Gates' list, Per Session and Per Day under every filter of the page and its search, run as
// `tmb dashboard`: the three count the same agent runs, in their reads and on the page.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, openProjectStore } from "../../../src/engine/index.ts";
import type { Row } from "../../../src/dashboard/web/api/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { gitRepo } from "../../lib/project.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
type Seeded = { name: string; day: string; session: "first" | "second"; task: "Café menu" | "Checkout"; role: string; host: string; model: string; outcome: "finished" | "stopped" | null };
const RUNS: readonly Seeded[] = [
  { name: "a", day: "2026-01-01", session: "first", task: "Café menu", role: "worker", host: "claude-code", model: "opus", outcome: "finished" },
  { name: "b", day: "2026-01-01", session: "first", task: "Café menu", role: "reviewer", host: "claude-code", model: "sonnet", outcome: "finished" },
  { name: "c", day: "2026-01-02", session: "first", task: "Checkout", role: "worker", host: "claude-code", model: "opus", outcome: "stopped" },
  { name: "d", day: "2026-01-02", session: "second", task: "Checkout", role: "worker", host: "codex", model: "gpt-6", outcome: "finished" },
  { name: "e", day: "2026-01-03", session: "second", task: "Checkout", role: "reviewer", host: "codex", model: "gpt-6", outcome: null },
];

let scratch: string;
let dashboard: RunningDashboard;
const nameOf = new Map<string, string>();
const idOf = (name: string) => [...nameOf].find(([, held]) => held === name)![0];

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-run-filters-")));
  gitRepo(scratch, { "README.md": "shop\n" });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    const issueId = store.createIssue(PLANNER, { title: "Shop" });
    const task = (title: string) => store.appendTask(PLANNER, { issueId, title, state: "in_progress", kind: "code", baseCommit: COMMIT });
    const tasks = { "Café menu": task("Café menu"), Checkout: task("Checkout") };
    const session = (hostSessionId: string) => store.openSession({ host: "claude-code", hostSessionId, role: "planner" });
    const sessions = { first: session("first"), second: session("second"), idle: session("idle") };
    store.endSession("claude-code", "first", [{ model: "opus", inputTokens: 1, outputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0 }]);
    for (const { name, day, session: of, task: title, role, host, model, outcome } of RUNS) {
      const actor = { kind: "agent", role, host, session: sessions[of] } as Actor;
      const id = store.appendRun(actor, { role, taskId: tasks[title], startedAt: `${day}T12:00:00.000Z`, effort: "high" });
      if (outcome !== null) store.endRun(actor, id, { endedAt: `${day}T12:01:00.000Z`, outcome, model, ...(outcome === "stopped" ? { stopCause: "max_turns" as const } : {}), cost: [{ model, inputTokens: 1, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }] });
      nameOf.set(id, name);
    }
  } finally {
    store.close();
  }
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

async function read(route: string, query: string): Promise<Row[]> {
  const res = await fetch(new URL(`api/${route}?${query}`, dashboard.url));
  expect(res.status).toBe(200);
  return (await res.json()) as Row[];
}

function render(steps: RenderStep[]): RenderedStep[] {
  const script = path.join(import.meta.dir, "render-page.ts");
  const result = spawnSync(process.execPath, [`--config=${path.join(REPO_ROOT, "bunfig.toml")}`, script, dashboard.url, JSON.stringify(steps)], { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000, env: { ...process.env, TZ: "UTC" } });
  if (result.status !== 0) throw new Error(`the page did not render: ${result.stderr}`);
  return JSON.parse(result.stdout) as RenderedStep[];
}

const runsIn = (rows: Row[]) => rows.reduce((sum, row) => sum + Number(row["runs"]), 0);

const CASES: ReadonlyArray<[query: string, kept: string]> = [
  ["", "abcde"],
  ["role=worker", "acd"],
  ["host=codex", "de"],
  ["host=~none", ""],
  ["model=opus", "ac"],
  ["kind=run", "abcde"],
  ["kind=run&kind=check", "abcde"],
  ["kind=check", ""],
  ["outcome=finished", "abd"],
  ["outcome=stopped&outcome=running", "ce"],
  ["outcome=failed", ""],
  ["ended_as=fixed", ""],
  ["q=checkout", "cde"],
  ["q=CAF%C3%89", "ab"],
  ["q=max_turns", "c"],
  ["q=claude-code", "abc"],
  ["q=nothing-holds-this", ""],
  ["role=worker&outcome=finished", "ad"],
  ["role=reviewer&host=codex&outcome=running&q=checkout&kind=run", "e"],
];

describe("the three reads", () => {
  test.each(CASES)("under %p keep the same runs", async (query, kept) => {
    const [list, sessions, days] = await Promise.all([read("runs", query), read("run-measures/sessions", query), read("run-measures/days", query)]);
    expect(list.map((run) => nameOf.get(String(run["id"]))).sort().join("")).toBe(kept);
    expect(runsIn(sessions)).toBe(kept.length);
    expect(runsIn(days)).toBe(kept.length);
  });

  test.each(CASES)("under %p the totals count the runs, the sessions and the days the lists hold, whatever their limit", async (query) => {
    const [totals, list, sessions, days] = await Promise.all([read("run-totals", `${query}&limit=1`), read("runs", query), read("run-measures/sessions", query), read("run-measures/days", query)]);
    expect(totals).toMatchObject({ runs: list.length, sessions: sessions.length, days: days.length });
  });

  test("a run is found by its own id, as the list names it", async () => {
    for (const route of ["runs", "run-measures/sessions", "run-measures/days"]) expect(await read(route, `q=run:${idOf("c")}`)).toHaveLength(1);
  });

  test("a filtered session counts only its matching runs and their tokens, and one with none is left out", async () => {
    const tokens = (rows: Row[]) => rows.map((s) => [s["runs"], (s["tokens"] as Row[]).map((t) => [t["model"], t["output"]])]);
    expect(tokens(await read("run-measures/sessions", "role=reviewer&outcome=finished"))).toEqual([[1, [["sonnet", 10]]]]);
    expect(await read("run-measures/sessions", "role=planner")).toEqual([]);
    const all = await read("run-measures/sessions", "");
    expect(all.map((s) => s["runs"]).sort()).toEqual([0, 2, 3]);
    expect(tokens(all.filter((s) => s["runs"] === 3))).toEqual([[3, [["opus", 1020], ["sonnet", 10]]]]);
  });

  test("the limit takes the newest of the sessions the filters keep", async () => {
    expect(await read("run-measures/sessions", "model=opus&limit=1")).toHaveLength(1);
  });
});

describe("the page", () => {
  const [LIST, SESSIONS, DAYS] = [1, 2, 3].map((nth) => `section:nth-of-type(${nth}) tbody tr[data-hover-highlight-row]`) as [string, string, string];
  const [SESSION_RUNS, DAY_RUNS] = [`${SESSIONS} td:nth-child(4)`, `${DAYS} td:nth-child(2)`];
  const selectors = [LIST, SESSION_RUNS, DAY_RUNS];
  const counts = (step: RenderedStep) => [step.found[LIST]!.length, ...[SESSION_RUNS, DAY_RUNS].map((column) => step.found[column]!.reduce((sum, text) => sum + Number(text), 0))];

  test("lists as many agent runs as Per Session and Per Day count, whatever the filters", () => {
    const steps = render(CASES.map(([query]) => ({ hash: `#/runs?${query}`, texts: ["Per Session", "Per Day"], selectors })));
    expect(steps.map(counts)).toEqual(CASES.map(([, kept]) => [kept.length, kept.length, kept.length]));
  });

  test("a search typed in the box narrows all three at once, and the menus still offer every value it leaves", () => {
    const ROLES = '[data-filter-menu="role"] [role=menu] button';
    const [typed, chosen] = render([
      { hash: "#/runs", texts: ["Per Day"], press: ['button[aria-label="Search runs"]'], fill: [{ selector: '[data-filter-bar] input', value: "Checkout" }], selectors },
      { hash: "#/runs?role=worker&outcome=finished", texts: ["Per Day"], selectors: [...selectors, ROLES] },
    ]);
    expect(typed!.hash).toBe("#/runs?q=Checkout");
    expect(counts(typed!)).toEqual([3, 3, 3]);
    expect(counts(chosen!)).toEqual([2, 2, 2]);
    expect(chosen!.found[ROLES]!.map((text) => text.replace(/\d+$/, "").trim())).toContain("reviewer");
  });

  test("where the filters leave nothing, both tables say so and name every filter and the search", () => {
    const [none] = render([{ hash: "#/runs?role=reviewer&outcome=stopped&q=checkout", texts: ["No sessions match these filters", "No agent runs match these filters"] }]);
    expect(none!.text.split("Filters in force: Role: reviewer, Outcome: Stopped, search “checkout”.")).toHaveLength(4);
  });
});

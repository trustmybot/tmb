// The Hosts section over `tmb dashboard`: GET /api/insights/hosts groups the runs of each role by host,
// counts a checked task under the host of the worker run its first check run judged, and follows the
// period and the filters; and the section shows each host by name, a run with none as No host.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type InsightHosts } from "../../../src/dashboard/record/index.ts";
import { type Actor, openProjectStore, projectDbPath } from "../../../src/engine/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { gitRepo } from "../../lib/project.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const CHECKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const HOUR_MS = 3_600_000;
const NOW = Date.now();
const hoursAgo = (hours: number) => new Date(NOW - hours * HOUR_MS).toISOString();
const CLAUDE_TASKS = 10;

let scratch: string;
let dashboard: RunningDashboard;
const hostless: string[] = [];

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-hosts-")));
  gitRepo(scratch, { "README.md": "hosts\n" });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    const issueId = store.createIssue(PLANNER, { title: "Charts" });
    const task = () => store.appendTask(PLANNER, { issueId, title: "Task", state: "in_progress", kind: "code" });
    const run = (host: string | null, role: string, taskId: string, hours: number, output: number | null, model = "opus") => {
      const actor: Actor = { kind: "agent", role, host: host ?? "claude-code" };
      const id = store.appendRun(actor, { role, startedAt: hoursAgo(hours), taskId });
      const cost = output === null ? null : [{ model, inputTokens: 1, outputTokens: output, cacheReadTokens: 0, cacheWriteTokens: 0 }];
      store.endRun(actor, id, { endedAt: hoursAgo(hours - 1), outcome: "finished", model, cost, usage: { usageSource: "transcript", toolCalls: 1 } });
      if (host === null) hostless.push(id);
    };
    const check = (taskId: string, hours: number, result: string | null) => {
      const id = store.appendCheckRun(CHECKER, { taskId, commitSha: COMMIT, startedAt: hoursAgo(hours) });
      if (result !== null) store.endCheckRun(CHECKER, id, { result, commands: [{ command: "bun test", status: result, exitCode: result === "passed" ? 0 : 1, outputTail: "" }] });
    };
    for (let i = 0; i < CLAUDE_TASKS; i++) {
      const id = task();
      run("claude-code", "worker", id, 30, 1000 * (i + 1));
      check(id, 29.5, i < 8 ? "passed" : "failed");
      check(id, 28, "passed");
    }
    // Built on codex, checked, then reworked on claude-code: its first check run judged the codex run.
    const moved = task();
    run("codex", "worker", moved, 30, 300, "gpt-6");
    check(moved, 29.5, "failed");
    run("claude-code", "reviewer", moved, 29, 50);
    run("claude-code", "worker", moved, 28, null);
    check(moved, 27.5, "passed");
    const unnamed = task();
    run(null, "worker", unnamed, 30, 70);
    check(unnamed, 29.5, null);
    check(task(), 29.5, "passed");
    const old = task();
    run("antigravity", "worker", old, 40 * 24, 5);
    check(old, 40 * 24 - 0.5, "passed");
  } finally {
    store.close();
  }
  // tmb records a host on every run it starts, so a run without one is written past it.
  const db = new Database(projectDbPath(scratch));
  for (const id of hostless) db.run("UPDATE runs SET host = NULL WHERE id = ?", [id]);
  db.close();
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

async function read(query = ""): Promise<InsightHosts> {
  const res = await fetch(new URL(`api/insights/hosts${query}`, dashboard.url));
  expect(res.status).toBe(200);
  return (await res.json()) as InsightHosts;
}

const runsOf = (mix: InsightHosts) => mix.roles.flatMap(({ role, hosts }) => hosts.map(({ host, runs }) => [role, host, runs]));

describe("the read", () => {
  test("each role's runs by host with their share, tokens and time, a run with no host as null, last in slot", async () => {
    const mix = await read();
    expect(runsOf(mix)).toEqual([["reviewer", "claude-code", 1], ["worker", "claude-code", 11], ["worker", "codex", 1], ["worker", null, 1]]);
    expect(mix).toMatchObject({ minSample: 10, runs: 14, notMeasured: 1, notEnded: 0 });
    const [claude, codex, none] = mix.roles[1]!.hosts;
    expect(claude).toMatchObject({ slot: 1, share: 11 / 13, outputTokens: { count: 10, notMeasured: 1, median: 5000, q1: 3000, q3: 8000 }, durationMs: { count: 11, median: HOUR_MS } });
    expect(codex).toMatchObject({ slot: 2, outputTokens: { count: 1, q1: null, q3: null, values: [300] } });
    expect(none!.slot).toBe(3);
  });

  test("a task counts once, under the host its first check run judged; one not checked and one with no worker run are told apart", async () => {
    const mix = await read();
    expect(mix.firstChecks).toMatchObject([{ host: "claude-code", passed: 8, tasks: 10, interval: { low: expect.closeTo(0.49, 2), high: expect.closeTo(0.943, 2) } }, { host: "codex", passed: 0, tasks: 1 }]);
    expect(mix).toMatchObject({ notChecked: 1, withoutWorker: 1 });
  });

  test("the period and the model narrow it, the role leaves the pass rate alone, and the slots stay", async () => {
    expect(runsOf(await read("?days=90"))).toContainEqual(["worker", "antigravity", 1]);
    const codex = await read("?model=gpt-6");
    expect(runsOf(codex)).toEqual([["worker", "codex", 1]]);
    expect(codex.roles[0]!.hosts[0]!.slot).toBe(2);
    expect(codex.firstChecks.map(({ host }) => host)).toEqual(["codex"]);
    const reviews = await read("?role=reviewer");
    expect(runsOf(reviews)).toEqual([["reviewer", "claude-code", 1]]);
    expect(reviews.firstChecks).toEqual((await read()).firstChecks);
    expect((await fetch(new URL("api/insights/hosts?days=5", dashboard.url))).status).toBe(400);
  });
});

function render(steps: RenderStep[]): RenderedStep[] {
  const result = spawnSync(process.execPath, [`--config=${path.join(REPO_ROOT, "bunfig.toml")}`, path.join(import.meta.dir, "render-page.ts"), dashboard.url, JSON.stringify(steps), "[]"], { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000 });
  if (result.status !== 0) throw new Error(`the page did not render: ${result.stderr}`);
  return JSON.parse(result.stdout) as RenderedStep[];
}

test("the section: each host by name in shares, spreads and pass rates, with the filter a card cannot apply named", () => {
  const TILES = '[data-insights-card="host-pass-rate"] [data-rate-tile]';
  const IGNORED = "[data-filters-ignored]";
  const [all, reviewers] = render([
    { hash: "#/insights/hosts", texts: ["worker: 13 runs", "8 of 10 tasks passed their first check run", "Run time by host"], selectors: [TILES, IGNORED] },
    { hash: "#/insights/hosts?role=reviewer", texts: ["reviewer: 1 run", "8 of 10 tasks"], selectors: [IGNORED] },
  ]);
  expect(all!.found[TILES]).toHaveLength(2);
  expect(all!.found[TILES]![1]).toContain("0 of 1 tasks passed their first check run, too few to compare");
  expect(all!.found[IGNORED]).toEqual([]);
  expect(all!.text).toContain("1 task not measured; 1 task with no worker run left out");
  const labels = all!.labels.join("\n");
  for (const words of ["claude-code: 11 of 13 runs, 85%", "No host: 1 run", "claude-code: median 5,000", "codex: too few to compare, each a point: 300, on 1 measured run"]) expect(labels).toContain(words);
  expect(reviewers!.found[IGNORED]).toEqual(["The role filter does not apply here: a task counts by its worker run."]);
});

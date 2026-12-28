// The Insights page's Quality section, run as `tmb dashboard` over a workspace of two repos: the
// first-time pass rate with a worktree setup failure apart from a failure of the work, the check
// commands that fail most, the most expensive tasks, stopped runs and gate refusals, each with the
// count it rests on, under a period, a repo and the run filters, and said in words on the page.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, openProjectStore, type StopCause, writeSetting } from "../../../src/engine/index.ts";
import type { InsightQuality } from "../../../src/dashboard/web/api/index.ts";
import { bareModelName, MODEL_PREFIXES, UNKNOWN_GROUP } from "../../../src/engine/record/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { gitRepo } from "../../lib/project.ts";
import { writeGateDecision } from "../../lib/record-rows.ts";
import { unpriced } from "../../unit/dashboard/usage-amounts.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";
import { readApi } from "./api-fixtures.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const PASSING_TASKS = 8;
const TYPECHECK = "bun run typecheck";
const TESTS = "bun test";

const dayBack = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY_MS).toISOString().slice(0, 10);
const at = (daysAgo: number, time = "12:00") => `${dayBack(daysAgo)}T${time}:00.000Z`;
const cost = (output: number) => [{ model: "opus", inputTokens: 1, outputTokens: output, cacheReadTokens: 0, cacheWriteTokens: 0 }];
const push = (repo?: string) => JSON.stringify({ type: "before-push", raisedBy: "git", remote: "origin", ...(repo === undefined ? {} : { repo }) });

let scratch: string;
let dashboard: RunningDashboard;
const ids = {} as { cheap: string; dear: string; unmeasured: string; shopStopped: string; lintStopped: string };

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-insights-quality-")));
  for (const repo of ["shop", "lint"]) gitRepo(path.join(scratch, repo), { "README.md": `${repo}\n` });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    writeSetting(store, HUMAN, "repos", { shop: { base_branch: "main" }, lint: { base_branch: "main" } });
    const issueOf = Object.fromEntries(["shop", "lint"].map((repo) => [repo, store.createIssue(PLANNER, { title: repo, repoId: store.registerRepo(HUMAN, repo) })]));
    const task = (title: string, repo = "shop") => store.appendTask(PLANNER, { issueId: issueOf[repo]!, title, state: "in_progress", kind: "code", repo, baseCommit: COMMIT });
    const check = (taskId: string, startedAt: string, end: { result: string; commands: Array<[command: string, status: string, output?: string]> } | null) => {
      const id = store.appendCheckRun(WORKER, { taskId, commitSha: COMMIT, startedAt });
      if (end !== null) store.endCheckRun(WORKER, id, { result: end.result, commands: end.commands.map(([command, status, outputTail = ""]) => ({ command, status, exitCode: status === "passed" ? 0 : 1, outputTail })) });
    };
    const passes = { result: "passed", commands: [[TYPECHECK, "passed", "a passed command that prints: command not found"], [TESTS, "passed"]] } as { result: string; commands: Array<[string, string, string?]> };
    const fails = (command: string, output: string) => ({ result: "failed", commands: [[command, "failed", output], ["bun run lint", "not_run"]] as Array<[string, string, string?]> });

    for (let i = 0; i < PASSING_TASKS; i++) check(task(`Passes ${i}`), at(2), passes);
    const noTsc = task("No tsc in the worktree");
    // Written after its rerun, so the first is by start time and not by the order written.
    check(noTsc, at(1), passes);
    check(noTsc, at(2), fails(TYPECHECK, '/bin/bash: tsc: command not found\nerror: script "typecheck" exited with code 127\n'));
    check(task("No packages in the worktree"), at(2), fails(TYPECHECK, "a.ts(3,90): error TS2307: Cannot find module '@visx/scale' or its corresponding type declarations."));
    const wrong = task("Wrong code");
    check(wrong, at(2), fails(TESTS, "expect(received).toBe(expected)\n 1 fail"));
    check(wrong, at(1), fails(TESTS, " 1 fail"));
    check(task("Imports a file it never wrote"), at(2), fails(TYPECHECK, "a.ts(1,1): error TS2307: Cannot find module './missing.ts'"));
    // Its first check run is out of the 7 days, so only that earlier period counts it.
    const early = task("Checked long ago");
    check(early, at(20), passes);
    check(early, at(1), fails(TESTS, " 1 fail"));
    check(task("Check still running"), at(1), null);
    check(task("Lint task", "lint"), at(2), fails("ruff check", "E501 line too long"));

    const run = (actor: Actor, taskId: string | undefined, output: number | null, end: { outcome?: string; stopCause?: StopCause; minutes?: number; model?: string; requestedModel?: string; startedAt?: string } = {}) => {
      const startedAt = end.startedAt ?? at(2);
      const id = store.appendRun(actor, { role: (actor as { role: string }).role, startedAt, ...(taskId === undefined ? {} : { taskId }), ...(end.requestedModel === undefined ? {} : { requestedModel: end.requestedModel }) });
      store.endRun(actor, id, {
        endedAt: new Date(Date.parse(startedAt) + (end.minutes ?? 1) * MINUTE_MS).toISOString(),
        outcome: end.outcome ?? "finished",
        ...(end.stopCause === undefined ? {} : { stopCause: end.stopCause }),
        ...(end.model === undefined ? {} : { model: end.model }),
        cost: output === null ? null : cost(output),
        usage: { usageSource: output === null ? "not_measured" : "transcript", toolCalls: 1 },
      });
      return id;
    };
    ids.cheap = task("Cheap task");
    ids.dear = task("Dear task");
    ids.unmeasured = task("Task with no measured run");
    run(WORKER, ids.cheap, 100, { model: "opus" });
    run(WORKER, ids.dear, 3000, { model: "opus" });
    run(REVIEWER, ids.dear, 500, { model: "sonnet" });
    ids.shopStopped = run(WORKER, ids.dear, null, { outcome: "stopped", stopCause: "max_turns", minutes: 5, model: "opus", startedAt: at(1) });
    run(WORKER, ids.unmeasured, null);
    ids.lintStopped = run(REVIEWER, undefined, 9000, { outcome: "stopped", requestedModel: "sonnet", startedAt: at(3) });

    const verdict = (value: string) => store.backdated(at(2), () => store.appendReview(REVIEWER, { taskId: ids.dear, commitSha: COMMIT, verdict: value, carriedFrom: null }));
    for (const value of ["fail", "pass", "pass"]) verdict(value);

    const decide = (daysAgo: number, event: string, decision: "allow" | "deny", reason: string, runId?: string) => store.backdated(at(daysAgo), () => writeGateDecision(store, WORKER, { event, decision, reason, runId: runId ?? null }));
    decide(3, push("shop"), "deny", "the push brings a commit no review passed:\n  abc one");
    decide(2, push("shop"), "deny", "the push brings a commit no review passed:\n  def two");
    decide(1, JSON.stringify({ type: "before-agent-start", role: "worker" }), "deny", "the start prompt names no task");
    decide(1, "PreToolUse", "deny", "outside the worktree", ids.shopStopped);
    decide(1, push("lint"), "allow", "fine");
    decide(20, push("lint"), "deny", "out of the 7 days");
  } finally {
    store.close();
  }
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

async function quality(params = "days=7"): Promise<InsightQuality> {
  return readApi<InsightQuality>(new URL(`api/insights/quality?${params}`, dashboard.url));
}

describe("the quality read", () => {
  test("a task counts once, by its first check run, with a setup failure apart from a failure of the work", async () => {
    expect((await quality()).firstChecks).toEqual({ tasks: 13, passed: PASSING_TASKS, failedWork: 3, failedSetup: 2, notMeasured: 1 });
  });

  test("the period and the repo narrow the first check runs", async () => {
    expect((await quality(`from=${dayBack(20)}&to=${dayBack(20)}`)).firstChecks).toEqual({ tasks: 1, passed: 1, failedWork: 0, failedSetup: 0, notMeasured: 0 });
    expect((await quality("days=7&repo=lint")).firstChecks).toEqual({ tasks: 1, passed: 0, failedWork: 1, failedSetup: 0, notMeasured: 0 });
  });

  test("check commands rank by failures, each with how often it ran; one not run is counted apart", async () => {
    const { failingChecks } = await quality();
    expect(failingChecks).toEqual({
      commands: {
        rows: [
          { command: TYPECHECK, runs: 12, failed: 3, failRate: 0.25 },
          { command: TESTS, runs: 12, failed: 3, failRate: 0.25 },
          { command: "ruff check", runs: 1, failed: 1, failRate: 1 },
        ],
        more: 0,
      },
      runs: 25,
      failed: 7,
      notRun: 7,
    });
    expect((await quality("days=7&repo=lint")).failingChecks.commands.rows).toEqual([{ command: "ruff check", runs: 1, failed: 1, failRate: 1 }]);
  });

  test("tasks rank by their runs' output tokens; a task with no measured run is left out, never zero", async () => {
    const { expensiveTasks } = await quality();
    expect(expensiveTasks).toEqual({
      amount: unpriced(5),
      byAmount: { rows: [], more: 0 },
      tasks: {
        rows: [
          { id: ids.dear, title: "Dear task", outputTokens: 3500, runs: 3, notMeasured: 1, amount: unpriced(3) },
          { id: ids.cheap, title: "Cheap task", outputTokens: 100, runs: 1, notMeasured: 0, amount: unpriced(1) },
        ],
        more: 0,
      },
      measuredTasks: 2,
      notMeasured: 2,
      withoutTask: 1,
    });
    expect((await quality("days=7&role=reviewer")).expensiveTasks.tasks.rows).toEqual([{ id: ids.dear, title: "Dear task", outputTokens: 500, runs: 1, notMeasured: 0, amount: unpriced(1) }]);
    expect((await quality("days=7&repo=lint")).expensiveTasks.tasks.rows).toEqual([]);
  });

  test("stopped runs come newest first with their cause, or none when none was recorded, and follow the filters", async () => {
    const { stoppedRuns } = await quality();
    expect(stoppedRuns).toMatchObject({ stopped: 2, ended: 6, notMeasured: 0, runs: { more: 0 } });
    expect(stoppedRuns.runs.rows).toEqual([
      { runId: ids.shopStopped, taskId: ids.dear, taskTitle: "Dear task", role: "worker", model: "opus", requestedModel: null, startedAt: at(1), durationMs: 5 * MINUTE_MS, stopCause: "max_turns" },
      { runId: ids.lintStopped, taskId: null, taskTitle: null, role: "reviewer", model: null, requestedModel: "sonnet", startedAt: at(3), durationMs: MINUTE_MS, stopCause: null },
    ]);
    expect((await quality("days=7&model=opus")).stoppedRuns.runs.rows.map((r) => r.runId)).toEqual([ids.shopStopped]);
    expect((await quality("days=7&repo=shop")).stoppedRuns.runs.rows.map((r) => r.runId)).toEqual([ids.shopStopped]);
  });

  test("gate refusals come newest first, each with its gate, the reason's first line and the task of its run", async () => {
    const { gateRefusals } = await quality();
    expect(gateRefusals).toMatchObject({ refused: 4, decisions: 5, notMeasured: 0, withoutRepo: 0 });
    expect(gateRefusals.refusals.more).toBe(0);
    expect(gateRefusals.refusals.rows.map((r) => r.at)).toEqual([at(1), at(1), at(2), at(3)]);
    expect(gateRefusals.refusals.rows.map((r) => [r.gate, r.reason, r.task])).toEqual([
      ["PreToolUse", "outside the worktree", { id: ids.dear, title: "Dear task" }],
      ["before-agent-start", "the start prompt names no task", null],
      ["before-push", "the push brings a commit no review passed:", null],
      ["before-push", "the push brings a commit no review passed:", null],
    ]);
  });

  test("a repo keeps the refusals its runs met or its pushes name, and counts those that name no repo", async () => {
    const shop = (await quality("days=7&repo=shop")).gateRefusals;
    expect(shop).toMatchObject({ refused: 3, decisions: 3, withoutRepo: 1 });
    expect(shop.refusals.rows.map((r) => r.gate)).toEqual(["PreToolUse", "before-push", "before-push"]);
    expect((await quality("days=7&repo=lint")).gateRefusals).toMatchObject({ refused: 0, decisions: 1, withoutRepo: 1 });
  });
});

describe("the page", () => {
  const render = (steps: RenderStep[]): RenderedStep[] => {
    const script = path.join(import.meta.dir, "render-page.ts");
    const result = spawnSync(process.execPath, [`--config=${path.join(REPO_ROOT, "bunfig.toml")}`, script, dashboard.url, JSON.stringify(steps)], { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000, env: { ...process.env, TZ: "UTC" } });
    if (result.status !== 0) throw new Error(`the page did not render: ${result.stderr}`);
    return JSON.parse(result.stdout) as RenderedStep[];
  };
  const WORK_MIX = '[data-insights-section="work-mix"]';
  const SECTION = '[data-insights-section="quality"]';

  test("Quality says every count in words, with links and too few to compare, and Work mix the most expensive tasks", () => {
    const [page, workMix] = render([
      { hash: "#/insights/quality?days=7", texts: ["First-time pass rate", "Gate refusals"], selectors: [SECTION, "[data-segment]", "[data-stopped-runs]"] },
      { hash: "#/insights/work-mix?days=7", texts: ["Most expensive tasks"], selectors: [WORK_MIX] },
    ]);
    expect(page!.found["[data-segment]"]).toEqual(expect.arrayContaining(["passed first time8 tasks (62%)", "failed on the work3 tasks (23%)", "failed on setup2 tasks (15%)"]));
    const text = page!.found[SECTION]![0]!;
    for (const words of [
      "8 of 13 tasks passed their first check run",
      "On 13 tasks with a check run",
      "1 task not measured",
      "On 3 reviews, too few to compare",
      "on 12 command runs",
      "on 1 command run, too few to compare",
      "On 2 stopped runs of 6 ended runs, too few to compare",
      "On 4 refusals, too few to compare, of 5 gate decisions",
    ]) {
      expect(text).toContain(words);
    }
    for (const words of ["On 2 tasks with measured runs, too few to compare", "3 runs; 1 run not measured"]) expect(workMix!.found[WORK_MIX]![0]).toContain(words);
    expect(page!.found["[data-stopped-runs]"]![0]).toContain("worker · opus · started");
    expect(page!.found["[data-stopped-runs]"]![0]).toContain("5 min · max turns");
    expect(page!.found["[data-stopped-runs]"]![0]).toContain("reviewer · sonnet · started");
    expect(page!.found["[data-stopped-runs]"]![0]).toContain("cause not recorded");
  });

  test("the cards that cannot apply a run filter say so, and a repo with nothing measured draws no zero", () => {
    const [filtered, lint, lintMix] = render([
      { hash: "#/insights/quality?days=7&role=reviewer", texts: ["Gate refusals", "a gate decision can name no agent run"], selectors: [SECTION] },
      { hash: "#/insights/quality?days=7&repo=lint", texts: ["Gate refusals", "The gate refused nothing"], selectors: [SECTION, `${SECTION} [data-card-state="empty"]`] },
      { hash: "#/insights/work-mix?days=7&repo=lint", texts: ["Most expensive tasks"], selectors: [`${WORK_MIX} [data-card-state="empty"]`] },
    ]);
    expect(filtered!.found[SECTION]![0]).toContain("a check run names no agent run");
    const empty = [...lint!.found[`${SECTION} [data-card-state="empty"]`]!, ...lintMix!.found[`${WORK_MIX} [data-card-state="empty"]`]!];
    for (const title of ["Reviews passed", "Most expensive tasks", "Stopped runs"]) expect(empty.find((card) => card.startsWith(title))).toContain("No data in the last 7 days");
    expect(empty.find((card) => card.startsWith("Gate refusals"))).toContain("1 refusal that names no repo left out");
  });
});

test("the pages compare a run's two models by the engine's own families and bare names", async () => {
  // A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
  const web = (await import(path.join(REPO_ROOT, "src", "dashboard", "web", "shared", "modelNames.ts"))) as { FAMILY_PREFIXES: unknown; bareModelName(model: string): string };
  expect(web.FAMILY_PREFIXES).toEqual(MODEL_PREFIXES.filter(({ family }) => family !== UNKNOWN_GROUP).map(({ family, prefixes }) => ({ family, prefixes })));
  for (const name of ["opus[1m]", "claude-opus-5-6", "anthropic/claude-opus-5-6", "us.anthropic.claude-sonnet-5", "openrouter/openai/gpt-oss:20b", "[x]y"]) expect(web.bareModelName(name)).toBe(bareModelName(name));
});

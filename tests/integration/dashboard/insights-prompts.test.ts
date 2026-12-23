// The Prompts tab and the rework of the Quality tab over `tmb dashboard`: GET /api/insights/prompts
// groups each role's runs by tmb version, counts a task and a reviewed branch once under the version
// that began it, and follows the period and every filter; GET /api/insights/quality rates tasks and
// feature branches apart; and both tabs draw them with their intervals in words.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { InsightPrompts, InsightQuality } from "../../../src/dashboard/record/index.ts";
import { type Actor, openProjectStore, projectDbPath } from "../../../src/engine/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { gitRepo } from "../../lib/project.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const OLD = "0.1.0-dev.98.gh1";
const NEW = "0.1.0-dev.398.gh651";
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const NOW = Date.now();
const ago = (days: number, minutes = 0) => new Date(NOW - days * DAY_MS + minutes * MINUTE_MS).toISOString();
const PER_VERSION = 12;

let scratch: string;
let dashboard: RunningDashboard;
const ids = {} as { reworked: string; branch: string };

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-prompts-")));
  gitRepo(scratch, { "README.md": "prompts\n" });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  const versionOf = new Map<string, string | null>();
  try {
    const task = (title: string, featureId?: string) =>
      store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title }), title, state: "in_progress", kind: "code", baseCommit: COMMIT, ...(featureId === undefined ? {} : { featureId }) });
    const run = (version: string | null, days: number, of: { taskId?: string; featureId?: string; output: number; minutes: number; role?: "worker" | "reviewer"; host?: string; effort?: string }) => {
      const actor: Actor = { kind: "agent", role: of.role ?? "worker", host: of.host ?? "claude-code" } as Actor;
      const { taskId, featureId, effort } = of;
      const id = store.appendRun(actor, { role: of.role ?? "worker", startedAt: ago(days), ...(taskId ? { taskId } : {}), ...(featureId ? { featureId } : {}), ...(effort ? { effort } : {}) });
      store.endRun(actor, id, { endedAt: ago(days, of.minutes), outcome: "finished", model: of.host === "codex" ? "gpt-6" : "opus", cost: [{ model: "opus", inputTokens: 1, outputTokens: of.output, cacheReadTokens: 0, cacheWriteTokens: 0 }], usage: { usageSource: "transcript", toolCalls: 1 } });
      versionOf.set(id, version);
    };
    const check = (taskId: string, days: number, result: "passed" | "failed", minutes = 0) => store.endCheckRun(WORKER, store.appendCheckRun(WORKER, { taskId, commitSha: COMMIT, startedAt: ago(days, minutes) }), { result, commands: [{ command: "bun test", status: result, exitCode: result === "passed" ? 0 : 1, outputTail: "" }] });

    // The old version passes no first check and uses 1,000 tokens in 30 minutes; the new one passes all, on 100 tokens in 5.
    for (let i = 0; i < PER_VERSION; i++) {
      const before = task(`Old ${i}`);
      run(OLD, 8, { taskId: before, output: 1000 + i, minutes: 30 });
      check(before, 8, "failed");
      check(before, 8, "passed", 1);
      const after = task(`New ${i}`);
      run(NEW, 3, { taskId: after, output: 100 + i, minutes: 5, host: i === 0 ? "codex" : "claude-code", ...(i < 2 ? { effort: "high" } : {}) });
      check(after, 3, "passed");
      if (i === 0) {
        // Begun on the new version and reworked on a later one, which its first check does not count for.
        ids.reworked = after;
        store.backdated(ago(2), () => store.updateTask(PLANNER, after, { state: "done", move: { cause: "checks_passed", causeRef: null } }));
        store.backdated(ago(2, 1), () => store.updateTask(PLANNER, after, { state: "in_progress", move: { cause: "reopened", causeRef: after, note: "more" } }));
        run("nightly", 2, { taskId: after, output: 5, minutes: 1 });
      }
    }
    const pr = task("Own pull request");
    run(null, 3, { taskId: pr, output: 7, minutes: 1 });
    check(pr, 3, "passed");
    store.backdated(ago(3, 2), () => store.updateTask(PLANNER, pr, { state: "in_review", prUrl: "https://github.com/acme/shop/pull/1", prHeadCommit: COMMIT, move: { cause: "checks_passed", causeRef: null } }));
    store.backdated(ago(3, 3), () => store.updateTask(PLANNER, pr, { state: "in_progress", move: { cause: "pull_request_fix", causeRef: null, note: "CI failed" } }));

    // One branch failed its first review and its checks on the remote; the other passed both.
    const branch = (name: string, verdicts: string[], n: number, remote: string) => {
      const id = store.createFeature(PLANNER, { name, baseBranch: "main", baseCommit: COMMIT });
      run(NEW, 3, { taskId: task(`Work on ${name}`, id), output: 105, minutes: 5 });
      for (const [i, verdict] of verdicts.entries()) store.backdated(ago(3, 10 + i), () => store.appendReview(REVIEWER, { featureId: id, commitSha: COMMIT, verdict }));
      run(NEW, 3, { featureId: id, output: 50, minutes: 2, role: "reviewer" });
      const url = `https://github.com/acme/shop/pull/${n}`;
      store.backdated(ago(2), () => store.updateFeature(PLANNER, id, { state: "pr_open", prUrl: url, prHeadCommit: COMMIT }));
      store.mirror.updateMirrored(SYNCER, "pull_request", String(store.mirror.pullRequestAt(url)!.id), { checks: remote, remote_id: `PR_${n}` });
      return id;
    };
    ids.branch = branch("feat/hard", ["fail", "fail", "pass"], 2, "failure");
    branch("feat/easy", ["pass"], 3, "success");
  } finally {
    store.close();
  }
  // tmb records its own version on each run, so older ones are written past it.
  const db = new Database(projectDbPath(scratch));
  for (const [id, version] of versionOf) db.run("UPDATE runs SET tmb_version = ? WHERE id = ?", [version, id]);
  db.close();
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

async function read<T>(route: string): Promise<T> {
  const res = await fetch(new URL(`api/insights/${route}`, dashboard.url));
  expect(res.status).toBe(200);
  return (await res.json()) as T;
}

const versionsOf = (answer: InsightPrompts, role = "worker") => answer.roles.find((held) => held.role === role)?.versions ?? [];

describe("the prompts read", () => {
  test("each role's versions in order, with every measure, its count, its interval and its change from the version before", async () => {
    const answer = await read<InsightPrompts>("prompts");
    expect(answer).toMatchObject({ minSample: 10, historyFrom: ago(8).slice(0, 10), hosts: 2, models: 2 });
    const [old, latest, nightly, none] = versionsOf(answer);
    expect([old, latest, nightly, none].map((held) => [held!.version, held!.runs])).toEqual([[OLD, 12], [NEW, 14], ["nightly", 1], [null, 1]]);
    expect(old).toMatchObject({ firstPassRate: { value: 0, basis: 12, change: null }, outputTokens: { value: 1005 }, durationMs: { value: 30 * MINUTE_MS } });
    expect(latest).toMatchObject({
      firstPassRate: { value: 1, basis: 12, interval: { high: 1 }, change: { kind: "change", amount: 100, direction: "up", word: "better" } },
      outputTokens: { basis: 14, change: { kind: "change", direction: "down", word: "fewer" } },
      durationMs: { value: 5 * MINUTE_MS, change: { direction: "down", word: "better" } },
      reviews: { value: 2, basis: 2, change: { kind: "too_few" } },
    });
  });

  test("work counts under the version that began it, once per role", async () => {
    const answer = await read<InsightPrompts>("prompts");
    expect(versionsOf(answer).find((held) => held.version === "nightly")!.firstPassRate.basis).toBe(0);
    expect(versionsOf(answer, "reviewer")).toMatchObject([{ version: NEW, runs: 2, reviews: { value: 2, basis: 2 }, firstPassRate: { value: null, basis: 0 } }]);
  });

  test("the period and the role, model and effort filters each narrow it", async () => {
    const runsOf = async (query: string) => (await read<InsightPrompts>(`prompts?${query}`)).runs;
    expect(await runsOf("days=30")).toBe(30);
    expect(versionsOf(await read<InsightPrompts>("prompts?days=7")).map((held) => held.version)).toEqual([NEW, "nightly", null]);
    expect((await read<InsightPrompts>("prompts?role=reviewer")).roles.map((held) => held.role)).toEqual(["reviewer"]);
    expect(await runsOf("model=gpt-6")).toBe(1);
    expect(await runsOf("effort=high")).toBe(2);
    expect(await runsOf("effort=~none")).toBe(28);
  });

  test("a reload shows the same intervals", async () => {
    expect(await read<InsightPrompts>("prompts")).toEqual(await read<InsightPrompts>("prompts"));
  });
});

describe("the rework of the quality read", () => {
  test("tasks and feature branches apart, and no failed remote check inferred from a pull request's result or a fix of it", async () => {
    const { rework, remoteFailures, intervals, firstChecks } = await read<InsightQuality>("quality");
    expect(rework.tasks).toMatchObject({ passedFirst: { count: 13, total: 25 }, reopened: { count: 2, total: 25 } });
    expect(remoteFailures).toMatchObject({ passedReview: { count: 0, total: 0, interval: null }, endings: [], tasks: { failedAfter: { count: 0 } } });
    expect(rework.branches).toMatchObject({ passedFirst: { count: 1, total: 2 }, reopened: { count: 0, total: 2 } });
    expect(rework.tasks.passedFirst.interval).toEqual(intervals.firstChecks);
    expect(rework.tasks.passedFirst.count).toBe(firstChecks.passed);
    expect(rework).toMatchObject({ causes: [{ cause: "pull_request_fix", count: 1 }, { cause: "reopened", count: 1 }], tasksReopened: 2 });
  });

  test("the period places a task by its first check run; the rework ignores the filters, the runs per task follow them", async () => {
    expect((await read<InsightQuality>("quality?days=7")).rework.tasks.passedFirst).toMatchObject({ count: 13, total: 13 });
    const high = await read<InsightQuality>("quality?effort=high");
    expect(high.rework.tasks.passedFirst.total).toBe(25);
    expect(high.taskRuns.tasks).toHaveLength(2);
    expect((await read<InsightQuality>("quality?model=gpt-6")).taskRuns.tasks.map((task) => task.id)).toEqual([ids.reworked]);
    expect((await read<InsightQuality>("quality?role=reviewer")).taskRuns.tasks).toEqual([]);
  });

  test("each task's runs, tokens and outcome", async () => {
    const { tasks, notMeasured } = (await read<InsightQuality>("quality")).taskRuns;
    expect(notMeasured).toBe(0);
    expect(tasks.find((task) => task.id === ids.reworked)).toMatchObject({ runs: 2, outputTokens: 105, outcome: "reworked" });
    expect(tasks.filter((task) => task.outcome === "not_checked").map((task) => task.title).sort()).toEqual(["Work on feat/easy", "Work on feat/hard"]);
  });
});

function render(steps: RenderStep[]): RenderedStep[] {
  const result = spawnSync(process.execPath, [`--config=${path.join(REPO_ROOT, "bunfig.toml")}`, path.join(import.meta.dir, "render-page.ts"), dashboard.url, JSON.stringify(steps), "[]"], { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000 });
  if (result.status !== 0) throw new Error(`the page did not render: ${result.stderr}`);
  return JSON.parse(result.stdout) as RenderedStep[];
}

test("both tabs draw them: a panel per measure and role with the change in words, the rate strips, the causes and the tasks as shapes", () => {
  const VERDICTS = '[data-insights-card="prompt-pass-rate"] [data-verdict]';
  const JOINS = "[data-join]";
  const STRIPS = "[data-rate-strip] h4";
  const [prompts, quality] = render([
    { hash: "#/insights/prompts", texts: ["The history starts on", "against 0.1.0-dev.98.gh1"], selectors: ["[data-prompt-role]", VERDICTS, JOINS] },
    { hash: "#/insights/quality?role=worker", texts: ["fix for its open pull request", "Runs and tokens per task"], selectors: [STRIPS] },
  ]);
  expect(prompts!.found["[data-prompt-role]"]).toHaveLength(7);
  expect(prompts!.found[VERDICTS]).toEqual([`${NEW} against ${OLD}: up 100 pp, better.`]);
  expect(prompts!.found[JOINS] ?? []).toEqual([]);
  expect(prompts!.text).toContain("Host and model changed over the same time");
  expect(prompts!.labels.join("\n")).toContain("reviews until first pass 2, 95% interval 1 to 3, on 2 reviewed branches and tasks, too few to compare, of 14 runs; against the version before: too few to compare");
  expect(quality!.found[STRIPS]).toEqual(["Tasks", "Feature branches"]);
  expect(quality!.text).toContain("13 of 25 tasks · 95% interval 33% to 70%");
  expect(quality!.text).toContain("a task or a feature branch has no one role, model or effort");
  expect(quality!.labels.join("\n")).toContain("New 0: 2 runs, 105 output tokens, failed its first check or was reopened");
});

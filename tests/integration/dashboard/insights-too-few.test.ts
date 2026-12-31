// Every figure on the Insights page over a record with too few rows for any comparison, run as
// `tmb dashboard`: each card with data says "too few to compare", whatever it counts, and the
// failed remote checks list the pull request our own review had passed.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { COMPARE_CARDS, INSIGHT_SECTIONS, TOKEN_KIND_CARDS } from "../../../src/dashboard/web/views/insights/sections.ts";
import { type Actor, openProjectStore, projectDbPath } from "../../../src/engine/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { writeGateDecision } from "../../lib/record-rows.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";
import type { InsightTaskTokens } from "../../../src/dashboard/web/api/index.ts";
import { readApi, renderSteps } from "./api-fixtures.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "claude-code" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const PR = "https://github.com/o/r/pull/12";
const NOW = Date.now();
const dayBack = (days: number) => new Date(NOW - days * 86_400_000).toISOString().slice(0, 10);
const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

let scratch: string;
let dashboard: RunningDashboard;

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-insights-too-few-")));
  gitRepo(scratch, { "README.md": "few\n" });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    const featureId = store.backdated(hoursAgo(90), () => store.createFeature(PLANNER, { name: "feat/charts", baseBranch: "main", baseCommit: COMMIT }));
    const issueOf = (title: string) => store.backdated(hoursAgo(95), () => store.createIssue(HUMAN, { title, labels: ["area/engine", "type/bug"], milestone: "v1" }));
    const run = (actor: Actor, taskId: string, hours: number, outcome = "finished") => {
      const id = store.appendRun(actor, { role: (actor as { role: string }).role, taskId, startedAt: hoursAgo(hours) });
      store.endRun(actor, id, {
        endedAt: hoursAgo(hours - 1),
        outcome,
        ...(outcome === "stopped" ? { stopCause: "max_turns" } : {}),
        model: "claude-opus-5",
        cost: [{ model: "claude-opus-5", inputTokens: 100, outputTokens: 100, cacheReadTokens: 800, cacheWriteTokens: 1 }],
        usage: { usageSource: "transcript", toolCalls: 3 },
      });
      return id;
    };
    const review = (of: { taskId: string } | { featureId: string }, verdict: string, hours: number, runId: string) =>
      store.backdated(hoursAgo(hours), () => store.appendReview(REVIEWER, { ...of, commitSha: COMMIT, verdict, runId, findings: verdict === "fail" ? [{ text: "a defect", blocking: true }] : [] }));
    for (const [i, result] of ["failed", "passed"].entries()) {
      const issueId = issueOf(`Issue ${i}`);
      const taskId = store.backdated(hoursAgo(80), () => store.appendTask(PLANNER, { issueId, title: `Task ${i}`, featureId, state: "in_progress", kind: "code", baseCommit: COMMIT }));
      const move = (hours: number, state: string, cause: "folded" | "reopened") => store.backdated(hoursAgo(hours), () => store.updateTask(PLANNER, taskId, { state, commitSha: COMMIT, move: { cause, causeRef: cause === "reopened" ? taskId : null, note: "more" } }));
      run(WORKER, taskId, 79);
      const check = store.appendCheckRun(WORKER, { taskId, commitSha: COMMIT, startedAt: hoursAgo(77) });
      store.endCheckRun(WORKER, check, { result, commands: [{ command: "bun test", status: result, exitCode: result === "passed" ? 0 : 1, outputTail: "1 fail", durationMs: 1000 }] });
      move(76, "done", "folded");
      move(75, "in_progress", "reopened");
      const stopped = run(WORKER, taskId, 74, "stopped");
      move(72, "done", "folded");
      review({ taskId }, i === 0 ? "fail" : "pass", 70, run(REVIEWER, taskId, 71));
      store.backdated(hoursAgo(74), () => writeGateDecision(store, WORKER, { event: "PreToolUse", decision: "deny", reason: "outside the worktree", runId: stopped }));
      store.backdated(hoursAgo(60), () => store.updateIssue(HUMAN, issueId, { state: "closed" }));
    }
    issueOf("Still open");
    review({ featureId }, "fail", 69, run(REVIEWER, store.listTasks()[0]!.id, 70));
    review({ featureId }, "pass", 68, run(REVIEWER, store.listTasks()[0]!.id, 69));
    store.backdated(hoursAgo(67), () => store.updateFeature(PLANNER, featureId, { state: "pr_open", prUrl: PR, prHeadCommit: COMMIT }));
    const pullRequest = String(store.mirror.pullRequestAt(PR)!.id);
    store.mirror.updateMirrored(SYNCER, "pull_request", pullRequest, { title: "Charts", remote_id: "PR_12" });
    store.recordFailedChecks(SYNCER, pullRequest, [{ remoteId: "lint", name: "lint", headCommit: COMMIT, conclusion: "failure", endedAt: hoursAgo(65), url: "https://github.com/o/r/runs/1" }]);
    store.backdated(hoursAgo(64), () => store.updateFeature(PLANNER, featureId, { state: "merged" }));
  } finally {
    store.close();
  }
  const db = new Database(projectDbPath(scratch));
  db.run("UPDATE runs SET amount = ?", [JSON.stringify({ lines: [{ model: "claude-opus-5", day: hoursAgo(79).slice(0, 10), currency: "USD", low: 1, high: 1, prices: [1] }], missing: [] })]);
  db.close();
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

function render(steps: RenderStep[]): RenderedStep[] {
  return renderSteps(dashboard.url, steps, [], { TZ: "UTC" });
}

const cardAt = (card: string) => `[data-insights-card="${card}"]`;

test("every figure with data says too few to compare, in tokens and in amounts, and no other words for it", () => {
  const pages = ["tokens", "amount"].flatMap((measure) => INSIGHT_SECTIONS.map((section) => ({ measure, section })));
  const rendered = render(pages.map(({ measure, section }) => ({ hash: `#/insights/${section.key}?days=7&measure=${measure}`, texts: [section.title], selectors: section.cards.map(cardAt) })));
  // The signals say it as a state: insights-signals.test.ts covers it.
  const hidden = (measure: string, card: string) => card === "signals" || COMPARE_CARDS.has(card) || (measure === "amount" && TOKEN_KIND_CARDS.has(card));
  const silent = pages.flatMap(({ measure, section }, i) =>
    section.cards.flatMap((card) => {
      const text = rendered[i]!.found[cardAt(card)]?.[0];
      return hidden(measure, card) || /too few to compare/i.test(text ?? "") ? [] : [`${measure} ${card}: ${text}`];
    }),
  );
  expect(silent).toEqual([]);
  for (const page of rendered) expect(`${page.text} ${page.labels.join(" ")}`).not.toMatch(/\bfew (?!to compare)[a-z]+/);
});

test("a comparison of two periods on too few rows says so in place of a change", () => {
  const cards = [...COMPARE_CARDS].map(cardAt);
  const compared = `from=${dayBack(6)}&to=${dayBack(0)}&p1_from=${dayBack(13)}&p1_to=${dayBack(7)}&compare=1`;
  const pages = render(["summary", "models"].map((section) => ({ hash: `#/insights/${section}?${compared}`, texts: ["Period 1"], selectors: cards })));
  const texts = pages.flatMap((page) => Object.values(page.found).flat());
  expect(texts).toHaveLength(2);
  for (const text of texts) expect(text).toMatch(/too few to compare/i);
});

test("Tokens per task draws a column per task that ended, each a link to its task, and with Compare Periods on a strip under each period's name", async () => {
  const CARD = cardAt("task-tokens");
  const read = await readApi<InsightTaskTokens>(new URL(`/api/insights/task-tokens?from=${dayBack(6)}&to=${dayBack(0)}&tz_offset=0`, dashboard.url));
  expect(read.periods).toHaveLength(1);
  expect(read.periods[0]!.tasks.map(({ title, runs, tokens }) => [title, runs, tokens?.output])).toEqual([["Task 0", 5, 500], ["Task 1", 3, 300]]);
  const compared = `from=${dayBack(6)}&to=${dayBack(0)}&p1_from=${dayBack(13)}&p1_to=${dayBack(7)}&compare=1`;
  const [single, both] = render([
    { hash: "#/insights/models?days=7", texts: ["Tokens per task"], selectors: [CARD, `${CARD} a[href^="#/tasks/"]`] },
    { hash: `#/insights/models?${compared}`, texts: ["Tokens per task", "Period 1"], selectors: [`${CARD} h4`, `${CARD} a[href^="#/tasks/"]`] },
  ]);
  expect(single!.found[CARD]![0]).toContain("2 closed tasks, too few to compare");
  expect(single!.found[`${CARD} a[href^="#/tasks/"]`]).toHaveLength(2);
  expect(both!.found[`${CARD} h4`]!.map((name) => name.replace(/,.*/, ""))).toEqual(["Period 1 (baseline)", "Period 2"]);
  expect(both!.found[`${CARD} a[href^="#/tasks/"]`]).toHaveLength(2);
});

test("Escapes to CI lists the pull requests it counts, each with its link, the day of our review and the failed check, and its heading says our review had passed", () => {
  const CARD = cardAt("remote-failures");
  const [page] = render([{ hash: "#/insights/quality?days=7", texts: ["Escapes to CI"], selectors: [CARD, `${CARD} [data-escape]`, `${CARD} [data-escape] a[href^="#/pulls/"]`, `${CARD} a[href="https://github.com/o/r/runs/1"]`] }]);
  expect(page!.found[CARD]![0]).toContain("Escapes to CI: 1 pull request our local review had passed");
  expect(page!.found[`${CARD} [data-escape]`]).toHaveLength(1);
  expect(page!.found[`${CARD} [data-escape]`]![0]).toMatch(/Reviewed \d{1,2} \w{3} \d{4}\. Failed: lint$/);
  expect(page!.found[`${CARD} [data-escape] a[href^="#/pulls/"]`]).toEqual(["Charts #12"]);
  expect(page!.found[`${CARD} a[href="https://github.com/o/r/runs/1"]`]).toEqual(["lint"]);
});

test("the control on the failed remote checks card has its rate count only the failures our review had passed", () => {
  const CARD = cardAt("remote-failures");
  const PASSED = "had a remote check fail after they passed the commit";
  const [all, passed] = render([
    { hash: "#/insights/quality?days=7", texts: ["Escapes to CI"], selectors: [CARD] },
    { hash: "#/insights/quality?days=7", press: [`${CARD} [role="radio"][aria-checked="false"]`], texts: [PASSED], selectors: [CARD] },
  ]);
  expect(all!.found[CARD]![0]).toContain("1 of 1 passed pull request review");
  expect(all!.found[CARD]![0]).not.toContain(PASSED);
  expect(passed!.found[CARD]![0]).toContain("1 failed remote check our review had passed");
});

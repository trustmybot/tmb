// The Insights page's Flow section, and the closed issues' tokens of its Work mix section, run as `tmb dashboard` over a workspace of two repos: lead time
// per pull request, what waits on the user now, the backlog's trend and output tokens per closed
// issue, each with the count it rests on, under a period, a repo and the run filters, and said in
// words on the page.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RecordQueries, TRIAGE_LABEL } from "../../../src/dashboard/record/index.ts";
import type { InsightFlow } from "../../../src/dashboard/web/api/index.ts";
import { type Actor, openProjectStore, writeSetting } from "../../../src/engine/index.ts";
import { TRIAGE_LABEL as ENGINE_TRIAGE_LABEL } from "../../../src/engine/workspace/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { gitRepo } from "../../lib/project.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "claude-code" };
const SYNCER: Actor = { kind: "tmb", source: "syncer", remote: "octocat" };
const sha = (n: number) => String(n).repeat(40);
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

const NOW = Date.now();
const dayBack = (daysAgo: number) => new Date(NOW - daysAgo * DAY_MS).toISOString().slice(0, 10);
const at = (daysAgo: number, time = "12:00") => `${dayBack(daysAgo)}T${time}:00.000Z`;
const prUrl = (n: number) => `https://github.com/o/shop/pull/${n}`;

const pullIds = new Map<string, string>();
let scratch: string;
let dashboard: RunningDashboard;
const ids = {} as Record<"byTmb" | "onGithub" | "reopened" | "passedTip" | "untouched" | "notReviewed" | "inReview" | "triage" | "mirroredTriage", string>;

const git = (repo: string, ...args: string[]): string => {
  const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: path.join(scratch, repo), encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
};

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-insights-flow-")));
  for (const repo of ["shop", "lint"]) gitRepo(path.join(scratch, repo), { "README.md": `${repo}\n` });
  const base = git("shop", "rev-parse", "HEAD");
  git("shop", "branch", "feat/untouched");
  git("shop", "checkout", "-q", "-b", "feat/passed");
  git("shop", "commit", "-q", "--allow-empty", "-m", "work");
  const passedTip = git("shop", "rev-parse", "HEAD");

  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    writeSetting(store, HUMAN, "repos", { shop: { base_branch: "main" }, lint: { base_branch: "main" } });
    const repoId = Object.fromEntries(["shop", "lint"].map((repo) => [repo, store.registerRepo(HUMAN, repo)]));
    const issue = (title: string, openedDaysAgo: number, repo = "shop", labels: string[] = [], milestone?: string) =>
      store.backdated(at(openedDaysAgo), () => store.createIssue(PLANNER, { title, repoId: repoId[repo]!, labels, ...(milestone === undefined ? {} : { milestone }) }));
    const close = (id: string, daysAgo: number) => store.backdated(at(daysAgo), () => store.updateIssue(HUMAN, id, { state: "closed" }));
    const task = (issueId: string, startedAt: string, featureId?: string) =>
      store.backdated(startedAt, () => store.appendTask(PLANNER, { issueId, title: "Work", state: "in_progress", kind: "code", repo: "shop", baseCommit: base, ...(featureId === undefined ? {} : { featureId }) }));
    const doneTask = (startedAt: string, featureId: string, closedAt: string, commitSha: string) => {
      const id = task(main, startedAt, featureId);
      store.backdated(closedAt, () => store.updateTask(PLANNER, id, { state: "done", move: { cause: "folded", causeRef: null }, commitSha }));
    };
    const feature = (name: string, baseCommit = base) => store.backdated(at(6, "01:00"), () => store.createFeature(PLANNER, { name, baseBranch: "main", baseCommit, repo: "shop" }));
    const openPr = (featureId: string, n: number, openedAt: string, head: string) => store.backdated(openedAt, () => store.updateFeature(PLANNER, featureId, { state: "pr_open", prUrl: prUrl(n), prHeadCommit: head }));
    const learnMerged = (n: number, learnedAt: string) => store.backdated(learnedAt, () => store.mirror.updateMirrored(SYNCER, "pull_request", String(store.mirror.pullRequestAt(prUrl(n))!.id), { state: "merged", remote_id: `PR_${n}` }));

    const main = issue("Main work", 9, "shop", [], "Beta");
    ids.byTmb = feature("feat/by-tmb");
    doneTask(at(5, "10:00"), ids.byTmb, at(5, "12:00"), sha(6));
    doneTask(at(5, "11:00"), ids.byTmb, at(5, "12:30"), sha(1));
    openPr(ids.byTmb, 1, at(5, "13:00"), sha(1));
    store.backdated(at(5, "14:00"), () => store.updateFeature(PLANNER, ids.byTmb, { state: "merged" }, { merged_with: "feature_merge", head: sha(1) }));
    learnMerged(1, at(5, "15:00"));
    // Linked by its commit alone, it delivered nothing, so it is no delivery.
    store.backdated(at(5, "13:30"), () => store.mirror.createMirrored(SYNCER, "pull_request", { repo_id: repoId.shop!, url: prUrl(9), state: "merged", head_commit: sha(1), feature_id: ids.byTmb, link_source: "commit", remote: "github.com/o/shop", remote_id: "PR_9" }));

    ids.onGithub = feature("feat/on-github");
    doneTask(at(4, "08:00"), ids.onGithub, at(4, "08:30"), sha(2));
    openPr(ids.onGithub, 2, at(4, "09:00"), sha(2));
    learnMerged(2, at(4, "20:00"));
    store.backdated(at(4, "20:00"), () => store.updateFeature(SYNCER, ids.onGithub, { state: "merged" }));

    // Its first round is out of the 7 days; the second is a pull request of its own, from the first task bound to it.
    ids.reopened = feature("feat/reopened");
    doneTask(at(20, "08:00"), ids.reopened, at(20, "08:30"), sha(7));
    openPr(ids.reopened, 3, at(20, "09:00"), sha(3));
    doneTask(at(20, "09:30"), ids.reopened, at(20, "09:45"), sha(3));
    learnMerged(3, at(20, "10:00"));
    store.backdated(at(3, "06:00"), () => store.updateFeature(PLANNER, ids.reopened, { state: "open" }, { reopened: true }));
    task(main, at(3, "07:00"), ids.reopened);
    openPr(ids.reopened, 4, at(3, "12:00"), sha(4));

    ids.notReviewed = feature("feat/not-reviewed");
    openPr(ids.notReviewed, 5, at(2, "09:00"), sha(5));

    ids.inReview = task(main, at(6));
    store.backdated(at(2, "10:00"), () => store.updateTask(WORKER, ids.inReview, { state: "in_review", move: { cause: "checks_passed", causeRef: null } }));
    store.backdated(at(1, "10:00"), () => store.updateTask(WORKER, ids.inReview, { title: "Work under review" }));

    ids.passedTip = feature("feat/passed");
    task(main, at(4), ids.passedTip);
    ids.untouched = feature("feat/untouched");
    const review = (featureId: string, commitSha: string, verdict: string, daysAgo: number) => store.backdated(at(daysAgo), () => store.appendReview(REVIEWER, { featureId, commitSha, verdict }));
    review(ids.passedTip, passedTip, "fail", 3);
    review(ids.passedTip, passedTip, "pass", 2);
    review(ids.passedTip, passedTip, "pass", 1);
    review(ids.untouched, base, "pass", 2);
    review(ids.reopened, sha(4), "pass", 1);
    review(ids.onGithub, sha(2), "pass", 4);

    ids.triage = issue("Needs triage", 8, "shop", [TRIAGE_LABEL]);
    const lintTriage = issue("Lint triage", 2, "lint", [], "Lint first");
    store.updateIssue(PLANNER, ids.triage, { status: "in_review" });
    store.backdated(at(1), () => store.updateIssue(PLANNER, lintTriage, { labels: [TRIAGE_LABEL] }));
    const doneTriage = issue("Triaged and closed", 9, "shop", [TRIAGE_LABEL]);
    close(doneTriage, 8);

    const run = (taskId: string, actor: Actor, output: number | null) => {
      const id = store.appendRun(actor, { role: (actor as { role: string }).role, taskId, startedAt: at(3) });
      store.endRun(actor, id, { endedAt: at(3, "12:05"), outcome: "finished", cost: output === null ? null : [{ model: "opus", inputTokens: 1, outputTokens: output, cacheReadTokens: 0, cacheWriteTokens: 0 }], usage: { usageSource: output === null ? "not_measured" : "transcript" } });
    };
    const delivered = (title: string, runs: Array<[Actor, number | null]>) => {
      const id = issue(title, 3, "shop", [], title === "No run" ? "Alpha" : "Beta");
      const taskId = task(id, at(3));
      for (const [actor, output] of runs) run(taskId, actor, output);
      close(id, 2);
    };
    delivered("Cheap", [[WORKER, 100]]);
    delivered("Middle", [[WORKER, 200], [REVIEWER, 50], [WORKER, null]]);
    delivered("Dear", [[WORKER, 5000]]);
    delivered("Unmeasured", [[WORKER, null]]);
    delivered("No run", []);
    for (const n of [1, 2, 3, 4, 5]) pullIds.set(prUrl(n), String(store.mirror.pullRequestAt(prUrl(n))!.id));
  } finally {
    store.close();
  }
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

const pullId = (n: number) => pullIds.get(prUrl(n))!;
async function flow(params = "days=7"): Promise<InsightFlow> {
  const res = await fetch(new URL(`api/insights/flow?${params}`, dashboard.url));
  expect(res.status).toBe(200);
  return (await res.json()) as InsightFlow;
}

describe("the flow read", () => {
  test("lead time runs from the first task's start to the pull request; only a merge tmb made is timed", async () => {
    const { leadTime } = await flow();
    expect(leadTime).toEqual({
      notInPullRequest: 7,
      pullRequests: {
        rows: [
          { id: pullId(4), name: prUrl(4), url: prUrl(4), leadMs: 5 * HOUR_MS, mergeMs: null, merged: false },
          { id: pullId(1), name: prUrl(1), url: prUrl(1), leadMs: 3 * HOUR_MS, mergeMs: HOUR_MS, merged: true },
          { id: pullId(2), name: prUrl(2), url: prUrl(2), leadMs: HOUR_MS, mergeMs: null, merged: true },
        ],
        more: 0,
      },
      count: 4,
      lead: { medianMs: 3 * HOUR_MS, measured: 3, interval: { low: HOUR_MS, high: 5 * HOUR_MS } },
      merge: { medianMs: HOUR_MS, measured: 1, interval: null },
      notMeasured: 1,
      mergeNotRecorded: 1,
    });
  });

  test("the period and the repo narrow the pull requests", async () => {
    expect((await flow(`from=${dayBack(20)}&to=${dayBack(20)}`)).leadTime.pullRequests.rows).toEqual([{ id: pullId(3), name: prUrl(3), url: prUrl(3), leadMs: HOUR_MS, mergeMs: null, merged: true }]);
    expect((await flow("days=7&repo=lint")).leadTime).toMatchObject({ count: 0, lead: { medianMs: null, measured: 0 } });
  });

  test("what waits is the present whatever the period, each since its oldest pass after a fail or its mark", async () => {
    for (const params of ["days=7", `from=${dayBack(20)}&to=${dayBack(20)}`]) {
      const { waiting } = await flow(params);
      expect(waiting.pullRequests).toMatchObject({
        count: 2,
        more: 0,
        rows: [
          { kind: "pull_request", id: pullId(5), url: prUrl(5), since: at(2, "09:00"), reviewed: false },
          { kind: "pull_request", id: pullId(4), url: prUrl(4), since: at(1), atLeast: false, reviewed: true },
        ],
      });
      expect(waiting.tasks).toMatchObject({ count: 1, more: 0, rows: [{ kind: "task", id: ids.inReview, name: "Work under review", since: at(2, "10:00") }] });
      expect(waiting.work).toMatchObject({ count: 1, rows: [{ kind: "work", id: ids.passedTip, issues: [{ title: "Main work" }], since: at(2) }] });
      expect(waiting.issues.rows.map((i) => [i.name, i.since])).toEqual([["Needs triage", at(8)], ["Lint triage", at(1)]]);
      expect(waiting.issues.rows[0]!.waitedMs).toBeGreaterThan(7 * DAY_MS);
    }
    expect((await flow("days=7&repo=lint")).waiting).toMatchObject({ pullRequests: { count: 0 }, work: { count: 0 }, issues: { count: 1 } });
  });

  test("the triage mark is the engine's own label", () => {
    expect(TRIAGE_LABEL).toBe(ENGINE_TRIAGE_LABEL);
  });

  test("the backlog counts issues opened and closed per bucket and open at its end, none before the record held issues", async () => {
    const { backlog, granularity } = await flow(`from=${dayBack(10)}&to=${dayBack(0)}&by=day`);
    expect(granularity).toBe("day");
    expect(backlog.buckets.map((b) => [b.opened, b.closed, b.open])).toEqual([[null, null, null], [2, 0, 2], [1, 1, 2], [0, 0, 2], [0, 0, 2], [0, 0, 2], [0, 0, 2], [5, 0, 7], [1, 5, 3], [0, 0, 3], [0, 0, 3]]);
    expect((await flow("days=7&repo=lint")).backlog.buckets.at(-1)).toMatchObject({ open: 1 });
  });

  test("the backlog splits by the milestone each issue holds today, in one order whatever the period, and its counts add up to the whole", async () => {
    const params = `from=${dayBack(10)}&to=${dayBack(0)}&by=day`;
    const { backlog } = await flow(params);
    expect(backlog.milestones.map((m) => [m.title, m.repo, m.open.at(-1)])).toEqual([["Beta", "shop", 1], ["Lint first", "lint", 1], ["Alpha", "shop", 0], [null, null, 1]]);
    for (const [i, bucket] of backlog.buckets.entries()) {
      const parts = backlog.milestones.map((m) => m.open[i]!);
      expect(bucket.open === null ? parts.every((open) => open === null) : parts.reduce((sum, open) => sum + open, 0) === bucket.open).toBe(true);
    }
    const lint = (await flow(`${params}&repo=lint`)).backlog.milestones;
    expect(lint.map((m) => [m.title, m.slot])).toEqual([["Lint first", backlog.milestones.find((m) => m.title === "Lint first")!.slot]]);
  });

  test("opened and closed are counted by week, milestone, repo, period and time zone", () => {
    const folder = path.join(scratch, "weeks");
    gitRepo(folder, { "README.md": "weeks\n" });
    const opened = openProjectStore(folder, { create: true });
    if (!opened.ok) throw opened.error;
    const { store } = opened;
    writeSetting(store, HUMAN, "repos", { shop: { base_branch: "main" }, lint: { base_branch: "main" } });
    const repos = { shop: store.registerRepo(HUMAN, "shop"), lint: store.registerRepo(HUMAN, "lint") };
    const seed = (openedAt: string, closedAt: string | null, repo: keyof typeof repos, milestone?: string, stateReason?: string) => {
      const id = store.backdated(openedAt, () => store.createIssue(PLANNER, { title: "Work", repoId: repos[repo], ...(milestone === undefined ? {} : { milestone }) }));
      if (closedAt !== null) store.backdated(closedAt, () => store.updateIssue(HUMAN, id, { state: "closed", ...(stateReason === undefined ? {} : { stateReason }) }));
    };
    // The weeks run from Monday, Nov 2, 9 and 16.
    seed("2026-11-02T12:00:00.000Z", "2026-11-10T12:00:00.000Z", "shop", "Beta");
    seed("2026-11-03T12:00:00.000Z", "2026-11-04T12:00:00.000Z", "shop", "Alpha", "not_planned");
    seed("2026-11-08T12:00:00.000Z", null, "shop");
    seed("2026-11-10T12:00:00.000Z", "2026-11-15T23:30:00.000Z", "lint", "Lint first");
    seed("2026-11-17T12:00:00.000Z", null, "shop", "Beta");
    store.close();
    const db = new Database(path.join(folder, ".tmb", "trajectory.db"), { readonly: true });
    const backlog = (repo?: string, tzOffset = 0, from = "2026-11-02") => {
      const read = new RecordQueries(db).insights.insightFlow(folder, { period: { from, to: "2026-11-22" }, granularity: "week", filters: { role: [], vendor: [], family: [], model: [], model_id: [], effort: [], billing: [], intent: [] }, tzOffset, ...(repo === undefined ? {} : { repo }) }).backlog;
      return { weeks: read.buckets.map((b) => [b.from, b.opened, b.closed]), openAtEnd: read.buckets.at(-1)!.open, issues: read.issues, milestones: Object.fromEntries(read.milestones.map((m) => [m.title ?? "none", { opened: m.opened, closed: m.closed, open: m.open.at(-1), issues: m.issues }])) };
    };
    const beta = { opened: [1, 0, 1], closed: [0, 1, 0], open: 1, issues: 2 };
    const alpha = { opened: [1, 0, 0], closed: [1, 0, 0], open: 0, issues: 1 };
    const none = { opened: [1, 0, 0], closed: [0, 0, 0], open: 1, issues: 1 };
    const lint = { opened: [0, 1, 0], closed: [0, 1, 0], open: 0, issues: 1 };
    expect(backlog()).toEqual({ weeks: [["2026-11-02", 3, 1], ["2026-11-09", 1, 2], ["2026-11-16", 1, 0]], openAtEnd: 2, issues: 5, milestones: { Beta: beta, Alpha: alpha, "Lint first": lint, none } });
    expect(backlog("shop")).toEqual({ weeks: [["2026-11-02", 3, 1], ["2026-11-09", 0, 1], ["2026-11-16", 1, 0]], openAtEnd: 2, issues: 4, milestones: { Beta: beta, Alpha: alpha, none } });
    expect(backlog(undefined, 60).weeks).toEqual([["2026-11-02", 3, 1], ["2026-11-09", 1, 1], ["2026-11-16", 1, 1]]);
    expect(backlog(undefined, 0, "2026-11-16")).toMatchObject({ weeks: [["2026-11-16", 1, 0]], openAtEnd: 2, issues: 1 });
    db.close();
  });

  test("tokens per closed issue sum its tasks' runs; an issue with none measured is counted apart, never zero", async () => {
    expect((await flow()).issueTokens).toMatchObject({ count: 3, p50: 250, max: 5000, notMeasured: 1, withoutRuns: 1, runsNotMeasured: 1 });
    expect((await flow("days=7&role=reviewer")).issueTokens).toMatchObject({ count: 1, p50: 50, notMeasured: 0, withoutRuns: 4 });
    expect((await flow(`from=${dayBack(1)}&to=${dayBack(0)}`)).issueTokens).toMatchObject({ count: 0, p50: null });
  });

  test("today's open issues are counted by status in the order work moves, whatever the period, and by repo", async () => {
    expect((await flow()).statusToday).toEqual({ held: true, statuses: [{ status: "backlog", slot: 1, count: 2 }, { status: "in_review", slot: 4, count: 1 }] });
    expect((await flow(`from=${dayBack(20)}&to=${dayBack(20)}&repo=lint`)).statusToday).toEqual({ held: true, statuses: [{ status: "backlog", slot: 1, count: 1 }] });
  });

  test("a record that holds no status says which issues are open and which closed", () => {
    const held = new Database(path.join(scratch, ".tmb", "trajectory.db"), { readonly: true });
    // A serialized WAL-mode record cannot be opened on macOS, so the copy is a file.
    const file = path.join(scratch, "no-status.db");
    held.query("VACUUM INTO ?").run(file);
    held.close();
    const copy = new Database(file);
    copy.exec("ALTER TABLE issues DROP COLUMN status");
    const read = new RecordQueries(copy).insights.insightFlow(scratch, { period: { from: dayBack(6), to: dayBack(0) }, filters: { role: [], vendor: [], family: [], model: [], model_id: [], effort: [], billing: [], intent: [] }, tzOffset: 0 });
    expect(read.statusToday).toEqual({ held: false, open: 3, closed: 6 });
    copy.close();
  });

  test("the burn-up is of the milestone with the most open issues, or of the one chosen, over the issues it holds today", async () => {
    const params = `from=${dayBack(10)}&to=${dayBack(0)}&by=day`;
    const { burnUp } = await flow(params);
    const beta = burnUp.milestones.find((m) => m.title === "Beta")!;
    expect(burnUp.chosen).toBe(beta.id);
    expect(beta).toMatchObject({ state: "open", open: 1, closed: 4 });
    expect(burnUp.buckets.map((b) => [b.closed, b.total])).toEqual([[null, null], [0, 1], [0, 1], [0, 1], [0, 1], [0, 1], [0, 1], [0, 5], [4, 5], [4, 5], [4, 5]]);
    const alpha = burnUp.milestones.find((m) => m.title === "Alpha")!;
    const chosen = (await flow(`${params}&milestone=${alpha.id}`)).burnUp;
    expect(chosen.chosen).toBe(alpha.id);
    expect(chosen.buckets.at(-1)).toMatchObject({ closed: 1, total: 1 });
    const lint = (await flow(`${params}&milestone=${alpha.id}&repo=lint`)).burnUp;
    expect(lint.milestones.map((m) => m.title)).toEqual(["Lint first"]);
    expect(lint.chosen).toBe(lint.milestones[0]!.id);
  });

  test("closes per day name every day of the period, by the week too, and none before the record held issues", async () => {
    const { closes } = await flow(`from=${dayBack(10)}&to=${dayBack(0)}&by=week`);
    expect(closes.days.map((d) => d.closed)).toEqual([null, 0, 1, 0, 0, 0, 0, 0, 5, 0, 0]);
    expect(closes.days[0]!.day).toBe(dayBack(10));
    expect((await flow("days=7&repo=lint")).closes.days.every((d) => d.closed === 0 || d.closed === null)).toBe(true);
  });

  test("runs by weekday and hour follow the offset, the repo and the run filters", async () => {
    const started = async (params: string) => (await flow(params)).hours.cells.filter((c) => c.runs > 0).map(({ weekday, block, runs }) => ({ weekday, block, runs }));
    const weekday = (new Date(at(3)).getUTCDay() + 6) % 7;
    expect(await started("days=7")).toEqual([{ weekday, block: 4, runs: 6 }]);
    expect(await started("days=7&tz_offset=-300")).toEqual([{ weekday, block: 2, runs: 6 }]);
    expect(await started("days=7&role=reviewer")).toEqual([{ weekday, block: 4, runs: 1 }]);
    expect(await started("days=7&model_id=gpt")).toEqual([]);
    expect(await started("days=7&effort=high")).toEqual([]);
    expect(await started("days=7&repo=lint")).toEqual([]);
  });
});

describe("the page", () => {
  const render = (steps: RenderStep[]): RenderedStep[] => {
    const script = path.join(import.meta.dir, "render-page.ts");
    const result = spawnSync(process.execPath, [`--config=${path.join(REPO_ROOT, "bunfig.toml")}`, script, dashboard.url, JSON.stringify(steps)], { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000, env: { ...process.env, TZ: "UTC" } });
    if (result.status !== 0) throw new Error(`the page did not render: ${result.stderr}`);
    return JSON.parse(result.stdout) as RenderedStep[];
  };
  const SECTION = '[data-insights-section="flow"]';
  const WORK_MIX = '[data-insights-section="work-mix"]';

  test("each card says its figures, what they rest on and too few to compare", () => {
    const [page, workMix] = render([
      { hash: "#/insights/flow?days=7", texts: ["Lead time per pull request", "Waiting on the user", "Backlog trend"], selectors: [SECTION] },
      { hash: "#/insights/work-mix?days=7", texts: ["Output tokens per closed issue"], selectors: [WORK_MIX] },
    ]);
    const text = page!.found[SECTION]![0]!;
    for (const words of [
      "3 h median",
      "on 1 pull request, too few to compare",
      "1 merge time not measured",
      "7 tasks started in this period not in a pull request yet, left out",
      "Work that passed review, not in a pull request yet",
      "This card shows the present",
      "Issues marked for triage: 2",
      "On 6 items waiting now, too few to compare",
      "On 6 issues opened or closed, too few to compare",
      "Open at the end of each day",
    ]) {
      expect(text).toContain(words);
    }
    for (const words of ["On 3 closed issues with measured runs, too few to compare", "1 closed issue left out: none of its runs is measured"]) expect(workMix!.found[WORK_MIX]![0]).toContain(words);
  });

  test("the backlog's By milestone button draws a titled chart, a legend entry and a table column for each milestone", () => {
    const CARD = '[data-insights-card="backlog"]';
    const [page] = render([{ hash: "#/insights/flow?days=7", press: [`${CARD} [role="radio"]:nth-of-type(2)`], texts: ["Beta: 1 open"], selectors: [CARD, `${CARD} [data-column-panel]`] }]);
    expect(page!.found[`${CARD} [data-column-panel]`]).toHaveLength(4);
    for (const words of ["Beta: 1 open", "Alpha: 0 open", "Lint first: 1 open", "No milestone: 1 open"]) expect(page!.found[CARD]![0]).toContain(words);
  });

  test("the backlog's Milestone menu narrows its charts to one milestone or to the issues of none", () => {
    const CARD = '[data-insights-card="backlog"]';
    const pick = (nth: number) => [`${CARD} [data-choice-menu="Milestone"] > button`, `${CARD} [role="menuitemradio"]:nth-of-type(${nth})`];
    const [all, beta, none] = render([
      { hash: "#/insights/flow?days=7", texts: ["Backlog trend", "On 6 issues opened or closed"], selectors: [`${CARD} [role="menuitemradio"]`, `${CARD} [aria-label="Legend"] li`, `${CARD} [data-swatch]`] },
      { hash: "#/insights/flow?days=7", press: pick(2), texts: ["On 4 issues opened or closed"] },
      { hash: "#/insights/flow?days=7", press: pick(5), texts: ["On 0 issues opened or closed"] },
    ]);
    expect(all!.found[`${CARD} [role="menuitemradio"]`]).toEqual(["All milestones", "Beta", "Lint first", "Alpha", "No milestone"]);
    expect(all!.found[`${CARD} [aria-label="Legend"] li`]).toEqual(["opened6", "closed5"]);
    expect(beta!.labels).toContain("Beta: 4 issues opened and 4 closed in the last 7 days.");
    expect(none!.labels).toContain("No milestone: 1 issue open at the end of the period.");
  });

  test("the milestone chosen on the Backlog card is in the address, which alone shows it again; an unknown one shows all", async () => {
    const CARD = '[data-insights-card="backlog"]';
    const MENU = `${CARD} [data-choice-menu="Milestone"] > button`;
    const PICKER = "[data-milestone-picker]";
    const beta = (await flow()).backlog.milestones.find((m) => m.title === "Beta")!;
    const [chosen] = render([{ hash: "#/insights/flow?days=7", press: [MENU, `${CARD} [role="menuitemradio"]:nth-of-type(2)`], texts: ["On 4 issues opened or closed"], selectors: [MENU] }]);
    expect(chosen!.hash).toBe(`#/insights/flow?days=7&backlog_milestone=${beta.id}`);
    const [reloaded] = render([{ hash: chosen!.hash, texts: ["On 4 issues opened or closed"], selectors: [MENU] }]);
    expect(reloaded!.found[MENU]).toEqual(chosen!.found[MENU]!);
    expect(reloaded!.found[MENU]![0]).toContain("Beta");
    expect(reloaded!.labels).toContain("Beta: 4 issues opened and 4 closed in the last 7 days.");
    const [unknown, burnUpOnly, cleared] = render([
      { hash: "#/insights/flow?days=7&backlog_milestone=gone", texts: ["On 6 issues opened or closed"], selectors: [MENU] },
      { hash: `#/insights/flow?days=7&milestone=${(await flow()).burnUp.milestones.find((m) => m.title === "Alpha")!.id}`, texts: ["Alpha: the issues it holds today", "On 6 issues opened or closed"], selectors: [MENU, PICKER] },
      { hash: chosen!.hash, press: [MENU, `${CARD} [role="menuitemradio"]:nth-of-type(1)`], texts: ["On 6 issues opened or closed"], selectors: [MENU] },
    ]);
    for (const page of [unknown!, burnUpOnly!, cleared!]) expect(page.found[MENU]![0]).toContain("All milestones");
    expect(burnUpOnly!.found[PICKER]![0]).toContain("Alpha");
    expect(cleared!.hash).toBe("#/insights/flow?days=7");
  });

  test("the new charts say their finding, and a milestone in the address is the one drawn and picked", async () => {
    const alpha = (await flow()).burnUp.milestones.find((m) => m.title === "Alpha")!;
    const CARD = (card: string) => `[data-insights-card="${card}"]`;
    const PICKER = "[data-milestone-picker]";
    const cards = ["status-today", "burn-up", "closes-per-day", "run-hours"].map(CARD);
    const [page, picked] = render([
      { hash: "#/insights/flow?days=7", texts: ["the issues it holds today", "in review"], selectors: [...cards, PICKER] },
      { hash: `#/insights/flow?days=7&milestone=${alpha.id}`, texts: ["Alpha: the issues it holds today"], selectors: [PICKER] },
    ]);
    const [status, burnUp, closes, hours] = cards.map((card) => page!.found[card]![0]!);
    for (const words of ["backlog2 (67%)", "in review1 (33%)"]) expect(status).toContain(words);
    expect(burnUp).toContain("Beta: the issues it holds today");
    expect(burnUp).toContain("On 5 issues, too few to compare");
    expect(closes).toContain("On 5 closings, too few to compare");
    expect(hours).toContain("On 6 runs, too few to compare");
    expect(page!.labels.some((label) => label.startsWith("5 issues closed in the last 7 days, most on"))).toBe(true);
    expect(page!.labels).toContain("Beta: 4 of 5 issues closed at the end of the period.");
    expect(picked!.found[PICKER]![0]).toContain("Milestone: Alpha");
  });

  test("the cards that cannot apply a run filter say so, and a repo with nothing measured draws no zero", () => {
    const [filtered, lint, lintMix] = render([
      { hash: "#/insights/flow?days=7&role=reviewer", texts: ["Waiting on the user", "names no agent run"], selectors: [SECTION] },
      { hash: "#/insights/flow?days=7&repo=lint", texts: ["Lead time per pull request", "Lint triage"], selectors: [`${SECTION} [data-card-state="empty"]`] },
      { hash: "#/insights/work-mix?days=7&repo=lint", texts: ["Output tokens per closed issue"], selectors: [`${WORK_MIX} [data-card-state="empty"]`] },
    ]);
    for (const words of ["a pull request has no one role, model, effort or billing", "what waits on the user names no agent run", "an issue opened or closed names no agent run"]) expect(filtered!.found[SECTION]![0]).toContain(words);
    const empty = [...lint!.found[`${SECTION} [data-card-state="empty"]`]!, ...lintMix!.found[`${WORK_MIX} [data-card-state="empty"]`]!];
    for (const title of ["Lead time per pull request", "Output tokens per closed issue"]) expect(empty.find((card) => card.startsWith(title))).toContain("No data in the last 7 days");
  });
});

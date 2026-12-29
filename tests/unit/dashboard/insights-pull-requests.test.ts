// Insights measures deliveries by pull request: one feature branch with two merged pull requests, several tasks
// and several reviews each, keeps their measures apart, and the work in no pull request yet is counted apart in words.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import path from "node:path";
import { type InsightScope, NO_FILTERS } from "../../../src/dashboard/record/insights.ts";
import { parsePivot, RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const INSIGHTS = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "insights");
const web = Object.fromEntries(await Promise.all(["mappings", "rework", "remoteFailures", "workMix", "prompts", "explore", "cost"].map(async (name) => [name, await import(path.join(INSIGHTS, `${name}.ts`))])));

const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "h" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "h" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const HUMAN: Actor = { kind: "human" };
const REPO = "tools";
const HOUR = 3_600_000;
const DAY = "2099-01-01";
const at = (hour: number) => new Date(Date.parse(`${DAY}T00:00:00.000Z`) + hour * HOUR).toISOString();
const SCOPE: InsightScope = { period: { from: DAY, to: DAY }, filters: NO_FILTERS, tzOffset: 0 };
const urlOf = (number: number) => `https://github.com/o/r/pull/${number}`;

let record: TestRecord;
let store: Store;
let db: Database;
let queries: RecordQueries;
let feature: string;

const issue = (title: string, area: string) => store.backdated(at(0), () => store.createIssue(PLANNER, { title, repoId: store.registerRepo(HUMAN, REPO), labels: [`area/${area}`] }));
function run(actor: Actor, of: { taskId?: string; featureId?: string }, hour: number, output: number): string {
  const { role } = actor as { role: string };
  const id = store.appendRun(actor, { role, startedAt: at(hour), ...of });
  store.endRun(actor, id, { endedAt: at(hour + 0.1), outcome: "finished", model: "opus", cost: [{ model: "opus", inputTokens: 1, outputTokens: output, cacheReadTokens: 0, cacheWriteTokens: 0 }], usage: { usageSource: "transcript" } });
  return id;
}
/** A task of the branch started at `start` with one worker run; done at `close` with `commit`, when given. */
function task(issueId: string, title: string, start: number, close?: number, commit?: string): string {
  const id = store.backdated(at(start), () => store.appendTask(PLANNER, { issueId, title, featureId: feature, state: "in_progress", repo: REPO }));
  run(WORKER, { taskId: id }, start, 100);
  if (close !== undefined) store.backdated(at(close), () => store.updateTask(PLANNER, id, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: commit! }));
  return id;
}
/** A review of the whole branch in a reviewer run of its own, its fail naming one blocking finding. */
const review = (commitSha: string, verdict: "pass" | "fail", hour: number) => {
  const runId = run(REVIEWER, { featureId: feature }, hour - 0.1, 10);
  store.backdated(at(hour), () => store.appendReview(REVIEWER, { featureId: feature, commitSha, verdict, runId, findings: verdict === "fail" ? [{ text: "a defect", blocking: true }] : [] }));
};
const merged = (number: number, title: string, opened: number, closed: number, headCommit: string) =>
  store.backdated(at(closed), () =>
    store.mirror.createMirrored(SYNCER, "pull_request", { url: urlOf(number), repo_id: store.registerRepo(HUMAN, REPO), state: "merged", remote: "github.com/o/r", remote_id: `P${number}`, link_source: "tmb", feature_id: feature, title, head_commit: headCommit, remote_created_at: at(opened), remote_merged_at: at(closed) }),
  );

/** One branch: pull request 1063 with two tasks and two reviews, 1068 with three tasks and three reviews, then two tasks and one review in none. */
function longBranch() {
  const [engine, dashboard] = [issue("Engine goal", "engine"), issue("Dashboard goal", "dashboard")];
  task(engine, "First of 1063", 1, 3, "c1");
  task(engine, "Second of 1063", 2, 4, "c2");
  review("c1", "fail", 3.5);
  review("c2", "pass", 4.5);
  const first = merged(1063, "Engine work", 5, 6, "c2");

  const reopened = task(dashboard, "First of 1068", 7, 8, "c3");
  task(dashboard, "Second of 1068", 7.5, 9, "c4");
  review("c3", "fail", 8.5);
  review("c4", "fail", 9.5);
  store.backdated(at(9.6), () => store.updateTask(PLANNER, reopened, { state: "in_progress", move: { cause: "reopened", causeRef: reopened, note: "more" } }));
  store.backdated(at(10), () => store.updateTask(PLANNER, reopened, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: "c5" }));
  task(dashboard, "Third of 1068", 9, 10.5, "c6");
  review("c6", "pass", 11);
  const second = merged(1068, "Dashboard work", 12, 15, "c6");

  task(engine, "Not delivered", 16, 17, "c7");
  task(engine, "Running", 16);
  review("c7", "fail", 18);
  store.recordFailedChecks(SYNCER, second, [{ remoteId: "lint", name: "lint", headCommit: "c6", conclusion: "failure", endedAt: at(13), url: null }]);
  return { first, second };
}
const readCommits = ({ first, second }: { first: string; second: string }) => {
  store.pullRequestCommits.recordCommits(SYNCER, first, ["c1", "c2"], false);
  store.pullRequestCommits.recordCommits(SYNCER, second, ["c3", "c4", "c5", "c6"], false);
};
const explored = (query: string) => queries.insights.insightExplore(SCOPE, parsePivot(new URLSearchParams(query)));

beforeEach(() => {
  record = openRecord();
  ({ store } = record);
  feature = store.backdated(at(0), () => store.createFeature(PLANNER, { name: "feat/long-lived", baseBranch: "dev", baseCommit: "base", repo: REPO }));
  db = new Database(record.path, { readonly: true });
  queries = new RecordQueries(db);
});
afterEach(() => {
  db.close();
  record.close();
});

describe.each([["by the commits each holds", true], ["by time, with no commit list read", false]])("two merged pull requests of one branch, bound %s", (_, commitsRead) => {
  let first: string;
  let second: string;
  beforeEach(() => {
    ({ first, second } = longBranch());
    if (commitsRead) readCommits({ first, second });
  });

  test("lead time runs from each one's own first task to its opening, then to its merge", () => {
    const { leadTime } = queries.insights.insightFlow(record.dir, SCOPE);
    expect(leadTime.pullRequests.rows).toEqual([
      { id: second, name: "Dashboard work", url: urlOf(1068), leadMs: 5 * HOUR, mergeMs: 3 * HOUR, merged: true },
      { id: first, name: "Engine work", url: urlOf(1063), leadMs: 4 * HOUR, mergeMs: HOUR, merged: true },
    ]);
    expect(leadTime).toMatchObject({ count: 2, notMeasured: 0, mergeNotRecorded: 0, notInPullRequest: 2 });
    const card = web.mappings.leadTimes(queries.insights.insightFlow(record.dir, SCOPE));
    expect(card.items.map(({ label, href }: { label: string; href: string }) => [label, href])).toEqual([["Dashboard work #1068", `#/pulls/${second}`], ["Engine work #1063", `#/pulls/${first}`]]);
    expect(card.note).toContain("2 tasks started in this period not in a pull request yet, left out");
  });

  test("reviews until the first pass count each one's own reviews", () => {
    const quality = queries.insights.insightQuality(SCOPE);
    expect(quality.attempts.map(({ kind, id, attempts, passed }) => ({ kind, id, attempts, passed })).sort((a, b) => a.attempts - b.attempts)).toEqual([
      { kind: "pull_request", id: first, attempts: 2, passed: true },
      { kind: "pull_request", id: second, attempts: 3, passed: true },
    ]);
    expect(quality).toMatchObject({ reviewed: 2, passedFirst: 0, notInPullRequest: 1 });
    expect(web.mappings.reviewAttempts(quality).note).toContain("1 review of work not in a pull request yet, left out");
  });

  test("rework, review failures and remote checks each count by pull request, and say what is in none", () => {
    const quality = queries.insights.insightQuality(SCOPE);
    expect(quality.rework).toMatchObject({ pullRequests: { passedFirst: { count: 0, total: 2 }, reopened: { count: 1, total: 2 } }, notInPullRequest: 1 });
    expect(quality.reviewFailures).toMatchObject({ reviews: 5, failed: 3, findings: 3, areas: [{ area: "area/dashboard", findings: 2, reviews: 2 }, { area: "area/engine", findings: 1, reviews: 1 }], severalAreas: 0, notInPullRequest: 1 });
    expect(quality.remoteFailures.pullRequestReviews).toMatchObject({ failed: { count: 1, total: 2 }, pullRequests: 2, pullRequestsFailed: 1, notInPullRequest: 0 });
    for (const card of [web.rework.reworkRates(quality), web.rework.reviewFailures(quality)]) expect(card.note).toContain("1 review of work not in a pull request yet, left out");
  });

  test("the cost, the pivot, the work mix and the prompts take the same pull requests", () => {
    const priced = new Database(record.path);
    priced.run("UPDATE runs SET amount = ? WHERE task_id IS NOT NULL", [JSON.stringify({ lines: [{ model: "opus", day: DAY, currency: "USD", low: 1, high: 1, prices: [1] }], missing: [] })]);
    priced.close();
    const cost = queries.insights.insightCost(SCOPE);
    expect(cost.pullRequests.pullRequests.map(({ id, tasks, amount }) => [id, tasks, amount.totals[0]!.low])).toEqual([[second, 3, 3], [first, 2, 2]]);
    expect(web.cost.amountPerPullRequest(cost).note).toBe("2 tasks with a run in this period not in a pull request yet, left out");
    const pivot = explored("pivot_measure=runs&pivot_group=pull_request");
    expect(new Map(pivot.cells.map(({ group, value }) => [group, value]))).toEqual(new Map([[second, 6], [first, 4], [null, 3]]));
    expect(web.explore.pivotModel(pivot).items.map(({ label }: { label: string }) => label).sort()).toEqual(["Dashboard work #1068", "Engine work #1063", "no pull request"]);
    const mix = queries.insights.insightWorkMix(SCOPE);
    expect(mix.pullRequestReviews).toMatchObject({ runs: 6, notInPullRequest: 1 });
    expect(web.workMix.labelTokens(mix).remarks.join(" ")).toContain("1 of those reviews judged work not in a pull request yet.");
    expect(queries.insights.insightPrompts(SCOPE)).toMatchObject({ notInPullRequest: 1 });
  });
});

describe("the work goes to the pull request that delivered it", () => {
  const bound = () => queries.tasks().map((task) => [task.title, (task.pull_request as { number: number } | null)?.number ?? null, (task.pull_request as { state: string } | null)?.state ?? null]);
  const synced = (number: number, recorded: number, fields: Record<string, unknown>) =>
    store.backdated(at(recorded), () => store.mirror.createMirrored(SYNCER, "pull_request", { url: urlOf(number), repo_id: store.registerRepo(HUMAN, REPO), remote: "github.com/o/r", remote_id: `P${number}`, link_source: "tmb", feature_id: feature, title: `Round ${number}`, ...fields }));
  const hold = (id: string, commits: string[], cut = false) => store.pullRequestCommits.recordCommits(SYNCER, id, commits, cut);

  test("one closed without merging leaves its tasks to the later one that merged the same commits, in Tasks, cost and lead time", () => {
    const goal = issue("Goal", "engine");
    task(goal, "One", 1, 2, "c1");
    task(goal, "Two", 1.5, 3, "c2");
    const dropped = synced(10, 5, { state: "closed", head_commit: "c2", remote_created_at: at(4), remote_closed_at: at(5) });
    const delivered = synced(11, 7, { state: "merged", head_commit: "c2", remote_created_at: at(6), remote_merged_at: at(7) });
    for (const id of [dropped, delivered]) hold(id, ["c1", "c2"]);
    expect(bound()).toEqual([["One", 11, "merged"], ["Two", 11, "merged"]]);
    expect(queries.tasks(undefined, ["merged"])).toHaveLength(2);
    expect(queries.tasks(undefined, ["closed"])).toEqual([]);
    const priced = new Database(record.path);
    priced.run("UPDATE runs SET amount = ?", [JSON.stringify({ lines: [{ model: "opus", day: DAY, currency: "USD", low: 1, high: 1, prices: [1] }], missing: [] })]);
    priced.close();
    expect(queries.insights.insightCost(SCOPE).pullRequests.pullRequests.map(({ id, tasks }) => [id, tasks])).toEqual([[delivered, 2]]);
    expect(queries.insights.insightFlow(record.dir, SCOPE).leadTime.pullRequests.rows.map(({ id, leadMs }) => [id, leadMs])).toEqual([[delivered, 5 * HOUR]]);
  });

  test("with pull requests not synced, a fix closed after the opening and before the branch merged is in the merged one, and one closed after the merge is not", () => {
    const goal = issue("Goal", "engine");
    task(goal, "Work", 1, 2, "c1");
    store.backdated(at(3), () => store.updateFeature(PLANNER, feature, { state: "pr_open", prUrl: urlOf(10), prHeadCommit: "c1" }));
    task(goal, "Fix", 4, 5, "c2");
    store.backdated(at(6), () => store.updateFeature(PLANNER, feature, { state: "merged" }));
    task(goal, "Later", 7, 8, "c3");
    expect(bound()).toEqual([["Work", 10, "merged"], ["Fix", 10, "merged"], ["Later", null, null]]);
  });

  test("one made by hand into another base takes no task, review or lead time from the one into the branch's own base", () => {
    const goal = issue("Goal", "engine");
    task(goal, "Work", 1, 2, "c1");
    review("c1", "pass", 2.5);
    const byHand = synced(10, 4, { state: "merged", link_source: "commit", base_branch: "release", head_commit: "c1", remote_created_at: at(3), remote_merged_at: at(4) });
    const delivered = synced(11, 6, { state: "merged", base_branch: "dev", head_commit: "c1", remote_created_at: at(5), remote_merged_at: at(6) });
    for (const id of [byHand, delivered]) hold(id, ["c1"]);
    expect(bound()).toEqual([["Work", 11, "merged"]]);
    expect(queries.insights.insightQuality(SCOPE).attempts.map(({ id }) => id)).toEqual([delivered]);
    expect(queries.insights.insightFlow(record.dir, SCOPE).leadTime.pullRequests.rows.map(({ id, leadMs }) => [id, leadMs])).toEqual([[delivered, 4 * HOUR]]);
  });

  test("two merged into the branch's own base, the first linked by commit, with cut commit lists, each keep their own", () => {
    const goal = issue("Goal", "engine");
    task(goal, "One", 1, 2, "c1");
    task(goal, "Two", 1, 3, "c2");
    const first = synced(10, 5, { state: "merged", link_source: "commit", base_branch: "dev", head_commit: "c2", remote_created_at: at(4), remote_merged_at: at(5) });
    task(goal, "Three", 6, 7, "c3");
    task(goal, "Four", 6, 8, "c4");
    const second = synced(11, 10, { state: "merged", base_branch: "dev", head_commit: "c4", remote_created_at: at(9), remote_merged_at: at(10) });
    hold(first, ["c2"], true);
    hold(second, ["c4"], true);
    expect(bound()).toEqual([["One", 10, "merged"], ["Two", 10, "merged"], ["Three", 11, "merged"], ["Four", 11, "merged"]]);
  });

  test("an abandoned task with a run is not counted among the tasks in no pull request", () => {
    const goal = issue("Goal", "engine");
    task(goal, "Running", 1);
    const givenUp = task(goal, "Given up", 1);
    store.backdated(at(2), () => store.updateTask(PLANNER, givenUp, { state: "abandoned", move: { cause: "abandoned", causeRef: null, note: "not needed" } }));
    expect(queries.insights.insightCost(SCOPE).pullRequests.notInPullRequest).toBe(1);
  });
});

/** The engine's own derivations read the record row by row, each with a whole row of one table; the dashboard's reads name their columns. */
const ENGINE_READ = /^SELECT \* FROM \w+ WHERE/;

test("the reads take a fixed number of queries, whatever the number of tasks, reviews and pull requests", () => {
  const reads: Record<string, () => unknown> = {
    quality: () => queries.insights.insightQuality(SCOPE),
    flow: () => queries.insights.insightFlow(record.dir, SCOPE),
    cost: () => queries.insights.insightCost(SCOPE),
    prompts: () => queries.insights.insightPrompts(SCOPE),
    workMix: () => queries.insights.insightWorkMix(SCOPE),
    explore: () => explored("pivot_group=pull_request"),
  };
  const counts = () =>
    Object.fromEntries(
      Object.entries(reads).map(([name, read]) => {
        const asked = spyOn(db, "query");
        read();
        const count = asked.mock.calls.filter(([sql]) => !ENGINE_READ.test(String(sql))).length;
        asked.mockRestore();
        return [name, count];
      }),
    );
  readCommits(longBranch());
  // The first read of the flow also fills the cache of branch tips.
  reads.flow!();
  const few = counts();
  const goal = issue("More", "engine");
  for (let n = 0; n < 12; n++) {
    task(goal, `Late ${n}`, 18.5, 19, `late${n}`);
    review(`late${n}`, n % 2 === 0 ? "fail" : "pass", 19.5);
    if (n % 4 === 3) merged(2000 + n, `Late ${n}`, 20, 21, `late${n}`);
  }
  expect(counts()).toEqual(few);
});

test("an old address that names the feature branch opens Explore on its default", () => {
  const standard = web.explore.pivotOfAddress(new URLSearchParams());
  for (const old of ["pivot_group=feature", "pivot_split=feature", "pivot_group=feature&pivot_split=feature"]) {
    expect(web.explore.pivotOfAddress(new URLSearchParams(old))).toEqual(standard);
  }
});

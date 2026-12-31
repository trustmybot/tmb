// Each task is bound to at most one pull request, and the pull request's page and the issue's page read the same
// binding: by the commits a pull request holds where the record has them, else by when the task closed.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkDelivery } from "../../../src/dashboard/answers/index.ts";
import { type BindableTask, parseRunFilters, parseRunSort, pullRequestOfTask, RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { textOf } from "./html-text.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

// Imported by a computed path: the tests' tsconfig has no JSX setting for a .tsx import.
const { taskRow } = await import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "tasks", "taskRow.tsx"));

const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const HUMAN: Actor = { kind: "human" };
const REMOTE = "github.com/o/r";
const REPO = "tools";

let record: TestRecord;
let store: Store;
let db: Database;
let queries: RecordQueries;
let issue: string;
let feature: string;

const newIssue = (number: number, title: string) =>
  store.mirror.createMirrored(SYNCER, "issue", { title, body: "", repo_id: store.registerRepo(HUMAN, REPO), state: "open", remote: REMOTE, remote_id: `I${number}`, remote_url: `https://${REMOTE}/issues/${number}` });
const pullRequest = (number: number, fields: Record<string, unknown>) =>
  store.mirror.createMirrored(SYNCER, "pull_request", { url: `https://${REMOTE}/pull/${number}`, repo_id: store.registerRepo(HUMAN, REPO), state: "open", remote: REMOTE, remote_id: `P${number}`, link_source: "tmb", ...fields });
/** The time now, later than every time read before: an event's time cannot be set, so the order of the calls is the order in time. */
function now(): string {
  Bun.sleepSync(2);
  const at = new Date().toISOString();
  Bun.sleepSync(2);
  return at;
}
const times = new Map<string, string>();
/** A pull request of the feature branch, opened and merged now. */
function merged(number: number, fields: Record<string, unknown> = {}): string {
  const at = now();
  const id = pullRequest(number, { feature_id: feature, state: "merged", title: `Round ${number}`, remote_created_at: at, remote_merged_at: at, ...fields });
  times.set(id, at);
  return id;
}
const openTask = (title: string, fields: { issueId?: string; featureId?: string | null; state?: string } = {}) =>
  store.appendTask(PLANNER, { issueId: fields.issueId ?? issue, title, state: fields.state ?? "in_progress", repo: REPO, ...(fields.featureId === null ? {} : { featureId: fields.featureId ?? feature }) });
/** A task of the feature branch, done now with `commit`. */
function doneTask(title: string, commit: string, issueId = issue): string {
  const id = openTask(title, { issueId });
  now();
  store.updateTask(PLANNER, id, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: commit });
  return id;
}
const tasksOf = (pullRequestId: string) => queries.pullRequestDetail(pullRequestId)!.tasks.map((task) => task.id);
const groupsOf = (issueId: string) => (queries.issueDetail(issueId)!.task_groups as Array<{ pull_request: { id: string } | null; tasks: Array<{ id: string }> }>).map((group) => [group.pull_request?.id ?? null, group.tasks.map((task) => task.id)]);

beforeEach(() => {
  record = openRecord();
  ({ store } = record);
  store.registerRepo(HUMAN, REPO);
  issue = newIssue(5, "The goal");
  feature = store.createFeature(PLANNER, { name: "feat/long-lived", baseBranch: "dev", baseCommit: "base", repo: REPO });
  db = new Database(record.path, { readonly: true });
  queries = new RecordQueries(db);
});
afterEach(() => {
  db.close();
  record.close();
});

describe("the rule that binds a task to one pull request", () => {
  const task = (fields: Partial<BindableTask>): BindableTask => ({ id: "t", feature_id: "f", commit_sha: null, closed_at: null, ...fields });
  const pull = (name: string, endedAt: string | null, commits: string[] | null, state = endedAt === null ? "open" : "merged") => ({ name, state, ended_at: endedAt, commits_read: commits !== null, holds: (commit: string) => commits?.includes(commit) ?? false });
  const bound = (of: BindableTask, ...ofBranch: Array<ReturnType<typeof pull>>) => pullRequestOfTask(of, ofBranch)?.name ?? null;

  test("the earliest pull request whose commits hold the task's commit takes it, whatever the times say", () => {
    const closed = task({ commit_sha: "c1", closed_at: "2026-03-01T00:00:00Z" });
    expect(bound(closed, pull("first", "2026-01-01T00:00:00Z", ["c1"]), pull("second", "2026-04-01T00:00:00Z", ["c1", "c2"]))).toBe("first");
    expect(bound(closed, pull("first", "2026-04-01T00:00:00Z", ["c0"]), pull("second", "2026-05-01T00:00:00Z", ["c1"]))).toBe("second");
  });

  test("an earlier pull request whose commit list was not read takes it by time before a later one that holds the commit", () => {
    const closed = task({ commit_sha: "c1", closed_at: "2026-03-01T00:00:00Z" });
    expect(bound(closed, pull("unread", "2026-03-02T00:00:00Z", null), pull("second", "2026-05-01T00:00:00Z", ["c1"]))).toBe("unread");
    expect(bound(closed, pull("unread", "2026-02-01T00:00:00Z", null), pull("second", "2026-05-01T00:00:00Z", ["c1"]))).toBe("second");
  });

  test("with no commit list read, the earliest pull request that ended at or after the task closed takes it, the boundary included", () => {
    const first = pull("first", "2026-03-01T00:00:00Z", null);
    const second = pull("second", "2026-05-01T00:00:00.000Z", null);
    expect(bound(task({ closed_at: "2026-02-01T00:00:00Z" }), first, second)).toBe("first");
    expect(bound(task({ closed_at: "2026-03-01T00:00:00.000Z" }), first, second)).toBe("first");
    expect(bound(task({ closed_at: "2026-03-01T00:00:01Z" }), first, second)).toBe("second");
  });

  test("a task still open, or closed after the branch's last pull request ended, goes to the open pull request, else to none", () => {
    const ended = pull("ended", "2026-03-01T00:00:00Z", null);
    const open = pull("open", null, null);
    expect(bound(task({}), ended, open)).toBe("open");
    expect(bound(task({ closed_at: "2026-06-01T00:00:00Z" }), ended, open)).toBe("open");
    expect(bound(task({}), ended)).toBeNull();
    expect(bound(task({ closed_at: "2026-06-01T00:00:00Z" }), ended)).toBeNull();
    expect(bound(task({}))).toBeNull();
  });

  test("an open pull request never takes a task before one that holds its commit, and of two open ones the newest takes it", () => {
    const closed = task({ commit_sha: "c1", closed_at: "2026-02-01T00:00:00Z" });
    expect(bound(closed, pull("open", null, null), pull("holder", "2026-03-01T00:00:00Z", ["c1"]))).toBe("holder");
    expect(bound(task({}), pull("older", null, null), pull("newer", null, null))).toBe("newer");
  });

  test("an ended pull request whose whole commit list was read without the task's commit does not take it by time, while an open one still can", () => {
    const closed = task({ commit_sha: "c9", closed_at: "2026-02-01T00:00:00Z" });
    expect(bound(closed, pull("ended", "2026-03-01T00:00:00Z", ["c1"]))).toBeNull();
    expect(bound(closed, pull("ended", "2026-03-01T00:00:00Z", ["c1"]), pull("open", null, ["c1"]))).toBe("open");
  });

  test("one closed without merging takes a task only when no merged one and no open one does", () => {
    const work = task({ commit_sha: "c1", closed_at: "2026-02-01T00:00:00Z" });
    const dropped = pull("dropped", "2026-03-01T00:00:00Z", ["c1"], "closed");
    const unread = pull("dropped", "2026-03-01T00:00:00Z", null, "closed");
    for (const closed of [dropped, unread]) {
      expect(bound(work, closed)).toBe("dropped");
      expect(bound(work, closed, pull("open", null, null))).toBe("open");
      expect(bound(work, closed, pull("open", null, null), pull("merged", "2026-04-01T00:00:00Z", ["c1"]))).toBe("merged");
    }
    expect(bound(work, dropped, pull("merged", "2026-04-01T00:00:00Z", ["c2"]))).toBe("dropped");
  });
});

describe("a feature branch with two pull requests", () => {
  test("a task closed before the first merged shows only under the first, and one closed after only under the second", () => {
    const early = doneTask("Early", "c1");
    const first = merged(21);
    const late = doneTask("Late", "c2");
    const second = merged(22);
    expect(tasksOf(first)).toEqual([early]);
    expect(tasksOf(second)).toEqual([late]);
  });

  test("the commits a pull request holds decide over the times", () => {
    const early = doneTask("Early", "c1");
    const late = doneTask("Late", "c2");
    const first = merged(21);
    const second = merged(22);
    expect(tasksOf(first)).toEqual([early, late]);
    store.pullRequestCommits.recordCommits(SYNCER, first, ["c1"], false);
    store.pullRequestCommits.recordCommits(SYNCER, second, ["c1", "c2"], false);
    expect(tasksOf(first)).toEqual([early]);
    expect(tasksOf(second)).toEqual([late]);
  });

  test("a task still in progress, and one closed after the last merge, show under the open pull request, and under none when no pull request is open", () => {
    const first = merged(21);
    const running = openTask("Running");
    const after = doneTask("After the merge", "c3");
    expect(tasksOf(first)).toEqual([]);
    expect(groupsOf(issue)).toEqual([[null, [running, after]]]);
    const open = pullRequest(23, { feature_id: feature, remote_created_at: now() });
    expect(tasksOf(open)).toEqual([running, after]);
    expect(tasksOf(first)).toEqual([]);
  });

  test("the task's row on the list links the one pull request it is bound to, or says it is in none yet", () => {
    const task = doneTask("First", "c1");
    const factsOf = (id: string) => renderToStaticMarkup(taskRow(queries.tasks().find((row) => row.id === id)!).facts);
    expect(textOf(factsOf(task))).toContain("Not in a pull request yet");
    const id = merged(1);
    expect(factsOf(task)).toContain(`href="#/pulls/${id}"`);
    expect(textOf(factsOf(task))).toMatch(/#1.*merged/i);
    expect(textOf(factsOf(openTask("Later")))).toContain("Not in a pull request yet");
  });

  test("a task with no feature branch shows under its own pull request", () => {
    const alone = openTask("Alone", { featureId: null });
    const own = pullRequest(24, { task_id: alone });
    expect(tasksOf(own)).toEqual([alone]);
    expect(groupsOf(issue)).toEqual([[own, [alone]]]);
  });
});

describe("a pull request's page reads how each issue shares its tasks", () => {
  test("each issue carries its tasks here, its total across the record without the abandoned, and the other pull requests that ship the rest", () => {
    const other = newIssue(6, "A second goal");
    doneTask("Early", "c1");
    doneTask("Early too", "c2");
    doneTask("For the second goal", "c4", other);
    const first = merged(21);
    doneTask("Late", "c3");
    const second = merged(22);
    openTask("Given up", { state: "abandoned" });
    openTask("On no branch", { featureId: null });
    const detail = queries.pullRequestDetail(first)!;
    expect(detail.tasks.map((task) => task.title)).toEqual(["Early", "Early too", "For the second goal"]);
    expect(detail.issue_tasks).toEqual([
      {
        issue: { id: issue, title: "The goal", state: "open", status: null, status_category: null, priority: null },
        here: 2,
        total: 4,
        elsewhere: [{ id: second, number: 22, title: "Round 22", state: "merged", url: `https://${REMOTE}/pull/22`, draft: false, merged: true, opened_at: times.get(second)!, merged_at: times.get(second)!, tasks: 1 }],
        in_no_pull_request: 1,
      },
      { issue: { id: other, title: "A second goal", state: "open", status: null, status_category: null, priority: null }, here: 1, total: 1, elsewhere: [], in_no_pull_request: 0 },
    ]);
    expect(queries.pullRequestDetail(second)!.issue_tasks).toMatchObject([{ here: 1, total: 4, elsewhere: [{ id: first, number: 21, tasks: 2 }], in_no_pull_request: 1 }]);
  });

  test("an issue it closes with no task here still says where that issue's tasks ship, and a pull request tied to nothing has no entry", () => {
    doneTask("Early", "c1");
    const first = merged(21);
    const closing = pullRequest(30, { closes: JSON.stringify([5, 99]), closes_read: 1 });
    const detail = queries.pullRequestDetail(closing)!;
    expect(detail.tasks).toEqual([]);
    expect(detail.issue_tasks).toMatchObject([{ issue: { id: issue }, here: 0, total: 1, elsewhere: [{ id: first, tasks: 1 }], in_no_pull_request: 0 }]);
    expect(queries.pullRequestDetail(pullRequest(31, {}))!.issue_tasks).toEqual([]);
  });
});

describe("the Tasks page's Delivery filter", () => {
  const titles = (...deliveries: Array<"none" | "open" | "merged" | "closed">) => queries.tasks(undefined, deliveries).map((task) => task.title);
  beforeEach(() => {
    doneTask("Shipped", "c1");
    merged(21);
    openTask("Loose", { featureId: null });
    openTask("Given up", { featureId: null, state: "abandoned" });
    const dropped = openTask("Dropped", { featureId: null });
    store.updateTask(PLANNER, dropped, { commitSha: "c9" });
    pullRequest(22, { task_id: dropped, state: "closed", head_commit: "c9" });
    pullRequest(23, { task_id: openTask("Running", { featureId: null }) });
  });

  test("keeps the tasks whose one pull request is in the chosen state, any of several, and every task when none is chosen", () => {
    expect(titles("none")).toEqual(["Loose"]);
    expect(titles("open")).toEqual(["Running"]);
    expect(titles("merged")).toEqual(["Shipped"]);
    expect(titles("closed")).toEqual(["Dropped"]);
    expect(titles("open", "merged")).toEqual(["Shipped", "Running"]);
    expect(titles()).toHaveLength(5);
  });

  test("the Live and Overview tiles count the tasks its first choice lists", () => {
    expect(queries.attention.summary().tasks_in_no_pull_request).toBe(1);
    expect(queries.attention.liveWork("shop").tasks_in_no_pull_request).toBe(1);
  });
});

describe("an issue's page reads its tasks grouped by pull request", () => {
  test("one group for each pull request, oldest opened first, each task in the shape the pull request's page lists, and a last group for the tasks in none", () => {
    const loose = openTask("On no branch", { featureId: null });
    const early = doneTask("Early", "c1");
    const firstAt = now();
    const late = doneTask("Late", "c2");
    const second = merged(22);
    const first = pullRequest(21, { feature_id: feature, state: "merged", title: "Round 21", remote_created_at: firstAt, remote_merged_at: firstAt });
    const { task_groups } = queries.issueDetail(issue)!;
    expect(groupsOf(issue)).toEqual([[first, [early]], [second, [late]], [null, [loose]]]);
    const [group] = task_groups as Array<{ pull_request: unknown; tasks: unknown[] }>;
    expect(group!.pull_request).toEqual({ id: first, number: 21, title: "Round 21", state: "merged", url: `https://${REMOTE}/pull/21`, draft: false, merged: true, opened_at: firstAt, merged_at: firstAt });
    expect(group!.tasks).toEqual(queries.pullRequestDetail(first)!.tasks);
    expect(group!.tasks[0]).toMatchObject({ id: early, title: "Early", state: "done", commit_sha: "c1", maker: null, api: null, model: null, issue: { id: issue, title: "The goal", state: "open" } });
    expect(Date.parse((group!.tasks[0] as { closed_at: string }).closed_at)).toBeLessThan(Date.parse(firstAt));
  });

  test("a pull request that holds several of the issue's tasks is one group, on a branch with two merged pull requests whose commit lists were cut", () => {
    const early = [doneTask("One", "c1"), doneTask("Two", "c2"), doneTask("Three", "c3")];
    const first = merged(21, { link_source: "commit", base_branch: "dev" });
    store.pullRequestCommits.recordCommits(SYNCER, first, ["c1"], true);
    const late = [doneTask("Four", "c4"), doneTask("Five", "c5")];
    const second = merged(22);
    store.pullRequestCommits.recordCommits(SYNCER, second, ["c5"], true);
    expect(groupsOf(issue)).toEqual([[first, early], [second, late]]);
    expect(queries.pullRequestDetail(first)!.issue_tasks).toMatchObject([{ here: 3, total: 5, elsewhere: [{ id: second, tasks: 2 }], in_no_pull_request: 0 }]);
    expect(queries.pullRequestDetail(second)!.issue_tasks).toMatchObject([{ here: 2, total: 5, elsewhere: [{ id: first, tasks: 3 }], in_no_pull_request: 0 }]);
  });

  test("a pull request that closes the issue with none of its tasks has one group of no task, in its place by opening, and one that closes it and holds several is still one group", () => {
    const early = [doneTask("One", "c1"), doneTask("Two", "c2")];
    const holder = merged(21, { closes: JSON.stringify([5]), closes_read: 1 });
    const closingAt = now();
    const closing = pullRequest(30, { title: "Closes it", state: "merged", closes: JSON.stringify([5, 99]), closes_read: 1, remote_created_at: closingAt, remote_merged_at: closingAt });
    const late = [doneTask("Three", "c3"), doneTask("Four", "c4")];
    const second = merged(22);
    const loose = openTask("On no branch", { featureId: null });
    pullRequest(31, { closes: JSON.stringify([55]), closes_read: 1 });
    expect(groupsOf(issue)).toEqual([[holder, early], [closing, []], [second, late], [null, [loose]]]);
    const groups = queries.issueDetail(issue)!.task_groups as Array<{ closes_issue: boolean; [field: string]: unknown }>;
    expect(groups.map((group) => group.closes_issue)).toEqual([true, true, false, false]);
    expect(groups[1]).toEqual({
      pull_request: { id: closing, number: 30, title: "Closes it", state: "merged", url: `https://${REMOTE}/pull/30`, draft: false, merged: true, opened_at: closingAt, merged_at: closingAt },
      closes_issue: true,
      tasks: [],
    });
  });

  test("an issue with no task has a group for each pull request that closes it", () => {
    const empty = newIssue(7, "Empty");
    const closing = [40, 41].map((number) => pullRequest(number, { closes: JSON.stringify([7]), closes_read: 1, remote_created_at: now() }));
    expect(groupsOf(empty)).toEqual(closing.map((id) => [id, []]));
  });

  test("the pairs of issue and pull request are the same read from either page", () => {
    const issues = [issue, newIssue(6, "A second goal"), newIssue(7, "Closed with no task"), newIssue(8, "Cited by none"), newIssue(15, "Its number ends in another's")];
    const [goal, second] = issues as [string, string];
    for (const [title, commit, of] of [["One", "c1", goal], ["Two", "c2", goal], ["Three", "c3", second], ["Four", "c4", second]] as const) doneTask(title, commit, of);
    const first = merged(21, { closes: JSON.stringify([5]), closes_read: 1 });
    doneTask("Five", "c5");
    doneTask("Six", "c6");
    const later = merged(22, { closes: JSON.stringify([6, 7, 99]), closes_read: 1 });
    const givenUp = openTask("Given up", { issueId: second, featureId: null, state: "abandoned" });
    const own = pullRequest(23, { task_id: givenUp });
    const closing = pullRequest(24, { closes: JSON.stringify([5, 15]), closes_read: 1 });
    const pulls = [first, later, own, closing, pullRequest(25, {})];
    openTask("On no branch", { featureId: null });
    const fromIssues = issues.flatMap((id) => groupsOf(id).flatMap(([pull]) => (pull === null ? [] : [`${id} ${pull}`])));
    const fromPulls = pulls.flatMap((id) => queries.pullRequestDetail(id)!.issue_tasks.map((share) => `${share.issue.id} ${id}`));
    expect(fromIssues.sort()).toEqual(fromPulls.sort());
    expect(fromIssues).toEqual([[goal, first], [goal, later], [goal, closing], [second, first], [second, later], [second, own], [issues[2], later], [issues[4], closing]].map((pair) => pair.join(" ")).sort());
  });

  test("an issue with no task that no pull request closes has no group, and every task is in exactly one group", () => {
    expect(queries.issueDetail(newIssue(7, "Empty"))!.task_groups).toEqual([]);
    const done = doneTask("Early", "c1");
    merged(21);
    pullRequest(22, { feature_id: feature, remote_created_at: now() });
    const all = [done, openTask("Running"), openTask("On no branch", { featureId: null })];
    expect(groupsOf(issue).flatMap(([, tasks]) => tasks as string[]).sort()).toEqual([...all].sort());
  });
});

describe("what an issue's and a pull request's tasks used together", () => {
  const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "h" };
  const WORKER: Actor = { kind: "agent", role: "worker", host: "h" };
  const runOf = (by: Actor, tokens: number, fields: { taskId?: string; role: string }) => {
    const id = store.appendRun(by, { ...fields, startedAt: now() });
    const writable = new Database(record.path);
    writable.query("UPDATE runs SET cost = ? WHERE id = ?").run(JSON.stringify([{ model: "opus", inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }]), id);
    writable.close();
    return id;
  };

  test("counts a review of several tasks once, though each task's own total holds it", () => {
    const [one, two] = [doneTask("One", "c1"), doneTask("Two", "c2")];
    runOf(WORKER, 100, { taskId: one, role: "worker" });
    runOf(WORKER, 20, { taskId: two, role: "worker" });
    store.appendReview(REVIEWER, { featureId: feature, commitSha: "c2", verdict: "pass", findings: [], runId: runOf(REVIEWER, 3000, { role: "reviewer" }) });
    const pull = merged(21);
    const detail = queries.pullRequestDetail(pull)!;
    expect(detail.tasks.map(({ tokens }) => tokens.total)).toEqual([3100, 3020]);
    expect(detail.tasks_usage.tokens).toEqual({ total: 3120, runs: 3, notMeasured: 0 });
    expect(detail.tasks_usage.amount.runs).toBe(3);
    expect(queries.issueDetail(issue)!.tasks_usage).toEqual(detail.tasks_usage);
  });

  test("is of no run on an issue with no task", () => {
    expect(queries.issueDetail(newIssue(7, "Empty"))!.tasks_usage).toMatchObject({ tokens: { total: null, runs: 0, notMeasured: 0 }, amount: { totals: [] } });
  });
});

describe("work on a feature branch is told by what it delivers", () => {
  const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "h" };
  const NEWEST_FIRST = { filters: parseRunFilters(new URLSearchParams()), sort: parseRunSort(new URLSearchParams()), offset: 0 };
  /** A review of the whole branch at `commit`, which fails, by a run of its own. */
  const failedReview = (commit: string) => {
    const run = store.appendRun(REVIEWER, { role: "reviewer", startedAt: now() });
    store.appendReview(REVIEWER, { featureId: feature, commitSha: commit, verdict: "fail", findings: [], runId: run });
    return run;
  };
  const deliveryOfRun = (run: string) => (queries.runList(NEWEST_FIRST).rows.find(({ row }) => (row as { id: string }).id === run)!.row as { delivery?: WorkDelivery }).delivery;
  const attention = (tip: string) => new RecordQueries(db, () => () => tip).attention.needsAttention(record.dir).filter((entry) => entry.cause === "review_failed").map((entry) => entry.delivery);

  test("by the pull request its tasks are in, and while one is in none, by the issues of those", () => {
    const other = newIssue(6, "A second goal");
    doneTask("One", "c1");
    doneTask("Two", "c2", other);
    const early = failedReview("c2");
    const inNone = { pull_request: null, issues: [{ id: issue, title: "The goal" }, { id: other, title: "A second goal" }], tasks: 2 };
    expect(deliveryOfRun(early)).toEqual(inNone);
    expect(attention("c2")).toEqual([inNone]);
    const first = merged(21);
    expect(deliveryOfRun(early)).toMatchObject({ pull_request: { id: first, title: "Round 21" }, issues: [], tasks: 2 });
    expect(attention("c2")).toMatchObject([{ pull_request: { id: first } }]);
    openTask("Three");
    expect(attention("c2")).toMatchObject([{ pull_request: null, issues: [{ id: issue }], tasks: 3 }]);
    expect(deliveryOfRun(early)).toMatchObject({ pull_request: { id: first }, tasks: 2 });
    const open = pullRequest(22, { feature_id: feature, remote_created_at: now() });
    expect(attention("c2")).toMatchObject([{ pull_request: { id: open } }]);
  });

  test("a run on one task has none", () => {
    const run = store.appendRun(REVIEWER, { role: "reviewer", taskId: openTask("One"), startedAt: now() });
    expect(deliveryOfRun(run)).toBeUndefined();
  });

  test("a running review of the whole branch carries it on the Overview's Live Activity and on the Live page, and names no feature branch there", () => {
    doneTask("One", "c1");
    doneTask("Two", "c2");
    const first = merged(21);
    const run = store.appendRun(REVIEWER, { role: "reviewer", featureId: feature, startedAt: now() });
    const [live] = queries.attention.liveWork("shop").runs;
    expect(live).toMatchObject({ id: run, delivery: { pull_request: { id: first }, tasks: 2 } });
    expect(live).not.toHaveProperty("feature_id");
    expect(queries.attention.liveActivity()).toMatchObject([{ id: run, delivery: { pull_request: { id: first }, tasks: 2 } }]);
  });
});

/** How many statements the read runs over the record. */
const statements = (read: (counted: RecordQueries) => unknown) => {
  const counted = new Database(record.path, { readonly: true });
  let count = 0;
  const query = counted.query.bind(counted);
  counted.query = ((sql: string) => ((count += 1), query(sql))) as typeof counted.query;
  read(new RecordQueries(counted));
  counted.close();
  return count;
};

describe("the binding costs the same number of reads whatever the number of tasks", () => {
  test("a pull request's page and an issue's page, the Tasks list and the Live page run as many statements for twenty tasks as for two", () => {
    for (const n of [1, 2]) doneTask(`Task ${n}`, `c${n}`);
    const open = pullRequest(21, { feature_id: feature });
    const both = () => [statements((counted) => counted.pullRequestDetail(open)), statements((counted) => counted.issueDetail(issue)), statements((counted) => counted.tasks()), statements((counted) => counted.attention.liveWork("shop")), statements((counted) => counted.pullRequests())];
    const few = both();
    for (let n = 3; n <= 20; n += 1) doneTask(`Task ${n}`, `c${n}`);
    expect(tasksOf(open)).toHaveLength(20);
    expect(few.every((count) => count > 0)).toBe(true);
    expect(both()).toEqual(few);
  });

  test("the commits held are read by pull request, not by each pair of commit and pull request", () => {
    const asked: string[] = [];
    const watched = new Database(record.path, { readonly: true });
    const query = watched.query.bind(watched);
    watched.query = ((sql: string) => (asked.push(sql), query(sql))) as typeof watched.query;
    doneTask("One", "c1");
    merged(21);
    new RecordQueries(watched).tasks();
    const plan = (watched.query(`EXPLAIN QUERY PLAN ${asked.find((sql) => sql.includes("FROM pull_request_commits"))}`).all("[]", "[]") as Array<{ detail: string }>).map(({ detail }) => detail).join("; ");
    watched.close();
    expect(plan).toMatch(/pull_request_commits USING .*\(pull_request_id=\?\)/);
  });

  test("three pinned tasks run as many statements as one, a branch review that covers them read once", () => {
    const tasks = [1, 2, 3].map((n) => doneTask(`Task ${n}`, `c${n}`));
    merged(21);
    const run = store.appendRun(PLANNER, { role: "reviewer", startedAt: now() });
    store.appendReview(PLANNER, { featureId: feature, commitSha: "c3", verdict: "pass", findings: [], runId: run });
    const pin = (ids: string[]) => store.recordSettingChange(HUMAN, { key: "pins.tasks", repo: REPO, oldValue: null, newValue: JSON.stringify(ids.map((id) => ({ kind: "task", id, at: "2026-12-20T10:00:00.000Z" }))) });
    pin(tasks.slice(0, 1));
    const one = statements((counted) => counted.pins("tasks", REPO));
    pin(tasks);
    expect(statements((counted) => counted.pins("tasks", REPO))).toBe(one);
    expect(queries.pins("tasks", REPO).pins.map((pinned) => pinned.row)).toEqual(tasks.map((id) => queries.tasks().find((task) => task.id === id)!));
  });
});

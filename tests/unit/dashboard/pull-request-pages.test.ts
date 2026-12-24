// The Pull Requests list and a pull request's page over a seeded record: what each row says it is tied to and how
// its checks stand, what each filter keeps, and which pull request a task shows.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { type PullRequestRow, RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const VIEWS = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views");
const { PULL_REQUEST_COLUMNS, PULL_REQUEST_FILTERS, matchesPullRequest } = await import(path.join(VIEWS, "pulls", "PullRequestsView.tsx"));
const { CommitList, PullRequestPage } = await import(path.join(VIEWS, "pulls", "PullRequestView.tsx"));
const { Markdown } = await import(path.join(VIEWS, "..", "ui", "index.ts"));
const { TaskSidebar } = await import(path.join(VIEWS, "tasks", "TaskSidebar.tsx"));
const { TASK_COLUMNS } = await import(path.join(VIEWS, "tasks", "TasksView.tsx"));
const { applyFilters } = await import(path.join(VIEWS, "..", "shared", "index.ts"));

const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const HUMAN: Actor = { kind: "human" };
const REMOTE = "github.com/o/r";

type AnyRow = Record<string, unknown>;
const words = (element: ReactElement) => renderToStaticMarkup(element).replaceAll(/<[^>]*>/g, "|").replaceAll(/\|+/g, "|");
const cellWords = (columns: Array<{ key: string; cell: (row: AnyRow) => unknown }>, key: string, row: AnyRow) =>
  words(createElement("p", null, columns.find((c) => c.key === key)!.cell(row) as ReactElement)).replace(/^\||\|$/g, "");

let record: TestRecord;
let store: Store;
let db: Database;
let queries: RecordQueries;
let ids: { issue: string; ownTask: string; branchTask: string; plainTask: string; feature: string; task: string; branch: string; issueOnly: string; nothing: string; unread: string };

function pullRequest(number: number, fields: AnyRow): string {
  return store.mirror.createMirrored(SYNCER, "pull_request", { url: `https://${REMOTE}/pull/${number}`, repo_id: store.registerRepo(HUMAN, "tools"), state: "open", remote: REMOTE, remote_id: `P${number}`, ...fields });
}

beforeEach(() => {
  record = openRecord();
  ({ store } = record);
  store.registerRepo(HUMAN, "shop");
  const repo = "tools";
  const repoId = store.registerRepo(HUMAN, repo);
  const issue = store.mirror.createMirrored(SYNCER, "issue", { title: "The goal", body: "", repo_id: repoId, state: "open", remote: REMOTE, remote_id: "I5", remote_url: `https://${REMOTE}/issues/5` });
  const feature = store.createFeature(PLANNER, { name: "feat/charts", baseBranch: "dev", baseCommit: "base", repo });
  const task = (title: string, featureId?: string) => store.appendTask(PLANNER, { issueId: issue, title, featureId, state: "in_progress", repo });
  const [ownTask, branchTask, plainTask] = [task("Own pull request", feature), task("On the branch", feature), task("Alone")];
  ids = {
    issue, ownTask, branchTask, plainTask, feature,
    task: pullRequest(11, { task_id: ownTask, link_source: "tmb", checks: "failure", author: "ada", closes: JSON.stringify([5, 99]), closes_read: 1, head_commit: "abcdef1234567" }),
    branch: pullRequest(12, { feature_id: feature, link_source: "tmb", checks: "success", draft: 1 }),
    issueOnly: pullRequest(13, { closes: JSON.stringify([5]), closes_read: 1, state: "merged", checks: "pending" }),
    nothing: pullRequest(14, { state: "closed", closes_read: 1 }),
    unread: pullRequest(15, { closes: "[]", closes_read: 0 }),
  };
  store.recordFailedChecks(SYNCER, ids.task, [
    { remoteId: "lint", name: "lint", headCommit: "abcdef1234567", conclusion: "failure", endedAt: "2026-12-20T10:00:00Z", url: "https://ci.example/lint" },
    { remoteId: "test", name: "test", headCommit: "1234567abcdef", conclusion: "timed_out", endedAt: "2026-12-20T09:00:00Z", url: null },
  ]);
  store.recordFailedChecks(SYNCER, ids.branch, [{ remoteId: "old", name: "old", headCommit: "fff", conclusion: "failure", endedAt: null, url: null }]);
  db = new Database(record.path, { readonly: true });
  queries = new RecordQueries(db);
});
afterEach(() => {
  db.close();
  record.close();
});

/** The commits before their own read has answered. */
const READING = { data: undefined, error: null };
const page = (id: string) => renderToStaticMarkup(createElement(PullRequestPage, { detail: queries.pullRequestDetail(id), commits: READING }));
const taskRow = (id: string) => queries.tasks().find((task) => task.id === id)!;

describe("the Pull Requests list", () => {
  test("shows every pull request the record holds, each with its state, checks and what it is linked to in words", () => {
    const shown = queries.pullRequests().map((row) => ["title", "state", "checks", "linked_to"].map((key) => cellWords(PULL_REQUEST_COLUMNS, key, row)));
    expect(shown).toEqual([
      ["o/r#11", "Open", "Failed|(2)", "Own pull request"],
      ["o/r#12", "Draft", "Passed|1 failed check recorded", "feat/charts"],
      ["o/r#13", "Merged", "Pending", "Issue only"],
      ["o/r#14", "Closed", "—", "No task or feature branch recorded"],
      ["o/r#15", "Open", "—", "Not read yet"],
    ]);
  });

  test("shows the stored title over its repo and number, and search finds it by either", () => {
    const titled = pullRequest(20, { title: "Draw the burn-up chart" });
    const row = queries.pullRequests().find((pull) => pull.id === titled)!;
    expect(cellWords(PULL_REQUEST_COLUMNS, "title", row)).toBe("Draw the burn-up chart|o/r#20");
    const found = (needle: string) => queries.pullRequests().filter((pull) => matchesPullRequest(pull, needle)).map((pull) => pull.id);
    expect(found("burn-up")).toEqual([titled]);
    expect(found("o/r#20")).toEqual([titled]);
    expect(found("o/r#11")).toEqual([ids.task]);
  });

  test("shows a titled row's repo and number once: in the Remote column, and under the title only while that column is hidden", () => {
    const titled = pullRequest(20, { title: "Draw the burn-up chart" });
    const row = queries.pullRequests().find((pull) => pull.id === titled)!;
    const remote = PULL_REQUEST_COLUMNS.find((c: { key: string }) => c.key === "url");
    expect(remote.hideBelow).toBe("md");
    expect(cellWords(PULL_REQUEST_COLUMNS, "url", row)).toContain("o/r#20");
    const title = renderToStaticMarkup(PULL_REQUEST_COLUMNS.find((c: { key: string }) => c.key === "title").cell(row));
    expect(title).toMatch(/<span class="[^"]*@min-\[48rem\]:hidden[^"]*">o\/r#20<\/span>/);
  });

  test("each filter keeps the right rows, alone and combined", () => {
    const kept = (choice: Record<string, string[]>) => applyFilters(queries.pullRequests(), PULL_REQUEST_FILTERS, choice).map((row: PullRequestRow) => row.id);
    for (const [state, id] of [["draft", ids.branch], ["merged", ids.issueOnly], ["closed", ids.nothing]]) expect(kept({ state: [state!] })).toEqual([id!]);
    expect(kept({ state: ["open"] })).toEqual([ids.task, ids.unread]);
    for (const [linked, id] of [["task", ids.task], ["feature", ids.branch], ["issue", ids.issueOnly], ["unread", ids.unread], ["nothing", ids.nothing]]) expect(kept({ linked_to: [linked!] })).toEqual([id!]);
    expect(kept({ failed_check: ["yes"] })).toEqual([ids.task, ids.branch]);
    expect(kept({ failed_check: ["no"] })).toEqual([ids.issueOnly, ids.nothing, ids.unread]);
    expect(kept({ failed_check: ["yes"], state: ["draft"] })).toEqual([ids.branch]);
  });

  test("links each row to its page on GitHub, and no cell of any row is a control that changes the pull request", () => {
    const rows = queries.pullRequests();
    const cells = (row: AnyRow) => PULL_REQUEST_COLUMNS.map((column: { cell: (row: AnyRow) => ReactElement }) => renderToStaticMarkup(createElement("p", null, column.cell(row))));
    const remote = PULL_REQUEST_COLUMNS.findIndex((c: { key: string }) => c.key === "url");
    expect(rows.map((row) => /<a\b[^>]*href="([^"]*)"/.exec(cells(row)[remote]!)?.[1])).toEqual([11, 12, 13, 14, 15].map((number) => `https://${REMOTE}/pull/${number}`));
    for (const row of rows) expect(cells(row).join("")).not.toMatch(/<(button|input|textarea|select|form)\b/);
  });

  test("narrows to a repo, and a merge known only from the feature branch reads as merged", () => {
    expect(queries.pullRequests("shop")).toEqual([]);
    expect(queries.pullRequests("tools")).toHaveLength(5);
    store.updateFeature(PLANNER, ids.feature, { state: "merged" });
    expect(queries.pullRequests().find((row) => row.id === ids.branch)!.state).toBe("merged");
  });
});

describe("a pull request's page", () => {
  test("shows its failed checks with the commit each ran on, the issues it closes and its task", () => {
    const markup = page(ids.task);
    for (const text of ["lint", "Failure", "Timed out", "View on GitHub", "Own pull request", "The goal", "Issue #99, not in this record"]) expect(markup).toContain(text);
    for (const commit of ["abcdef1234567", "1234567abcdef"]) expect(markup).toContain(`title="${commit}"`);
    for (const href of [`https://${REMOTE}/pull/11`, `https://${REMOTE}/issues/99`, "https://ci.example/lint", `#/tasks/${ids.ownTask}`, `#/issues/${ids.issue}`]) expect(markup).toContain(`href="${href}"`);
  });

  test("shows its feature branch with that branch's tasks, and says so when it has neither", () => {
    const markup = page(ids.branch);
    expect(markup).toContain("feat/charts");
    for (const task of [ids.ownTask, ids.branchTask]) expect(markup).toContain(`href="#/tasks/${task}"`);
    expect(markup).not.toContain(`href="#/tasks/${ids.plainTask}"`);
    expect(page(ids.nothing)).toContain("No task or feature branch recorded");
    expect(queries.pullRequestDetail("no-such-id")).toBeNull();
  });

  test("says its closing issues are not read yet until the record holds them as read, whatever list it holds", () => {
    const NOT_READ = "The issues it closes have not been read yet";
    const neverRead = pullRequest(16, {});
    const stale = pullRequest(17, { closes: JSON.stringify([5]), closes_read: 0 });
    for (const id of [ids.unread, neverRead, stale]) {
      expect(page(id)).toContain(NOT_READ);
      const row = queries.pullRequests().find((pull) => pull.id === id)!;
      expect([row.closes, row.linked_to]).toEqual([null, "unread"]);
    }
    expect(page(ids.nothing)).toContain("It closes no issue");
    expect(page(ids.nothing)).not.toContain(NOT_READ);
  });

  test("closed without merging, it shows the closed pull request icon and the word, on the list and its page; merged shows the merge icon", () => {
    for (const [id, icon, word] of [[ids.nothing, "git-pull-request-closed", "Closed"], [ids.issueOnly, "git-merge", "Merged"]] as const) {
      const row = queries.pullRequests().find((pull) => pull.id === id)!;
      const cell = renderToStaticMarkup(PULL_REQUEST_COLUMNS.find((c: { key: string }) => c.key === "state").cell(row));
      for (const markup of [cell, page(id)]) {
        expect(markup).toContain(`octicon-${icon}`);
        expect(markup).toContain(word);
        expect(markup).not.toContain("octicon-issue-closed");
      }
    }
  });

  test("is headed by its title, with its branches, its times and its author, and by its repo and number when no title is stored", () => {
    const id = pullRequest(21, { title: "Draw the chart", head_branch: "feat/draw", base_branch: "dev", state: "merged", author: "ada", remote_created_at: "2026-12-19T10:00:00Z", remote_merged_at: "2026-12-20T10:00:00Z" });
    const markup = page(id);
    expect(markup).toMatch(/<h2[^>]*>Draw the chart<\/h2>/);
    for (const text of ["o/r#21", "feat/draw → dev", "by ada", "merged <", "2026-12-19T10:00:00Z", "2026-12-20T10:00:00Z"]) expect(markup).toContain(text);
    const bare = page(ids.nothing);
    expect(bare).toMatch(/<h2[^>]*>o\/r#14<\/h2>/);
    for (const text of [" → ", "merged <"]) expect(bare).not.toContain(text);
  });

  test("shows its stored description first, drawn by the shared Markdown component", () => {
    const body = "## Why\n\n- [x] done\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```\ncode\n```\n\n[docs](https://example.com/docs)";
    const markup = page(pullRequest(25, { body }));
    expect(markup).toContain(renderToStaticMarkup(createElement(Markdown, null, body)));
    expect(markup.indexOf(">Description</h3>")).toBeGreaterThan(-1);
    expect(markup.indexOf(">Description</h3>")).toBeLessThan(markup.indexOf(">Commits</h3>"));
    expect(markup).not.toContain("No description provided.");
  });

  test("says in one sentence that no description is stored, for a missing, empty or blank one, and names no backfill command", () => {
    const shown = (id: string) => words(createElement(PullRequestPage, { detail: queries.pullRequestDetail(id), commits: READING }));
    const NONE_STORED = "|No description is stored for this pull request. Either it has none on GitHub, or tmb has not read it since it began keeping descriptions.|";
    for (const markup of [shown(ids.nothing), shown(pullRequest(26, { body: "" })), shown(pullRequest(27, { body: " \n" }))]) {
      expect(markup).toContain(NONE_STORED);
      for (const gone of ["backfill", "not stored for this pull request yet", "No description provided."]) expect(markup).not.toContain(gone);
    }
  });

  test("shows its size in signs and numbers, zeros included, and nothing unless all three are stored", () => {
    expect(page(pullRequest(28, { additions: 1120, deletions: 34, changed_files: 7 }))).toContain(">+1,120 −34 in 7 files<");
    expect(page(pullRequest(29, { additions: 0, deletions: 0, changed_files: 1 }))).toContain(">+0 −0 in 1 file<");
    for (const id of [ids.nothing, pullRequest(30, { additions: 3, deletions: 1 })]) expect(page(id)).not.toMatch(/ in [\d,]+ files?</);
  });

  test("the list's rows leave the description out", () => {
    pullRequest(31, { body: "Long text" });
    for (const row of queries.pullRequests()) expect(row).not.toHaveProperty("body");
  });

  const listed = (read: AnyRow) => words(createElement(CommitList, { read: { commits: [], total: 0, stored_count: null, missing: null, ...read } }));
  const commit = (fields: AnyRow) => ({ sha: "0123456789abcdef0123456789abcdef01234567", subject: "Draw it", author: "Ada", committed_at: "2026-12-20T10:00:00Z", task_id: null, task_title: null, ...fields });

  test("lists its commits with hash, subject, author, time and task, and says so for one with no task", () => {
    const read = { commits: [commit({ task_id: ids.ownTask, task_title: "Own pull request" }), commit({ subject: "By hand" })], total: 2, stored_count: 2, missing: null };
    const markup = renderToStaticMarkup(createElement(CommitList, { read }));
    for (const text of ["0123456", "Draw it", "Ada", "2026-12-20T10:00:00Z", `href="#/tasks/${ids.ownTask}"`, "By hand", "No task recorded"]) expect(markup).toContain(text);
    expect(markup).not.toContain("Showing the first");
  });

  test("says how many of its commits a cut list shows", () => {
    expect(listed({ commits: [commit({})], total: 1300 })).toContain("Showing the first 1 of 1,300");
  });

  test("says in words why there are no commits, with the stored count when there is one", () => {
    expect(listed({ missing: "not_stored" })).toBe("|Commits are not stored for this pull request.|");
    expect(listed({ missing: "not_in_clone", stored_count: 12 })).toBe("|Commits are not in the local clone of this repository.|GitHub counts 12 commits.|");
    expect(listed({ missing: "not_in_clone", stored_count: 1 })).toContain("GitHub counts 1 commit.");
    expect(listed({})).toContain("The base branch already holds every commit");
  });

  test("renders the rest while its commits load and when their read fails", () => {
    const detail = queries.pullRequestDetail(ids.task);
    for (const [commits, shown] of [[READING, "Loading…"], [{ data: undefined, error: new Error("no answer") }, "no answer"]] as const) {
      const text = words(createElement(PullRequestPage, { detail, commits }));
      for (const part of [shown, "Failed Checks", "The goal"]) expect(text).toContain(part);
    }
  });

  test("says how it was linked to its work, and nothing when it is linked to none", () => {
    const byCommit = pullRequest(22, { task_id: ids.plainTask, link_source: "commit" });
    const byName = pullRequest(23, { feature_id: ids.feature, link_source: "branch_name" });
    expect(page(ids.task)).toContain("Task, recorded by tmb");
    expect(page(byCommit)).toContain("Task, matched by commit");
    expect(page(byName)).toContain("Feature branch, matched by branch name");
    for (const id of [ids.nothing, ids.issueOnly]) expect(page(id)).not.toContain("Linked To");
  });

  test("says auto-merge is on with its method, and nothing when it is off or not stored", () => {
    const on = pullRequest(24, { auto_merge: "squash" });
    expect(words(createElement(PullRequestPage, { detail: queries.pullRequestDetail(on), commits: READING }))).toContain("Auto-merge|on (squash)|");
    expect(page(ids.task)).not.toContain("Auto-merge");
  });

  test("offers no control that changes it: its only buttons sort the failed checks", () => {
    const markup = page(ids.task);
    expect(markup).not.toMatch(/<(input|textarea|select|form)\b/);
    expect([...markup.matchAll(/<button\b[^>]*>/g)].every(([button]) => button.includes("data-sort-target"))).toBe(true);
  });
});

describe("a task's pull request", () => {
  const sidebar = (id: string) => renderToStaticMarkup(createElement(TaskSidebar, { task: queries.taskDetail(id)!.task }));

  test("is its own when it has one, else its feature branch's, labelled so on the list and on its page", () => {
    for (const [task, label, other, pull] of [
      [ids.ownTask, "Task pull request", "Feature branch pull request", ids.task],
      [ids.branchTask, "Feature branch pull request", "Task pull request", ids.branch],
    ] as const) {
      const inList = renderToStaticMarkup(TASK_COLUMNS.find((c: { key: string }) => c.key === "title").cell(taskRow(task)));
      for (const markup of [inList, sidebar(task)]) {
        expect(markup).toContain(label);
        expect(markup).not.toContain(other);
        expect(markup).toContain(`href="#/pulls/${pull}"`);
      }
    }
  });

  test("is never one linked by its commit or branch name alone, whose merge is not the feature branch's", () => {
    const byCommit = pullRequest(18, { task_id: ids.plainTask, link_source: "commit" });
    const byName = pullRequest(19, { feature_id: ids.feature, link_source: "branch_name" });
    store.updateFeature(PLANNER, ids.feature, { state: "merged" });
    expect(taskRow(ids.plainTask).pull_request).toBeNull();
    expect(taskRow(ids.branchTask).pull_request).toMatchObject({ id: ids.branch, state: "merged" });
    const rowOf = (id: string) => queries.pullRequests().find((row) => row.id === id)!;
    expect(rowOf(byCommit)).toMatchObject({ linked_to: "task", state: "open" });
    expect(rowOf(byName)).toMatchObject({ linked_to: "feature", state: "open" });
  });

  test("is not shown on a task that has none", () => {
    expect(taskRow(ids.plainTask).pull_request).toBeNull();
    expect(sidebar(ids.plainTask)).not.toContain("pull request");
  });
});

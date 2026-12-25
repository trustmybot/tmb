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
import { textOf } from "./html-text.ts";
import type { FoldReport } from "./issue-group-fold-render.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const VIEWS = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views");
const { PULL_REQUEST_COLUMNS, PULL_REQUEST_FILTERS, matchesPullRequest } = await import(path.join(VIEWS, "pulls", "PullRequestsView.tsx"));
const { issueGroups, PullRequestPage } = await import(path.join(VIEWS, "pulls", "PullRequestView.tsx"));
const { TimelineSection } = await import(path.join(VIEWS, "tasks", "TimelineSection.tsx"));
const { Markdown } = await import(path.join(VIEWS, "..", "ui", "index.ts"));
const { TaskSidebar } = await import(path.join(VIEWS, "tasks", "TaskSidebar.tsx"));
const { TASK_COLUMNS } = await import(path.join(VIEWS, "tasks", "TasksView.tsx"));
const { applyFilters, MayComeFrom, shareLine, TaskRow, tasksSummary } = await import(path.join(VIEWS, "..", "shared", "index.ts"));

const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const HUMAN: Actor = { kind: "human" };
const REMOTE = "github.com/o/r";

type AnyRow = Record<string, unknown>;
const words = (element: ReactElement) => textOf(renderToStaticMarkup(element), "|").replaceAll(/\|+/g, "|");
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

const page = (id: string) => renderToStaticMarkup(createElement(PullRequestPage, { detail: queries.pullRequestDetail(id) }));
/** Sets what no store operation of these tests sets, such as a run's model or a task's commit. */
function write(sql: string, ...params: string[]): void {
  const writable = new Database(record.path);
  writable.query(sql).run(...params);
  writable.close();
}
const taskRow = (id: string) => queries.tasks().find((task) => task.id === id)!;

describe("the Pull Requests list", () => {
  test("shows every pull request the record holds, each with its state, checks and what it is linked to in words", () => {
    const shown = queries.pullRequests().map((row) => ["title", "state", "checks", "linked_to"].map((key) => cellWords(PULL_REQUEST_COLUMNS, key, row)));
    expect(shown).toEqual([
      ["o/r#11", "Open", "Failed|(2)", "The goal|and 1 more|Own pull request"],
      ["o/r#12", "Draft", "Passed|1 failed check recorded", "The goal"],
      ["o/r#13", "Merged", "Pending", "The goal"],
      ["o/r#14", "Closed", "—", "Nothing"],
      ["o/r#15", "Open", "—", "Not read yet"],
    ]);
  });

  test("names and links the first issue a row closes or its tasks serve with how many more, one the record does not hold by its number, and nothing when there is none", () => {
    const linkedCell = (id: string) => renderToStaticMarkup(createElement("p", null, PULL_REQUEST_COLUMNS.find((c: { key: string }) => c.key === "linked_to").cell(queries.pullRequests().find((row) => row.id === id)!)));
    for (const id of [ids.task, ids.branch, ids.issueOnly]) expect(linkedCell(id)).toContain(`<a href="#/issues/${ids.issue}" title="The goal"`);
    const absent = linkedCell(pullRequest(50, { closes: JSON.stringify([99]), closes_read: 1 }));
    expect(absent).toContain(`href="https://${REMOTE}/issues/99"`);
    expect(textOf(absent)).toContain("#99, not in this record");
    const empty = store.createFeature(PLANNER, { name: "feat/empty", baseBranch: "dev", baseCommit: "base", repo: "tools" });
    expect(textOf(linkedCell(pullRequest(51, { feature_id: empty, link_source: "tmb", closes_read: 1 })))).toBe("Nothing");
    const second = store.mirror.createMirrored(SYNCER, "issue", { title: "A second goal", body: "", repo_id: store.registerRepo(HUMAN, "tools"), state: "open", remote: REMOTE, remote_id: "I6", remote_url: `https://${REMOTE}/issues/6` });
    store.appendTask(PLANNER, { issueId: second, title: "For the second goal", featureId: ids.feature, state: "in_progress", repo: "tools" });
    expect(textOf(linkedCell(ids.branch), "|").replaceAll(/\|+/g, "|")).toBe("|The goal|and 1 more|");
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
    for (const [linked, id] of [["task", ids.task], ["unread", ids.unread], ["nothing", ids.nothing]]) expect(kept({ linked_to: [linked!] })).toEqual([id!]);
    expect(kept({ linked_to: ["issue"] })).toEqual([ids.branch, ids.issueOnly]);
    expect(kept({ failed_check: ["yes"] })).toEqual([ids.task, ids.branch]);
    expect(kept({ failed_check: ["no"] })).toEqual([ids.issueOnly, ids.nothing, ids.unread]);
    expect(kept({ failed_check: ["yes"], state: ["draft"] })).toEqual([ids.branch]);
  });

  test("no cell, filter choice or search of the list names a feature branch", () => {
    const rows = queries.pullRequests();
    const cells = rows.flatMap((row) => PULL_REQUEST_COLUMNS.map((column: { cell: (row: AnyRow) => ReactElement }) => renderToStaticMarkup(createElement("p", null, column.cell(row))))).join("");
    for (const gone of ["feat/charts", "feature=", "octicon-git-branch"]) expect(cells).not.toContain(gone);
    const linkedTo = PULL_REQUEST_FILTERS.find((field: { key: string }) => field.key === "linked_to");
    expect(linkedTo.order.map(linkedTo.name)).toEqual(["Task", "Issue", "Not read yet", "Nothing"]);
    expect(rows.filter((row) => matchesPullRequest(row, "feat/charts"))).toEqual([]);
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
    for (const text of ["lint", "Failure", "Timed out", "View on GitHub", "Own pull request", "The goal", "#99, not in this record"]) expect(markup).toContain(text);
    for (const commit of ["abcdef1234567", "1234567abcdef"]) expect(markup).toContain(`title="${commit}"`);
    for (const href of [`https://${REMOTE}/pull/11`, `https://${REMOTE}/issues/99`, "https://ci.example/lint", `#/tasks/${ids.ownTask}`, `#/issues/${ids.issue}`]) expect(markup).toContain(`href="${href}"`);
  });

  test("shows its tasks, and its head branch once, as plain text in the header; it says so when it has no task and no issue", () => {
    const markup = page(ids.branch);
    const titled = page(pullRequest(32, { feature_id: ids.feature, link_source: "tmb", head_branch: "feat/charts", base_branch: "dev" }));
    for (const [html, text] of [[markup, "feat/charts"], [titled, "feat/charts → dev"]] as const) {
      expect(html.split("feat/charts")).toHaveLength(2);
      expect(html.slice(0, html.indexOf(">Description</h3>"))).toContain(`<span class="font-mono text-xs break-all">${text}</span>`);
      for (const gone of ["data-feature-branch", "octicon-git-branch", "feature=", "Feature branch"]) expect(html).not.toContain(gone);
    }
    for (const task of [ids.ownTask, ids.branchTask]) expect(markup).toContain(`href="#/tasks/${task}"`);
    expect(markup).not.toContain(`href="#/tasks/${ids.plainTask}"`);
    expect(page(ids.nothing)).toContain("No task or issue recorded");
    expect(queries.pullRequestDetail("no-such-id")).toBeNull();
  });

  test("draws no timeline without a linked issue or a task, its feature branch's included", () => {
    const empty = store.createFeature(PLANNER, { name: "feat/empty", baseBranch: "dev", baseCommit: "base", repo: "tools" });
    for (const id of [ids.nothing, ids.unread, pullRequest(33, { feature_id: empty, link_source: "tmb", closes_read: 1 })]) {
      const section = page(id).split(">Linked issues</h3>")[1]!;
      expect(section).not.toMatch(/<(ol|li)\b/);
      expect(section).not.toContain("feat/empty");
    }
    expect(page(ids.issueOnly).split(">Linked issues</h3>")[1]).toContain("<ol>");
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
    expect(markup.indexOf(">Description</h3>")).toBeLessThan(markup.indexOf(">Failed Checks</h3>"));
    expect(markup).not.toContain("No description provided.");
  });

  test("says in one sentence that no description is stored, for a missing, empty or blank one, and names no backfill command", () => {
    const shown = (id: string) => words(createElement(PullRequestPage, { detail: queries.pullRequestDetail(id) }));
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

  test("says how it was linked to its work, and nothing when it is linked to none", () => {
    const byCommit = pullRequest(22, { task_id: ids.plainTask, link_source: "commit" });
    const byName = pullRequest(23, { feature_id: ids.feature, link_source: "branch_name", base_branch: "dev" });
    expect(page(ids.task)).toContain("Task, recorded by tmb");
    expect(page(byCommit)).toContain("Task, matched by commit");
    expect(page(byName)).toContain("Issue, matched by branch name");
    for (const id of [ids.nothing, ids.issueOnly]) expect(page(id)).not.toContain("Linked To");
  });

  test("says auto-merge is on with its method, and nothing when it is off or not stored", () => {
    const on = pullRequest(24, { auto_merge: "squash" });
    expect(words(createElement(PullRequestPage, { detail: queries.pullRequestDetail(on) }))).toContain("Auto-merge|on (squash)|");
    expect(page(ids.task)).not.toContain("Auto-merge");
  });

  test("offers no control that changes it: its only buttons sort the failed checks, fold an issue's tasks or show the rest of a long group", () => {
    const long = store.createFeature(PLANNER, { name: "feat/long", baseBranch: "dev", baseCommit: "base", repo: "tools" });
    for (let n = 0; n < 12; n++) store.appendTask(PLANNER, { issueId: ids.issue, title: `Done ${n}`, featureId: long, state: "done", repo: "tools" });
    for (const markup of [page(ids.task), page(pullRequest(40, { feature_id: long, link_source: "tmb" }))]) {
      expect(markup).not.toMatch(/<(input|textarea|select|form)\b/);
      const buttons = [...markup.matchAll(/<button\b[^>]*>(.*?)<\/button>/gs)];
      expect(buttons.every(([button, label]) => button.includes("data-sort-target") || button.includes("aria-expanded") || textOf(label!) === "Show all 12")).toBe(true);
    }
  });
});

describe("a pull request's commits", () => {
  test("are not listed: the page gives the stored count as a link to them on GitHub, and nothing when no count is stored", () => {
    const counted = page(pullRequest(41, { commit_count: 1234 }));
    expect(counted).toMatch(new RegExp(`<a\\b[^>]*href="${RegExp.escape(`https://${REMOTE}/pull/41/commits`)}"[^>]*>1,234 commits<`));
    expect(page(pullRequest(42, { commit_count: 1 }))).toContain(">1 commit<");
    for (const markup of [counted, page(ids.task)]) for (const gone of [">Commits</h3>", "Subject", "No task recorded", "local clone"]) expect(markup).not.toContain(gone);
    expect(page(ids.task)).not.toContain("/commits");
    expect(queries).not.toHaveProperty("pullRequestCommits");
  });
});

describe("a pull request's issues and tasks", () => {
  const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
  /** A running state's word, which the badge also draws letter by letter to shimmer. */
  const IN_PROGRESS = ["in progress", ..."in progress"].join("|");
  /** Rendered text with the apostrophe React writes as an entity. */
  const shown = (html: string, separator = "") => textOf(html, separator).replaceAll("&#x27;", "'");
  const groupsOf = (markup: string) => markup.split(/<li class="flex gap-3" data-issue-group[^>]*>/).slice(1).map((group) => shown(group.slice(0, group.indexOf("</h4>")), "|").replaceAll(/\|+/g, "|"));
  const entriesOf = (markup: string) => markup.split(/(?=<li class="flex gap-3" data-issue-group[^>]*>)/).slice(1);
  const rowsOf = (markup: string) => [...markup.matchAll(/<li class="flex gap-3" data-task-row="([^"]*)">.*?<summary[^>]*>(.*?)<\/summary>/gs)].map(([, state, summary]) => ({ state, text: textOf(summary!, "|").replaceAll(/\|+/g, "|") }));
  const branchOf = (name: string) => store.createFeature(PLANNER, { name, baseBranch: "dev", baseCommit: "base", repo: "tools" });
  const taskOn = (featureId: string, title: string, state: string, issueId = ids.issue) => store.appendTask(PLANNER, { issueId, title, featureId, state, repo: "tools" });

  test("each issue it serves heads its tasks, with the issue's state in icon and word and a link to it; one it closes says so, and one not in the record keeps its link to GitHub", () => {
    const second = store.mirror.createMirrored(SYNCER, "issue", { title: "A second goal", body: "", repo_id: store.registerRepo(HUMAN, "tools"), state: "open", remote: REMOTE, remote_id: "I6", remote_url: `https://${REMOTE}/issues/6` });
    taskOn(ids.feature, "For the second goal", "in_progress", second);
    const markup = page(pullRequest(43, { feature_id: ids.feature, link_source: "tmb", closes: JSON.stringify([5, 99]), closes_read: 1 }));
    expect(groupsOf(markup)).toEqual(["|Issue|The goal|open|this pull request closes it · 2 of this issue's 3 tasks will ship here · 2 in progress|", "|Issue|#99, not in this record|this pull request closes it · No tasks|", "|Issue|A second goal|open|referenced · This issue's only task will ship here · 1 in progress|"]);
    const [goal, , other] = markup.split("data-issue-group").slice(1);
    expect(goal).toContain(`href="#/issues/${ids.issue}"`);
    expect(goal).toContain("octicon-issue-opened");
    for (const task of [ids.ownTask, ids.branchTask]) expect(goal).toContain(`href="#/tasks/${task}"`);
    expect(other).toContain(`href="#/issues/${second}"`);
    expect(other).toContain("For the second goal");
    for (const gone of [">Feature Branch</h3>", ">Issues It Closes</h3>"]) expect(markup).not.toContain(gone);
  });

  test("the section is a timeline of issues alone, each an entry with the issue icon on the rail, named Issue by word, and beneath it its tasks as a timeline of their own, each named Task", () => {
    write("UPDATE issues SET state = 'closed' WHERE id = ?", ids.issue);
    const markup = page(ids.branch);
    const [entry] = entriesOf(markup);
    const header = entry!.slice(0, entry!.indexOf("</h4>"));
    expect(header).toMatch(/^<li class="flex gap-3" data-issue-group="true"><div class="flex w-10 shrink-0 flex-col items-center"><span class="[^"]*"><svg[^>]*octicon-issue-closed/);
    expect(header).toMatch(/<span data-entry-kind="true" data-cited="true"[^>]*><svg[^>]*octicon-link[^>]*>.*?<\/svg>Issue<\/span><a href="#\/issues\//);
    expect(header).not.toContain("data-task-row");
    const body = entry!.slice(entry!.indexOf("</h4>"));
    expect(body).toContain('<ol data-task-timeline="true"><li class="flex gap-3" data-task-row="in_progress">');
    expect([...body.matchAll(/data-task-row=/g)]).toHaveLength(2);
    expect([...body.matchAll(/<span data-entry-kind="true"[^>]*>Task<\/span>/g)]).toHaveLength(2);
    expect([...body.matchAll(/bg-\(--tmb-line\)/g)]).toHaveLength(1);
    expect(body).not.toContain("octicon-issue-");
    expect(markup.slice(markup.indexOf(">Linked issues</h3>"), markup.indexOf("data-issue-group"))).toEndWith('<ol><li class="flex gap-3" ');
  });

  test("an issue starts folded behind a button that names its tasks' body; a group of no task has no button and no body", () => {
    const markup = page(pullRequest(46, { feature_id: ids.feature, link_source: "tmb", closes: JSON.stringify([5, 99]), closes_read: 1 }));
    const [goal, absent] = entriesOf(markup);
    const [, controls, label] = /<button type="button" aria-expanded="false" aria-controls="([^"]+)" aria-label="([^"]+)"/.exec(goal!)!;
    expect(label).toBe("Tasks of The goal");
    expect(goal).toContain(`</div><div id="${controls}" hidden="" class="`);
    expect(goal!.indexOf("data-task-row")).toBeGreaterThan(goal!.indexOf(`id="${controls}"`));
    expect(absent).toContain("not in this record");
    for (const gone of ["<button", "aria-expanded", "data-task-row", "octicon-chevron-right"]) expect(absent).not.toContain(gone);
  });

  test("a folded issue says how many tasks it has and how many stand in each state, a state of none left out", () => {
    const [task] = queries.pullRequestDetail(ids.branch)!.tasks;
    const inState = (...states: string[]) => states.map((state) => ({ ...task!, state }));
    expect(tasksSummary([])).toBe("No tasks");
    expect(tasksSummary(inState("done"))).toBe("1 task · 1 done");
    expect(tasksSummary(inState("done", "done", "done"))).toBe("3 tasks · 3 done");
    expect(tasksSummary(inState("in_progress", "done", "done", "done"))).toBe("4 tasks · 3 done, 1 in progress");
  });

  test("the share line counts the issue's tasks in the pull request against all of them, in the words its state allows, and says all, none and the only one in words", () => {
    expect(shareLine("merged", 3, 5, "here")).toBe("3 of this issue's 5 tasks shipped here");
    expect(shareLine("merged", 1, 1, "in it")).toBe("This issue's only task shipped in it");
    expect(shareLine("open", 1, 5, "here")).toBe("1 of this issue's 5 tasks will ship here");
    expect(shareLine("open", 0, 5, "here")).toBe("None of this issue's tasks will ship here");
    expect(shareLine("open", 1200, 2400, "in it")).toBe("1,200 of this issue's 2,400 tasks will ship in it");
    expect(shareLine("closed", 4, 4, "here")).toBe("All 4 of this issue's tasks were in this pull request, closed without merging");
    expect(shareLine("closed", 1, 5, "in it")).toBe("1 of this issue's 5 tasks was in this pull request, closed without merging");
  });

  test("the section is Linked issues, and each issue reads as a reference: a link icon, how the pull request cites it, its share of the issue's tasks, then the tasks here by state", () => {
    const detail = queries.pullRequestDetail(ids.branch)!;
    const share = { issue: { id: ids.issue, title: "The goal", state: "open" }, here: 2, total: 5, elsewhere: [], in_no_pull_request: 0 };
    const markup = renderToStaticMarkup(createElement(PullRequestPage, { detail: { ...detail, issue_tasks: [share] } }));
    expect(markup).toContain(">Linked issues</h3>");
    expect(markup).not.toContain("Issues and Tasks");
    expect(groupsOf(markup)).toEqual(["|Issue|The goal|open|referenced · 2 of this issue's 5 tasks will ship here · 2 in progress|"]);
    expect(groupsOf(renderToStaticMarkup(createElement(PullRequestPage, { detail: { ...detail, issue_tasks: [{ ...share, total: 2 }] } })))).toEqual(["|Issue|The goal|open|referenced · All 2 of this issue's tasks will ship here · 2 in progress|"]);
    const [entry] = entriesOf(markup);
    expect(entry!.slice(0, entry!.indexOf("</h4>"))).toMatch(/<span data-entry-kind="true" data-cited="true"[^>]*><svg[^>]*octicon-link/);
    for (const id of [ids.task, ids.branch, ids.issueOnly, ids.nothing, ids.unread]) expect(shown(page(id))).not.toMatch(/contain/i);
  });

  test("an issue it closes with none of its tasks here says so and has no fold", () => {
    const markup = page(ids.issueOnly);
    expect(groupsOf(markup)).toEqual(["|Issue|The goal|open|this pull request closes it · None of this issue's tasks shipped here|"]);
    for (const gone of ["<button", "aria-expanded", "data-task-row", "octicon-chevron-right", "data-ships-elsewhere"]) expect(entriesOf(markup)[0]).not.toContain(gone);
  });

  test("unfolded, an issue lists its tasks here oldest first, then names each other pull request that ships the rest, by title or by number with its state in words, and the tasks in none", () => {
    const detail = queries.pullRequestDetail(ids.branch)!;
    const other = { number: 22, state: "merged", draft: false, merged: true, opened_at: "2026-12-20T10:00:00Z", merged_at: "2026-12-21T10:00:00Z" };
    const elsewhere = [
      { ...other, id: "p22", title: "Round 22", url: `https://${REMOTE}/pull/22`, tasks: 2 },
      { ...other, id: "p23", number: 23, title: null, state: "open", draft: true, merged: false, merged_at: null, url: `https://${REMOTE}/pull/23`, tasks: 1 },
      { ...other, id: "p24", number: 24, title: "Dropped", state: "closed", merged: false, merged_at: null, url: `https://${REMOTE}/pull/24`, tasks: 1 },
    ];
    const share = { issue: { id: ids.issue, title: "The goal", state: "open" }, here: 2, total: 7, elsewhere, in_no_pull_request: 1 };
    const markup = renderToStaticMarkup(createElement(PullRequestPage, { detail: { ...detail, issue_tasks: [share] } }));
    const [entry] = entriesOf(markup);
    expect(rowsOf(entry!).map(({ text }) => text.split("|")[2])).toEqual(detail.tasks.map((task: { title: string }) => task.title));
    const lines = /<ul data-ships-elsewhere="true"[^>]*>(.*?)<\/ul>/s.exec(entry!)![1]!;
    expect(entry!.indexOf("data-ships-elsewhere")).toBeGreaterThan(entry!.lastIndexOf("data-task-row"));
    expect(lines.split("</li>").slice(0, -1).map((line) => shown(line, "|").replaceAll(/\|+/g, "|"))).toEqual(["|2 tasks shipped in|Round 22|merged|", "|1 task will ship in|o/r#23|draft|", "|1 task was in a pull request closed without merging:|Dropped|closed|", "|1 task is in no pull request yet"]);
    expect(lines).toContain('<a href="#/pulls/p22"');
    expect(lines).toContain("octicon-git-merge");
    const plural = renderToStaticMarkup(createElement(PullRequestPage, { detail: { ...detail, issue_tasks: [{ ...share, elsewhere: [], in_no_pull_request: 3 }] } }));
    expect(shown(/<ul data-ships-elsewhere="true"[^>]*>(.*?)<\/ul>/s.exec(plural)![1]!)).toBe("3 tasks are in no pull request yet");
    expect(renderToStaticMarkup(createElement(PullRequestPage, { detail: { ...detail, issue_tasks: [{ ...share, elsewhere: [], in_no_pull_request: 0 }] } }))).not.toContain("data-ships-elsewhere");
  });

  test("folding is per issue and only by its header: a press on the issue's title link leaves it folded, the button unfolds it, the header folds it again", async () => {
    const proc = Bun.spawn(["bun", path.join(import.meta.dir, "issue-group-fold-render.ts")], { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) throw new Error(`issue-group-fold-render.ts exited ${code}: ${err}`);
    const folded = { expanded: "false", bodyHidden: true, taskRows: 2 };
    expect(JSON.parse(out) as FoldReport).toEqual({
      atFirst: folded,
      afterTitleLink: folded,
      afterButton: { expanded: "true", bodyHidden: false, taskRows: 2 },
      otherGroupAfterButton: { expanded: "false", bodyHidden: true, taskRows: 1 },
      afterHeader: folded,
      buttonControlsBody: true,
    });
  });

  test("a row wraps by its own width: the title's line keeps half the row and grows, the facts follow it or wrap under it, the host and model whole and the later facts cut", () => {
    const run = store.appendRun({ ...WORKER, host: "antigravity" }, { taskId: ids.branchTask, role: "worker", startedAt: "2026-12-20T11:00:00.000Z" });
    write("UPDATE runs SET model = 'gemini-4-next-pro-preview', ended_at = '2026-12-20T11:06:00.000Z' WHERE id = ?", run);
    const markup = page(ids.branch);
    const VIEWPORT_VARIANT = /^(sm|md|lg|xl|2xl|max-\w+):/;
    for (const narrowOrWide of [markup.slice(markup.indexOf('data-task-row="in_progress"'), markup.lastIndexOf('data-task-row="in_progress"')), markup.slice(markup.lastIndexOf('data-task-row="in_progress"'))]) {
      const row = narrowOrWide.slice(0, narrowOrWide.indexOf("</summary>"));
      const classesOf = (pattern: RegExp) => pattern.exec(row)![1]!.split(" ");
      const wrapping = classesOf(/<span data-task-line="true" class="([^"]*)"><span data-title-line="true"/);
      expect(wrapping).toEqual(expect.arrayContaining(["flex", "flex-wrap", "min-w-0", "flex-1"]));
      const titleLine = classesOf(/<span data-title-line="true" class="([^"]*)"><span data-entry-kind="true"[^>]*>Task<\/span><a /);
      expect(titleLine).toEqual(expect.arrayContaining(["flex", "min-w-0", "grow", "basis-1/2"]));
      expect(titleLine).not.toContain("flex-wrap");
      const title = classesOf(/<a href="#\/tasks\/[^"]*" title="[^"]*" class="([^"]*)"/);
      expect(title).toEqual(expect.arrayContaining(["min-w-0", "truncate"]));
      const facts = classesOf(/<\/span><span data-task-facts="true" class="([^"]*)"/);
      expect(facts).toEqual(expect.arrayContaining(["flex", "min-w-0", "items-baseline"]));
      expect(facts).not.toContain("items-center");
      expect(facts.some((name) => name.startsWith("basis-") || name === "grow" || name === "flex-1")).toBe(false);
      const everyClass = [...row.matchAll(/class="([^"]*)"/g)].flatMap(([, names]) => names!.split(" "));
      expect(everyClass.filter((name) => VIEWPORT_VARIANT.test(name))).toEqual([]);
    }
    const row = markup.slice(markup.lastIndexOf('data-task-row="in_progress"'));
    const [, workerClass, worker] = /<span data-task-worker="true" class="([^"]*)">(.*?)<\/span>/.exec(row)!;
    expect(textOf(worker!)).toBe("Antigravity · gemini-4-next-pro-preview");
    expect(workerClass!.split(" ")).toEqual(expect.arrayContaining(["shrink-0", "max-w-full", "truncate"]));
    const later = /<span data-task-later="true" class="([^"]*)"/.exec(row)![1]!.split(" ");
    expect(later).toEqual(expect.arrayContaining(["min-w-0", "truncate"]));
    expect(later.some((name) => name.endsWith("shrink-0"))).toBe(false);
    const [task] = queries.pullRequestDetail(ids.branch)!.tasks;
    const partlyPriced = { totals: [{ currency: "USD", low: 3.71, high: 3.71 }], partial: false, runs: 5, priced: 2, estimates: 1 };
    const priced = renderToStaticMarkup(createElement(TaskRow, { task: { ...task!, amount: partlyPriced } }));
    expect(textOf(priced).replaceAll("\u00a0", " ")).toContain("USD 3.71 est. estimate 2 of 5 runs, 3 not priced");
    expect(priced).toContain("An estimate: 1 of 2 priced runs is an estimate");
    expect(/<span data-amount="true"[^>]*>/.exec(priced)![0]).not.toContain("class=");
    expect(row.indexOf("data-task-worker")).toBeLessThan(row.indexOf("data-task-later"));
    expect(markup.slice(0, markup.lastIndexOf('data-task-row="in_progress"'))).not.toContain("data-task-worker");
  });

  test("an issue entry's header keeps the word Issue, the title and the state on one line that takes half the header and grows; the summary follows it or wraps under it", () => {
    const [entry] = entriesOf(page(ids.branch));
    const header = entry!.slice(entry!.indexOf("<h4"), entry!.indexOf("</h4>"));
    const [, heading, titleLine] = /^<h4 class="([^"]*)"><span data-title-line="true" class="([^"]*)"><span data-entry-kind="true"[^>]*><svg.*?<\/svg>Issue<\/span><a href="#\/issues\//.exec(header)!;
    expect(heading!.split(" ")).toContain("flex-wrap");
    expect(titleLine!.split(" ")).toEqual(expect.arrayContaining(["flex", "min-w-0", "grow", "basis-1/2"]));
    expect(titleLine!.split(" ")).not.toContain("flex-wrap");
    const inTitleLine = header.slice(0, header.lastIndexOf("</span><span"));
    for (const part of [">Issue</span>", ">The goal</a>", "data-status-tone"]) expect(inTitleLine).toContain(part);
    expect(shown(header.slice(header.lastIndexOf("</span><span")))).toContain("of this issue's 3 tasks will ship here");
  });

  test("tasks of no issue come in a last group, Other tasks", () => {
    const detail = queries.pullRequestDetail(ids.branch)!;
    const [first, second] = detail.tasks;
    const groups = issueGroups(detail.issues, [{ ...first!, issue: null }, second!]);
    expect(groups.map((group: { key: string; tasks: unknown[] }) => [group.key, group.tasks.length])).toEqual([[ids.issue, 1], ["Other tasks", 1]]);
    const markup = renderToStaticMarkup(createElement(PullRequestPage, { detail: { ...detail, tasks: [{ ...first!, issue: null }, second!] } }));
    expect(groupsOf(markup)).toEqual(["|Issue|The goal|open|referenced · 2 of this issue's 3 tasks will ship here · 1 in progress|", "|Other tasks|1 task · 1 in progress|"]);
  });

  test("its read answers each task with what the Tasks page lists of it, its issue and its newest worker run", () => {
    store.appendRun(WORKER, { taskId: ids.branchTask, role: "worker", startedAt: "2026-12-20T10:00:00.000Z" });
    const newest = store.appendRun({ ...WORKER, host: "antigravity" }, { taskId: ids.branchTask, role: "worker", startedAt: "2026-12-20T11:00:00.000Z" });
    store.appendRun({ kind: "agent", role: "reviewer", host: "codex" }, { taskId: ids.branchTask, role: "reviewer", startedAt: "2026-12-20T12:00:00.000Z" });
    write("UPDATE runs SET model = 'opus', requested_model = 'best', ended_at = '2026-12-20T11:06:00.000Z' WHERE id = ?", newest);
    write("UPDATE tasks SET commit_sha = 'abcdef1234567' WHERE id = ?", ids.branchTask);
    const listed = queries.tasks().find((task) => task.id === ids.branchTask)!;
    const [own, onBranch] = queries.pullRequestDetail(ids.branch)!.tasks;
    expect(onBranch).toEqual({
      id: ids.branchTask, title: "On the branch", state: "in_progress", kind: listed.kind, intent: null, commit_sha: "abcdef1234567", agent_runs: 3, tokens: listed.tokens, amount: listed.amount, closed_at: null,
      host: "antigravity", model: "opus", requested_model: "best", work_ms: 360_000, issue: { id: ids.issue, title: "The goal", state: "open" },
    } as never);
    expect(own).toMatchObject({ id: ids.ownTask, agent_runs: 0, host: null, model: null, requested_model: null, work_ms: null, commit_sha: null });
  });

  test("each task is one row in the Timeline's entry: marker tile, the word Task, truncated title linking to the task, state in icon and word, then the facts the record holds and no other", () => {
    const run = store.appendRun(WORKER, { taskId: ids.branchTask, role: "worker", startedAt: "2026-12-20T11:00:00.000Z" });
    write("UPDATE runs SET model = 'opus', ended_at = '2026-12-20T11:06:00.000Z' WHERE id = ?", run);
    write("UPDATE tasks SET commit_sha = 'abcdef1234567', spec = ? WHERE id = ?", JSON.stringify({ intent: "On the branch. The whole intent, at length." }), ids.branchTask);
    const markup = page(ids.branch);
    expect(rowsOf(markup)).toEqual([
      { state: "in_progress", text: `|Task|Own pull request|${IN_PROGRESS}|` },
      { state: "in_progress", text: `|Task|On the branch|${IN_PROGRESS}|Claude Code · opus| · took 6 min · 1 run · |abcdef1|` },
    ]);
    const row = markup.slice(markup.lastIndexOf('data-task-row="in_progress"'));
    expect(row).toMatch(new RegExp(`<a href="#/tasks/${ids.branchTask}" title="On the branch" class="[^"]*\\btruncate\\b[^"]*">On the branch</a>`));
    expect(row).toContain("octicon-");
    expect(row).toContain(">On the branch. The whole intent, at length.</p>");
    for (const absent of ["not applicable", "not measured", "not priced", "—"]) expect(textOf(markup.slice(markup.indexOf("data-issue-group")))).not.toContain(absent);
    const entry = (html: string, attribute: string) => new RegExp(`<li class="flex gap-3" ${attribute}="[^"]*"><div class="flex w-10 shrink-0 flex-col items-center">`).test(html);
    const timeline = renderToStaticMarkup(createElement(TimelineSection, { detail: queries.taskDetail(ids.branchTask) }));
    expect([entry(markup, "data-task-row"), entry(timeline, "data-timeline")]).toEqual([true, true]);
  });

  test("a row prints the tokens and the amount of a task whose runs were measured", () => {
    const [task] = queries.pullRequestDetail(ids.branch)!.tasks;
    const measured = { ...task!, agent_runs: 2, tokens: { total: 1_500_000, runs: 2, notMeasured: 0 }, amount: { totals: [{ currency: "USD", low: 4.85, high: 4.85 }], partial: false, runs: 2, priced: 2, estimates: 0 } };
    const markup = renderToStaticMarkup(createElement(PullRequestPage, { detail: { ...queries.pullRequestDetail(ids.branch)!, tasks: [measured] } }));
    expect(rowsOf(markup)).toEqual([{ state: "in_progress", text: `|Task|Own pull request|${IN_PROGRESS}|2 runs · |1.5M tokens| · |USD 4.85| |` }]);
  });

  test("five tasks or fewer of one issue are listed as recorded, with nothing folded", () => {
    const small = branchOf("feat/small");
    for (const [title, state] of [["Done first", "done"], ["Dropped", "abandoned"], ["Working", "in_progress"]] as const) taskOn(small, title, state);
    const markup = page(pullRequest(44, { feature_id: small, link_source: "tmb" }));
    expect(rowsOf(markup).map((row) => row.state)).toEqual(["done", "abandoned", "in_progress"]);
    for (const folded of ["Abandoned (", "Show all"]) expect(markup).not.toContain(folded);
  });

  test("a long group lists its tasks oldest first: every task that needs attention and the ten newest settled ones behind a Show all button, then the abandoned ones in a closed disclosure", () => {
    const long = branchOf("feat/long");
    for (let n = 1; n <= 12; n++) taskOn(long, `Done ${n}`, "done");
    for (const [title, state] of [["Dropped a", "abandoned"], ["Dropped b", "abandoned"], ["Failed", "failed"], ["Reviewing", "in_review"], ["Working", "in_progress"]] as const) taskOn(long, title, state);
    const markup = page(pullRequest(45, { feature_id: long, link_source: "tmb" }));
    const [open, folded] = markup.split(/<details class="tmb-card group"><summary[^>]*>(?:(?!<\/summary>).)*Abandoned \(2\)/s);
    expect(rowsOf(open!).map((row) => row.state)).toEqual([...Array.from({ length: 10 }, () => "done"), "failed", "in_review", "in_progress"]);
    expect(rowsOf(open!).map((row) => row.text.split("|")[2])).toEqual([...Array.from({ length: 10 }, (_, n) => `Done ${n + 3}`), "Failed", "Reviewing", "Working"]);
    expect(textOf(/<button\b(?![^>]*aria-expanded)[^>]*>(.*?)<\/button>/s.exec(open!)![1]!)).toBe("Show all 12");
    expect(rowsOf(folded!).map((row) => row.text)).toEqual(["|Task|Dropped a|abandoned|", "|Task|Dropped b|abandoned|"]);
    expect(markup).not.toMatch(/<details[^>]*\bopen\b/);
  });
});

describe("the tasks a failed check may come from", () => {
  test("are drawn by the task row at small size: a one-line title linking to the task and its state in icon and word", () => {
    const tasks = [{ id: "t1", title: "First candidate", state: "done" }, { id: "t2", title: "Second candidate", state: "failed" }];
    const markup = renderToStaticMarkup(createElement(MayComeFrom, { tasks }));
    expect(words(createElement(MayComeFrom, { tasks }))).toBe("|It may come from any of 2 tasks|First candidate|done|Second candidate|failed|");
    expect([...markup.matchAll(/<li data-task-row="([^"]*)"/g)].map(([, state]) => state)).toEqual(["done", "failed"]);
    expect(markup).toMatch(/<a href="#\/tasks\/t1" title="First candidate" class="[^"]*\btruncate\b[^"]*">First candidate<\/a><span data-status-tone="[^"]*"[^>]*><svg/);
  });

  test("carry each task's state in the read", () => {
    store.recordFailedChecks(SYNCER, ids.task, [{ remoteId: "types", name: "types", headCommit: "abc", conclusion: "failure", endedAt: null, url: null }]);
    const candidates = queries.pullRequestDetail(ids.task)!.failed_checks.flatMap((check) => check.may_come_from);
    expect(candidates.length).toBeGreaterThan(0);
    for (const task of candidates) expect(task).toEqual({ id: ids.ownTask, title: "Own pull request", state: "in_progress" });
  });
});

describe("a task's pull request", () => {
  const sidebar = (id: string) => renderToStaticMarkup(createElement(TaskSidebar, { task: queries.taskDetail(id)!.task }));

  test("is the one it is bound to, by number and state, the same on the list, its page and the pull request's page", () => {
    for (const task of [ids.ownTask, ids.branchTask]) {
      expect(queries.pullRequestDetail(ids.branch)!.tasks.map(({ id }) => id)).toContain(task);
      const inList = renderToStaticMarkup(TASK_COLUMNS.find((c: { key: string }) => c.key === "pull_request").cell(taskRow(task)));
      for (const markup of [inList, sidebar(task)]) {
        expect(markup).toContain(`href="#/pulls/${ids.branch}"`);
        expect(textOf(markup, "|")).toMatch(/#12\|+draft\|/i);
        expect(markup).not.toContain("feat/charts");
      }
    }
  });

  test("is never one linked by its commit or branch name alone into another base, whose merge is not the feature branch's", () => {
    const byCommit = pullRequest(18, { task_id: ids.plainTask, link_source: "commit" });
    const byName = pullRequest(19, { feature_id: ids.feature, link_source: "branch_name", base_branch: "release" });
    store.updateTask(PLANNER, ids.branchTask, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: "c1" });
    store.updateFeature(PLANNER, ids.feature, { state: "merged" });
    expect(taskRow(ids.plainTask).pull_request).toBeNull();
    expect(taskRow(ids.branchTask).pull_request).toMatchObject({ id: ids.branch, state: "merged" });
    for (const id of [byCommit, byName]) expect(queries.pullRequestDetail(id)!.tasks).toEqual([]);
    const rowOf = (id: string) => queries.pullRequests().find((row) => row.id === id)!;
    expect(rowOf(byCommit)).toMatchObject({ linked_to: "task", state: "open" });
    expect(rowOf(byName)).toMatchObject({ linked_to: "feature", state: "open" });
  });

  test("is one linked by its commit into its repo's own base, on a task with no feature branch, and none while no base is set", () => {
    const byCommit = pullRequest(18, { task_id: ids.plainTask, link_source: "commit", base_branch: "dev" });
    expect(taskRow(ids.plainTask).pull_request).toBeNull();
    record.set("repos", { tools: { base_branch: "release" } });
    expect(taskRow(ids.plainTask).pull_request).toBeNull();
    record.set("repos", { tools: { base_branch: "dev" } });
    expect(taskRow(ids.plainTask).pull_request).toMatchObject({ id: byCommit, state: "open" });
    expect(queries.pullRequestDetail(byCommit)!.tasks.map(({ id }) => id)).toEqual([ids.plainTask]);
  });

  test("is said to be none yet on a task bound to none", () => {
    expect(taskRow(ids.plainTask).pull_request).toBeNull();
    expect(textOf(sidebar(ids.plainTask))).toContain("Not in a pull request yet");
  });

  test("its sidebar has no Feature or Branch row, and a push that did not work does not name the branch", () => {
    write("UPDATE tasks SET branch = 'tmb/own', push_result = 'failed', push_detail = 'could not push feat/charts to origin' WHERE id = ?", ids.ownTask);
    const shown = textOf(sidebar(ids.ownTask), "|");
    for (const gone of ["|Feature|", "|Branch|", "feat/charts", "tmb/own"]) expect(shown).not.toContain(gone);
    expect(shown).toContain("could not push its branch to origin");
    write("UPDATE tasks SET push_result = 'pushed', push_detail = 'pushed feat/charts to origin' WHERE id = ?", ids.ownTask);
    expect(textOf(sidebar(ids.ownTask))).not.toContain("to origin");
  });
});

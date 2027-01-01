// The Pull Requests list and a pull request's page over a seeded record: what each row says it is tied to and how
// its checks stand, what each filter keeps, and which pull request a task shows.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PullRequestRow } from "../../../src/dashboard/answers/index.ts";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { textOf } from "./html-text.ts";
import { PLANNER_MEANING } from "../../../src/dashboard/web/shared/help-copy.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const VIEWS = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views");
const { matchesPullRequest, PULL_REQUEST_FILTERS, PULL_REQUEST_SORT_COLUMNS, PULL_REQUEST_SORTS, PULL_REQUEST_TABS, PullRequestList } = await import(path.join(VIEWS, "pulls", "PullRequestsView.tsx"));
const { pullRequestRow } = await import(path.join(VIEWS, "pulls", "pullRequestRow.tsx"));
const { issueRow } = await import(path.join(VIEWS, "issues", "index.ts"));
const { PullRequestPage } = await import(path.join(VIEWS, "pulls", "PullRequestView.tsx"));
const { TimelineSection } = await import(path.join(VIEWS, "tasks", "TimelineSection.tsx"));
const { Markdown } = await import(path.join(VIEWS, "..", "ui", "index.ts"));
const { TaskSidebar } = await import(path.join(VIEWS, "tasks", "TaskSidebar.tsx"));
const { taskRow: taskParts } = await import(path.join(VIEWS, "tasks", "taskRow.tsx"));
const { applyFilters, MayComeFrom, shareLine, tabCounts, TaskRow } = await import(path.join(VIEWS, "..", "shared", "index.ts"));

const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const HUMAN: Actor = { kind: "human" };
const REMOTE = "github.com/o/r";

type AnyRow = Record<string, unknown>;
const words = (element: ReactElement) => textOf(renderToStaticMarkup(element), "|").replaceAll(/\|+/g, "|");
const spaced = (html: string) => textOf(html, "|").replaceAll(/\|+/g, "|").replace(/^\||\|$/g, "");
/** One part of a pull request's row in the list, as markup. */
const partOf = (row: AnyRow, part: "mark" | "title" | "facts" | "side") => renderToStaticMarkup(createElement("p", null, pullRequestRow(row)[part] as ReactElement));
const namesIn = (markup: string) => [...markup.matchAll(/role="img" aria-label="([^"]*)" title="\1"/g)].map((found) => found[1]);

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

const container = (markup: string, title: string) => new RegExp(`<section data-container="${title}".*?</section>`, "s").exec(markup)?.[0] ?? "";
const page = (id: string) => renderToStaticMarkup(createElement(PullRequestPage, { detail: queries.pullRequestDetail(id) }));
/** Sets what no store operation of these tests sets, such as a run's model or a task's commit. */
function write(sql: string, ...params: string[]): void {
  const writable = new Database(record.path);
  writable.query(sql).run(...params);
  writable.close();
}
const taskRow = (id: string) => queries.tasks().find((task) => task.id === id)!;

describe("the Pull Requests list", () => {
  const listed = (id: string): AnyRow => queries.pullRequests().find((row) => row.id === id)!;
  /** What the second line says the row is linked to, each as its kind and its words. */
  const linkedIn = (id: string) => partOf(listed(id), "facts").split('<span data-linked-to="').slice(1).map((part) => [part.slice(0, part.indexOf('"')), spaced(part.slice(part.indexOf(">") + 1))]);
  const checksIn = (id: string) => {
    const checks = partOf(listed(id), "facts").split('<span data-row-checks=""')[1]?.split("<span data-linked-to=")[0];
    return checks === undefined ? null : spaced(checks.slice(checks.indexOf(">") + 1));
  };

  test("shows every pull request the record holds, each with its state's icon named in words, its checks and what it is linked to", () => {
    const shown = queries.pullRequests().map((row) => [textOf(partOf(row, "title")), namesIn(partOf(row, "mark")), checksIn(row.id), linkedIn(row.id)]);
    expect(shown).toEqual([
      ["o/r#11", ["Open"], "Checks: |Failed|(2)", [["issue", "The goal| and 1 more"], ["task", "Own pull request"]]],
      ["o/r#12", ["Draft"], "Checks: |Passed|1 failed earlier", [["issue", "The goal"]]],
      ["o/r#13", ["Merged"], "Checks: |Pending", [["issue", "The goal"]]],
      ["o/r#14", ["Closed"], null, []],
      ["o/r#15", ["Open"], null, [["unread", "Not read yet"]]],
    ]);
  });

  test("tells how the checks stand now and which failed before as two facts, each with its own icon and words on hover, and beside Failed a count alone", () => {
    const facts = (checks: string | null, failed_checks: number) => partOf({ ...listed(ids.branch), checks, failed_checks }, "facts");
    const passed = facts("success", 2);
    expect(passed).toMatch(/<span title="How its checks on GitHub stand now"[^>]*>.*octicon-check".*Passed<\/span><\/span><span data-failed-earlier="" title="2 checks failed on it before now[^"]*"[^>]*><svg[^>]*octicon-history.*?<\/svg>2 failed earlier<\/span>/);
    expect(facts("success", 0)).not.toContain("failed");
    expect(spaced(facts(null, 1))).toContain("Checks: |1 failed earlier");
    const failed = facts("failure", 2);
    expect(spaced(failed)).toContain("Checks: |Failed|(2)");
    expect(failed).toContain('octicon-x-circle"');
    expect(failed).not.toContain("earlier");
  });

  test("its tabs are the button group with the selected one highlighted, plain counts and nothing in the head underlined", () => {
    const client = new QueryClient();
    const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(PullRequestList, { rows: queries.pullRequests(), account: undefined })));
    const head = /<header[^>]*data-list-header[^]*?<\/header>/.exec(markup)![0];
    expect(head).toMatch(/<div role="radiogroup" aria-label="Pull requests by state" class="tmb-control /);
    const tabs = [...head.matchAll(/<button[^>]*role="radio"[^>]*class="([^"]*)"[^>]*>([^]*?)<\/button>/g)].map(([, classes, inside]) => [inside, classes!.split(" ").includes("tmb-selected")]);
    expect(tabs).toEqual([["All 5", true], ["Open 2", false], ["Draft 1", false], ["Merged 1", false], ["Closed 1", false]]);
    expect(head).not.toMatch(/(?<!no-)underline/);
  });

  test("marks each state with GitHub's icon for it, in the colour of its tone", () => {
    const looks = [ids.task, ids.branch, ids.issueOnly, ids.nothing].map((id) => {
      const mark = partOf(listed(id), "mark");
      return [/tmb-tone-(\w+)/.exec(mark)![1], /octicon-(git-[\w-]+)/.exec(mark)![1]];
    });
    expect(looks).toEqual([["ok", "git-pull-request"], ["neutral", "git-pull-request-draft"], ["ok", "git-merge"], ["neutral", "git-pull-request-closed"]]);
  });

  test("names and links the first issue a row closes or its tasks serve with how many more, one the record does not hold by its number, and nothing when there is none", () => {
    for (const id of [ids.task, ids.branch, ids.issueOnly]) expect(partOf(listed(id), "facts")).toContain(`<a href="#/issues/${ids.issue}" title="The goal"`);
    const absent = pullRequest(50, { closes: JSON.stringify([98, 99]), closes_read: 1 });
    expect(partOf(listed(absent), "facts")).toContain(`href="https://${REMOTE}/issues/98"`);
    expect(linkedIn(absent)).toEqual([["issue", "#98, not in this record| and 1 more"]]);
    const empty = store.createFeature(PLANNER, { name: "feat/empty", baseBranch: "dev", baseCommit: "base", repo: "tools" });
    expect(linkedIn(pullRequest(51, { feature_id: empty, link_source: "tmb", closes_read: 1 }))).toEqual([]);
    const second = store.mirror.createMirrored(SYNCER, "issue", { title: "A second goal", body: "", repo_id: store.registerRepo(HUMAN, "tools"), state: "open", remote: REMOTE, remote_id: "I6", remote_url: `https://${REMOTE}/issues/6` });
    store.appendTask(PLANNER, { issueId: second, title: "For the second goal", featureId: ids.feature, state: "in_progress", repo: "tools" });
    expect(linkedIn(ids.branch)).toEqual([["issue", "The goal| and 1 more"]]);
  });

  test("puts the whole title first, linking to its page here, then its labels, and its repo and number below it as a link to GitHub; search finds it by any of them", () => {
    const title = "Draw the burn-up chart with a title long enough that a table would have cut it after a few of its words";
    const titled = pullRequest(20, { title, labels: JSON.stringify(["ui", "area/dashboard"]) });
    const [first, second] = [partOf(listed(titled), "title"), partOf(listed(titled), "facts")];
    expect(spaced(first).split("|").filter((text) => text.trim() !== "")).toEqual([title, "ui", "area/dashboard"]);
    expect(first).toContain(`href="#/pulls/${titled}"`);
    expect(second).toMatch(new RegExp(`<a href="https://${REMOTE}/pull/20"[^>]*target="_blank"[^>]*>o/r#20<svg[^>]*aria-label="opens on the remote"`));
    expect(first).not.toContain("truncate");
    const found = (needle: string) => queries.pullRequests().filter((pull) => matchesPullRequest(pull, needle)).map((pull) => pull.id);
    for (const needle of ["burn-up", "o/r#20", "area/dash"]) expect(found(needle)).toEqual([titled]);
    expect(found("o/r#11")).toEqual([ids.task]);
  });

  test("names on hover and to a screen reader each fact its word alone does not explain", () => {
    const facts = partOf(listed(pullRequest(22, { checks: "success", closes: JSON.stringify([5]), closes_read: 1, remote_created_at: "2026-12-19T10:00:00Z", task_id: ids.plainTask, link_source: "tmb" })), "facts");
    expect(namesIn(facts)).toEqual(["Issue", "Task"]);
    expect(facts).toMatch(/<time dateTime="2026-12-19T10:00:00Z" title="Opened /);
    expect(facts).toContain('title="How its checks on GitHub stand now"');
    expect(namesIn(partOf(listed(ids.unread), "facts"))).toEqual(["Linked to"]);
  });

  test("a row opens the pull request's page and takes its state's tone", () => {
    expect(pullRequestRow(listed(ids.issueOnly))).toMatchObject({ href: `#/pulls/${ids.issueOnly}`, tone: "ok", name: "o/r#13" });
  });

  test("each filter keeps the right rows, alone and combined, and each tab holds its state and counts it under the filters", () => {
    const kept = (choice: Record<string, string[]>) => applyFilters(queries.pullRequests(), [PULL_REQUEST_TABS, ...PULL_REQUEST_FILTERS], choice).map((row: PullRequestRow) => row.id);
    for (const [state, id] of [["draft", ids.branch], ["merged", ids.issueOnly], ["closed", ids.nothing]]) expect(kept({ state: [state!] })).toEqual([id!]);
    expect(kept({ state: ["open"] })).toEqual([ids.task, ids.unread]);
    expect(kept({ state: ["all"] })).toHaveLength(5);
    for (const [linked, id] of [["task", ids.task], ["unread", ids.unread], ["nothing", ids.nothing]]) expect(kept({ linked_to: [linked!] })).toEqual([id!]);
    expect(kept({ linked_to: ["issue"] })).toEqual([ids.branch, ids.issueOnly]);
    expect(kept({ failed_check: ["yes"] })).toEqual([ids.task, ids.branch]);
    expect(kept({ failed_check: ["no"] })).toEqual([ids.issueOnly, ids.nothing, ids.unread]);
    expect(kept({ failed_check: ["yes"], state: ["draft"] })).toEqual([ids.branch]);
    const counts = (choice: Record<string, string[]>) => tabCounts(queries.pullRequests(), PULL_REQUEST_FILTERS, choice, PULL_REQUEST_TABS).map((tab: { name: string; count: number }) => [tab.name, tab.count]);
    expect(counts({})).toEqual([["All", 5], ["Open", 2], ["Draft", 1], ["Merged", 1], ["Closed", 1]]);
    expect(counts({ failed_check: ["yes"] })).toEqual([["All", 2], ["Open", 1], ["Draft", 1], ["Merged", 0], ["Closed", 0]]);
  });

  test("the Sort menu offers every order the columns gave, in both directions but for what it is linked to and its state", () => {
    const keys: string[] = PULL_REQUEST_SORT_COLUMNS.map((column: { key: string }) => column.key);
    const directions = (key: string) => PULL_REQUEST_SORTS.filter(({ sort }: { sort: { key: string } }) => sort.key === key).length;
    expect(Object.fromEntries(keys.map((key) => [key, directions(key)]))).toEqual({ author: 2, checks: 2, linked_to: 1, opened_at: 2, planner: 2, state: 1, title: 2, url: 2 });
    expect(PULL_REQUEST_SORTS[0]).toEqual({ name: "Newest first", sort: { key: "opened_at", desc: true } });
  });

  const wholeRow = (row: AnyRow) => (["mark", "title", "facts", "side"] as const).map((part) => partOf(row, part)).join("");

  test("no row, filter choice or search of the list names a feature branch", () => {
    const rows = queries.pullRequests();
    for (const gone of ["feat/charts", "feature=", "octicon-git-branch"]) expect(rows.map(wholeRow).join("")).not.toContain(gone);
    const linkedTo = PULL_REQUEST_FILTERS.find((field: { key: string }) => field.key === "linked_to");
    expect(linkedTo.order.map(linkedTo.name)).toEqual(["Task", "Issue", "Not read yet", "Nothing"]);
    expect(rows.filter((row) => matchesPullRequest(row, "feat/charts"))).toEqual([]);
  });

  test("no row holds a control that changes the pull request", () => {
    for (const row of queries.pullRequests()) expect(wholeRow(row)).not.toMatch(/<(button|input|textarea|select|form)\b/);
  });

  test("narrows to a repo, and a merge known only from the feature branch reads as merged", () => {
    expect(queries.pullRequests("shop")).toEqual([]);
    expect(queries.pullRequests("tools")).toHaveLength(5);
    store.updateFeature(PLANNER, ids.feature, { state: "merged" });
    expect(queries.pullRequests().find((row) => row.id === ids.branch)!.state).toBe("merged");
  });
});

describe("a pull request's page", () => {
  test("shows the queue failures it was dropped with beside its own, and counts them; one of the base branch after its merge is on neither", () => {
    const failure = (name: string) => [{ remoteId: name, name, headCommit: "qqq1234", conclusion: "failure", endedAt: "2026-12-21T10:00:00Z", url: null, pullRequestIds: [ids.task] }];
    store.failedChecks.recordQueueFailures(SYNCER, { remote: REMOTE, branch: "dev" }, failure("in the queue"));
    store.failedChecks.recordBaseFailures(SYNCER, { remote: REMOTE, branch: "dev" }, failure("after the merge"));
    expect(queries.pullRequests().find((row) => row.id === ids.task)!.failed_checks).toBe(3);
    const markup = page(ids.task);
    for (const text of ["in the queue", "the merge queue of dev", 'title="qqq1234"', "lint"]) expect(markup).toContain(text);
    expect(markup).not.toContain("after the merge");
  });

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
      expect(html).not.toContain("octicon-git-branch");
    }
    for (const task of [ids.ownTask, ids.branchTask]) expect(markup).toContain(`href="#/tasks/${task}"`);
    expect(markup).not.toContain(`href="#/tasks/${ids.plainTask}"`);
    expect(page(ids.nothing)).toContain("No task is recorded for this pull request.");
    expect(queries.pullRequestDetail("no-such-id")).toBeNull();
  });

  test("without a task it draws no task entry, its feature branch's included", () => {
    const empty = store.createFeature(PLANNER, { name: "feat/empty", baseBranch: "dev", baseCommit: "base", repo: "tools" });
    for (const id of [ids.nothing, ids.unread, ids.issueOnly, pullRequest(33, { feature_id: empty, link_source: "tmb", closes_read: 1 })]) {
      const section = container(page(id), "Tasks");
      expect(section).not.toMatch(/<(ol|li)\b/);
      expect(section).not.toContain("feat/empty");
    }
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
      for (const markup of [partOf(row, "mark"), page(id)]) {
        expect(markup).toContain(`octicon-${icon}`);
        expect(markup).toContain(word);
        expect(markup).not.toContain("octicon-issue-closed");
      }
    }
  });

  test("says who opened it: a person on the remote by their account, a planner by its app's logo and its session's name, or Planner with no session", () => {
    const session = store.openSession({ host: "codex", hostSessionId: "own", role: "planner" });
    store.sessions.setHostName(PLANNER, session, "Dashboard");
    const openedBy = (number: number, actor: Actor) => store.mirror.createMirrored(actor, "pull_request", { url: `https://${REMOTE}/pull/${number}`, repo_id: store.registerRepo(HUMAN, "tools"), state: "open", remote: REMOTE, remote_id: `P${number}` });
    const named = openedBy(61, { kind: "agent", role: "planner", host: "codex", session });
    const unnamed = openedBy(62, { kind: "agent", role: "planner", host: "codex" });
    /** What the row's second line draws between its link to GitHub and its age. */
    const authorOf = (id: string) => /<\/a><\/span>(.*?)<time/s.exec(partOf(queries.pullRequests().find((row) => row.id === id)!, "facts"))![1]!;
    for (const [id, name] of [[named, "Dashboard"], [unnamed, "Planner"]] as const) {
      expect(textOf(authorOf(id))).toBe(name);
      for (const markup of [authorOf(id), page(id)]) expect(markup).toContain('aria-label="Codex" title="Codex" data-app-logo="codex"');
      expect(textOf(page(id))).toContain(` by ${name}`);
    }
    expect(textOf(authorOf(ids.task))).toBe("ADada");
    expect(authorOf(ids.task)).not.toContain("data-app-logo");
    expect(authorOf(ids.nothing)).toBe("");
  });

  test("names the planner behind it at the right of its row and with its app, no session id and the word explained on its page, as its task's page does in place of who recorded it", () => {
    const rowOf = (id: string) => queries.pullRequests().find((row) => row.id === id)!;
    expect(pullRequestRow(rowOf(ids.branch)).side).toBeNull();
    const HELP = `|Planner|${PLANNER_MEANING}|`;
    expect(textOf(page(ids.branch), "|").replaceAll(/\|+/g, "|")).toContain(`${HELP}—|`);
    const sidebar = (id: string) => renderToStaticMarkup(createElement(TaskSidebar, { task: queries.taskDetail(id)!.task }));
    expect(textOf(sidebar(ids.branchTask))).toContain("Recorded By");

    const started = (hostSessionId: string, name: string) => {
      const session = store.openSession({ host: "codex", hostSessionId, role: "planner" });
      store.sessions.setHostName(PLANNER, session, name);
      return store.appendTask({ kind: "agent", role: "planner", host: "codex", session }, { issueId: ids.issue, title: name, featureId: ids.feature, state: "in_progress", repo: "tools" });
    };
    started("first-id", "Checkout");
    const newest = started("second-id", "Dashboard");
    const cell = partOf(rowOf(ids.branch), "side");
    expect(textOf(cell)).toBe("Dashboard+1");
    expect(cell).toContain('role="img" aria-label="Planner: Dashboard, Codex; Checkout, Codex" title="Planner: Dashboard, Codex; Checkout, Codex"');
    for (const markup of [page(ids.branch), sidebar(newest)]) {
      expect(markup).toMatch(/<button type="button"[^>]*aria-describedby="([^"]+)"[^>]*>Planner<\/button><div id="\1"[^>]*role="tooltip"/);
      expect(markup).not.toContain("About Planner");
      expect(markup).not.toMatch(/first-id|second-id|Copy session id/);
    }
    expect(textOf(sidebar(newest), "|").replaceAll(/\|+/g, "|")).toContain(`${HELP}Dashboard|Codex|`);
    expect(textOf(sidebar(newest))).not.toContain("Recorded By");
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
    expect(markup.indexOf(">Description</h3>")).toBeLessThan(markup.indexOf(">Tasks</h3>"));
    expect(markup).not.toContain("No description provided.");
    const folded = container(markup, "Description");
    expect(textOf(/<summary[^>]*>(.*?)<\/summary>/s.exec(folded)![1]!)).toBe("Why: done");
    expect(folded).not.toMatch(/<details open/);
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

  test("has a Failed Checks container after its tasks only when some failed", () => {
    const markup = page(ids.task);
    expect(markup.indexOf('data-container="Failed Checks"')).toBeGreaterThan(markup.indexOf('data-container="Tasks"'));
    expect(textOf(container(markup, "Failed Checks"))).toContain("Failed Checks2 failed");
    expect(page(ids.nothing)).not.toContain("Failed Checks");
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

  test("offers no control that changes it: its only buttons sort the failed checks, show the rest of a long list or explain a word", () => {
    const long = store.createFeature(PLANNER, { name: "feat/long", baseBranch: "dev", baseCommit: "base", repo: "tools" });
    for (let n = 0; n < 12; n++) store.appendTask(PLANNER, { issueId: ids.issue, title: `Done ${n}`, featureId: long, state: "done", repo: "tools" });
    for (const markup of [page(ids.task), page(pullRequest(40, { feature_id: long, link_source: "tmb" }))]) {
      expect(markup).not.toMatch(/<(input|textarea|select|form)\b/);
      const buttons = [...markup.matchAll(/<button\b[^>]*>(.*?)<\/button>/gs)];
      expect(buttons.every(([button, label]) => button.includes("data-sort-target") || (button.includes('aria-describedby="') && textOf(label!) === "Planner") || textOf(label!) === "Show all 12")).toBe(true);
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
  const issuesOf = (markup: string) => /<section data-sidebar-section="Issues".*?<\/section>/s.exec(markup)![0];
  const issueLines = (markup: string) => shown(issuesOf(markup), "|").replaceAll(/\|+/g, "|");
  const rowsOf = (markup: string) => [...markup.matchAll(/data-task-row="([^"]*)">.*?<summary[^>]*>(.*?)<\/summary>/gs)].map(([, state, summary]) => ({ state, text: textOf(summary!, "|").replaceAll(/\|+/g, "|") }));
  const branchOf = (name: string) => store.createFeature(PLANNER, { name, baseBranch: "dev", baseCommit: "base", repo: "tools" });
  const taskOn = (featureId: string, title: string, state: string, issueId = ids.issue) => store.appendTask(PLANNER, { issueId, title, featureId, state, repo: "tools" });

  test("the sidebar lists the issues it closes apart from those it only cites, each a link with its share of the issue's tasks; one not in the record keeps its link to GitHub", () => {
    const second = store.mirror.createMirrored(SYNCER, "issue", { title: "A second goal", body: "", repo_id: store.registerRepo(HUMAN, "tools"), state: "open", remote: REMOTE, remote_id: "I6", remote_url: `https://${REMOTE}/issues/6` });
    taskOn(ids.feature, "For the second goal", "in_progress", second);
    const markup = page(pullRequest(43, { feature_id: ids.feature, link_source: "tmb", closes: JSON.stringify([5, 99]), closes_read: 1 }));
    expect(issueLines(markup)).toBe("|Issues|Closes|The goal|2 of this issue's 3 tasks will ship here|1 task is in no pull request yet|#99, not in this record|Only Cites|A second goal|This issue's only task will ship here|");
    for (const id of [ids.issue, second]) expect(issuesOf(markup)).toContain(`href="#/issues/${id}"`);
    expect(issuesOf(markup)).toContain(`href="https://${REMOTE}/issues/99"`);
    expect(container(markup, "Tasks")).toContain("For the second goal");
    expect(issueLines(page(ids.issueOnly))).toBe("|Issues|Closes|The goal|None of this issue's tasks shipped here|2 tasks will ship in|o/r#43|open|1 task is in no pull request yet|");
  });

  test("each issue has the circle of its status and priority before its title, as the Issues page draws it, and no badge; one not in the record has none", () => {
    const closed = store.mirror.createMirrored(SYNCER, "issue", { title: "A finished goal", body: "", repo_id: store.registerRepo(HUMAN, "tools"), state: "closed", remote: REMOTE, remote_id: "I6", remote_url: `https://${REMOTE}/issues/6` });
    write("UPDATE issues SET status = 'in_progress', status_category = 'started', priority = 'high' WHERE id = ?", ids.issue);
    taskOn(ids.feature, "For the finished goal", "in_progress", closed);
    const markup = issuesOf(page(pullRequest(43, { feature_id: ids.feature, link_source: "tmb", closes: JSON.stringify([5, 99]), closes_read: 1 })));
    const circleIn = (html: string) => /<span data-issue-status=.*?<\/svg><\/span>/s.exec(html)?.[0];
    const [started, notHeld, finished] = markup.split("<li data-linked-issue").slice(1) as [string, string, string];
    const listed = new Map(queries.issues().map((row) => [row.id, renderToStaticMarkup(createElement("p", null, issueRow(row, null).mark))]));
    for (const [item, id, name] of [[started, ids.issue, "In progress, high priority"], [finished, closed, "Closed, no priority"]] as const) {
      expect(namesIn(item)).toEqual([name]);
      expect(circleIn(item)).toBe(circleIn(listed.get(id)!)!);
      expect(item.indexOf("data-issue-status")).toBeLessThan(item.indexOf(`href="#/issues/${id}"`));
    }
    expect(started).toMatch(/<\/svg><\/span><\/span><div [^>]*><div><a [^>]*>The goal<\/a><\/div><p>/);
    expect(namesIn(notHeld)).toEqual([]);
    expect(notHeld).toContain("#99, not in this record");
    expect(markup).not.toContain("data-status-tone");
  });

  test("a long label in the sidebar is cut with an ellipsis inside its chip and keeps its full name as its title", () => {
    const long = "area/communication-between-every-agent-and-person";
    const markup = page(pullRequest(44, { labels: JSON.stringify(["bug", long]) }));
    for (const label of ["bug", long]) {
      const [, chip, text] = new RegExp(`<span class="(tmb-tinted[^"]*)"><span class="([^"]*)" title="${label}">${label}</span></span>`).exec(markup)!;
      expect(chip!.split(" ")).toContain("max-w-full");
      expect(text!.split(" ")).toEqual(expect.arrayContaining(["overflow-hidden", "text-ellipsis"]));
    }
  });

  test("the share line counts the issue's tasks in the pull request against all of them, in the words its state allows, and says all, none and the only one in words", () => {
    expect(shareLine("merged", 3, 5)).toBe("3 of this issue's 5 tasks shipped here");
    expect(shareLine("merged", 1, 1)).toBe("This issue's only task shipped here");
    expect(shareLine("open", 1, 5)).toBe("1 of this issue's 5 tasks will ship here");
    expect(shareLine("open", 0, 5)).toBe("None of this issue's tasks will ship here");
    expect(shareLine("open", 1200, 2400)).toBe("1,200 of this issue's 2,400 tasks will ship here");
    expect(shareLine("closed", 4, 4)).toBe("All 4 of this issue's tasks were in this pull request, closed without merging");
    expect(shareLine("closed", 1, 5)).toBe("1 of this issue's 5 tasks was in this pull request, closed without merging");
  });

  test("under an issue, the sidebar names each other pull request that ships the rest of its tasks, by title or by number with its state in words, and the tasks in none", () => {
    const detail = queries.pullRequestDetail(ids.branch)!;
    const other = { number: 22, state: "merged", draft: false, merged: true, opened_at: "2026-12-20T10:00:00Z", merged_at: "2026-12-21T10:00:00Z" };
    const elsewhere = [
      { ...other, id: "p22", title: "Round 22", url: `https://${REMOTE}/pull/22`, tasks: 2 },
      { ...other, id: "p23", number: 23, title: null, state: "open", draft: true, merged: false, merged_at: null, url: `https://${REMOTE}/pull/23`, tasks: 1 },
      { ...other, id: "p24", number: 24, title: "Dropped", state: "closed", merged: false, merged_at: null, url: `https://${REMOTE}/pull/24`, tasks: 1 },
    ];
    const share = { issue: { id: ids.issue, title: "The goal", state: "open" }, here: 2, total: 7, elsewhere, in_no_pull_request: 1 };
    const withShare = (fields: AnyRow) => renderToStaticMarkup(createElement(PullRequestPage, { detail: { ...detail, issue_tasks: [{ ...share, ...fields }] } }));
    const lines = /<ul data-ships-elsewhere="true"[^>]*>(.*?)<\/ul>/s.exec(withShare({}))![1]!;
    expect(lines.split("</li>").slice(0, -1).map((line) => shown(line, "|").replaceAll(/\|+/g, "|"))).toEqual(["|2 tasks shipped in|Round 22|merged|", "|1 task will ship in|o/r#23|draft|", "|1 task was in a pull request closed without merging:|Dropped|closed|", "|1 task is in no pull request yet"]);
    expect(lines).toContain('<a href="#/pulls/p22"');
    expect(lines).toContain("octicon-git-merge");
    expect(withShare({ elsewhere: [], in_no_pull_request: 0 })).not.toContain("data-ships-elsewhere");
  });

  test("a row's title takes the full width, up to two lines, with the state at its right end, and its facts wrap on their own line below it and are never cut, with few facts too", () => {
    const row = /<summary[^>]*>.*?<\/summary>/s.exec(container(page(ids.branch), "Tasks"))![0];
    const classesOf = (pattern: RegExp) => pattern.exec(row)![1]!.split(" ");
    expect(classesOf(/<span data-task-line="true" class="([^"]*)"/)).toEqual(expect.arrayContaining(["flex", "flex-col", "min-w-0", "flex-1"]));
    expect(row).toMatch(/<span class="[^"]*\bml-auto\b[^"]*"><span data-status-tone="[^"]*".*?<\/span><\/span><\/span><span data-task-facts="true"/);
    expect(classesOf(/<a href="#\/tasks\/[^"]*" title="[^"]*" class="([^"]*)"/)).toContain("line-clamp-2");
    expect(row.slice(row.indexOf("data-task-facts"))).not.toMatch(/truncate|overflow-hidden|line-clamp/);
    const [task] = queries.pullRequestDetail(ids.branch)!.tasks;
    const partlyPriced = { totals: [{ currency: "USD", low: 3.71, high: 3.71 }], partial: false, runs: 5, priced: 2, estimates: 1 };
    const priced = renderToStaticMarkup(createElement(TaskRow, { task: { ...task!, amount: partlyPriced }, work: null }));
    expect(textOf(priced).replaceAll("\u00a0", " ")).toContain("USD 3.71 est. estimate (2 of 5 runs, 3 not priced)");
    expect(priced).toContain("An estimate at list prices, not what was paid: 1 of 2 priced runs is an estimate");
  });

  test("a task of no issue names none", () => {
    const detail = queries.pullRequestDetail(ids.branch)!;
    const [first] = detail.tasks;
    const markup = renderToStaticMarkup(createElement(PullRequestPage, { detail: { ...detail, tasks: [{ ...first!, issue: null }] } }));
    expect(container(markup, "Tasks")).not.toContain("data-task-issue");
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
      maker: "Anthropic", billed_as: "not_recorded", api: null, model: "opus", requested_model: "best", ran_another_model: false, work_ms: 360_000, issue: { id: ids.issue, title: "The goal", state: "open" },
    } as never);
    expect(own).toMatchObject({ id: ids.ownTask, agent_runs: 0, maker: null, billed_as: "not_recorded", api: null, ran_another_model: false, model: null, requested_model: null, work_ms: null, commit_sha: null });
  });

  test("each task is one closed entry, as a run of the task's page is: marker, the word Task, its title linking to it, its state in icon and word, the facts the record holds and no other, and its issue", () => {
    const run = store.appendRun(WORKER, { taskId: ids.branchTask, role: "worker", startedAt: "2026-12-20T11:00:00.000Z" });
    write("UPDATE runs SET model = 'opus', ended_at = '2026-12-20T11:06:00.000Z' WHERE id = ?", run);
    write("UPDATE tasks SET commit_sha = 'abcdef1234567' WHERE id = ?", ids.branchTask);
    const section = container(page(ids.branch), "Tasks");
    expect(rowsOf(section)).toEqual([
      { state: "in_progress", text: `|Task|Own pull request|${IN_PROGRESS}|Issue |The goal|` },
      { state: "in_progress", text: `|Task|On the branch|${IN_PROGRESS}|opus · took 6 min · 1 run · |abcdef1| · |Issue |The goal|` },
    ]);
    expect(section).toContain('<span role="img" aria-label="Anthropic" title="Anthropic" data-maker-logo="Anthropic"');
    expect(section.split('role="img"')).toHaveLength(2);
    expect(section).toContain(`<a href="#/tasks/${ids.branchTask}" title="On the branch"`);
    expect(section).toContain(`href="#/issues/${ids.issue}"`);
    expect(section).toContain("octicon-");
    expect(section).not.toMatch(/<details open/);
    for (const absent of ["not applicable", "not measured", "not priced", "—"]) expect(textOf(section)).not.toContain(absent);
    const entry = (html: string, attribute: string) => new RegExp(`<li class="flex scroll-mt-4 gap-3" ${attribute}="[^"]*"><div class="flex w-10 shrink-0 flex-col items-center">`).test(html);
    const timeline = renderToStaticMarkup(createElement(TimelineSection, { detail: queries.taskDetail(ids.branchTask) }));
    expect([entry(section, "data-task-row"), entry(timeline, "data-timeline")]).toEqual([true, true]);
  });

  test("a row prints the tokens and the amount of a task whose runs were measured, and the heading how many are done and what they used together", () => {
    const [task] = queries.pullRequestDetail(ids.branch)!.tasks;
    const amount = { totals: [{ currency: "USD", low: 4.85, high: 4.85 }], partial: false, runs: 2, priced: 2, estimates: 0 };
    const measured = { ...task!, state: "done", agent_runs: 2, tokens: { total: 1_500_000, runs: 2, notMeasured: 0 }, amount };
    const tasks_usage = { tokens: { total: 2_000_000, runs: 3, notMeasured: 0 }, amount };
    const section = container(renderToStaticMarkup(createElement(PullRequestPage, { detail: { ...queries.pullRequestDetail(ids.branch)!, tasks: [measured, { ...task!, id: "t2" }], tasks_usage } })), "Tasks");
    expect(rowsOf(section)[0]).toEqual({ state: "done", text: "|Task|Own pull request|done|2 runs · |1.5M tokens| · |USD 4.85| | · |Issue |The goal|" });
    expect(textOf(/<span data-total="true"[^>]*>(.*?)<\/span><\/div>/s.exec(section)![1]!)).toMatch(/^1 of 2 done · 2M tokens · USD 4\.85.* · agent runs only$/);
    expect(section).toContain("What the planner used is not in them: it stands with its conversation");
  });

  test("a long list keeps every task that needs attention and the ten newest settled ones, the earlier behind a Show all button, then the abandoned ones in a closed fold", () => {
    const long = branchOf("feat/long");
    for (let n = 1; n <= 12; n++) taskOn(long, `Done ${n}`, "done");
    for (const [title, state] of [["Dropped a", "abandoned"], ["Dropped b", "abandoned"], ["Failed", "failed"], ["Reviewing", "in_review"], ["Working", "in_progress"]] as const) taskOn(long, title, state);
    const section = container(page(pullRequest(45, { feature_id: long, link_source: "tmb" })), "Tasks");
    const [open, folded] = section.split(/Abandoned \(2\)/);
    expect(rowsOf(open!).map((row) => row.text.split("|")[2])).toEqual([...Array.from({ length: 10 }, (_, n) => `Done ${n + 3}`), "Failed", "Reviewing", "Working"]);
    expect(textOf(/<button\b[^>]*>(.*?)<\/button>/s.exec(open!)![1]!)).toBe("Show all 12");
    expect(rowsOf(folded!).map((row) => row.text.split("|")[2])).toEqual(["Dropped a", "Dropped b"]);
    expect(section).not.toMatch(/<details open/);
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
      const inList = renderToStaticMarkup(taskParts(taskRow(task)).facts);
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

  test("stands beside its worktree, whose path is one line cut at its start, whole on hover and to copy", () => {
    const worktree = "/home/someone/shop/.tmb/worktrees/till";
    store.updateTask(PLANNER, ids.plainTask, { worktree });
    const markup = sidebar(ids.plainTask);
    expect(markup).toMatch(new RegExp(`<code dir="rtl" title="${worktree}" class="[^"]*truncate[^"]*"><bdi dir="ltr">${worktree}</bdi>`));
    expect(markup).toContain('aria-label="Copy worktree path"');
    expect(markup).not.toContain("break-all");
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

// The Trace page over a seeded record: each part and what an empty one says, each reason in words, possible connections apart
// from confirmed ones, links that keep the chosen repo and account, and the ways in from the pages of an issue, a task and a pull request.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TraceDetail, TraceKind } from "../../../src/dashboard/answers/index.ts";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { mirrorRow } from "../../lib/mirrored-rows.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { textOf } from "./html-text.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const { TracePage, TraceView } = await import(path.join(WEB, "views", "trace", "TraceView.tsx"));
const { IssuePage } = await import(path.join(WEB, "views", "issues", "IssuePage.tsx"));
const { TaskPage } = await import(path.join(WEB, "views", "tasks", "TaskPage.tsx"));
const { PullRequestPage } = await import(path.join(WEB, "views", "pulls", "PullRequestView.tsx"));
const { helpKey, PAGE_NAME, tourAt } = await import(path.join(WEB, "shared", "index.ts"));

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "codex" };
const USER = { decidedBy: "human", family: null } as const;
const BY_PLANNER = { decidedBy: "planner", family: "Claude" } as const;
const REMOTE = "github.com/o/r";

let record: TestRecord;
let store: Store;
let db: Database;
let queries: RecordQueries;

beforeEach(() => {
  record = openRecord();
  ({ store } = record);
  db = new Database(record.path, { readonly: true });
  queries = new RecordQueries(db);
});
afterEach(() => {
  db.close();
  record.close();
});

const draw = (element: ReactElement) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, element));
/** The page's words; a running status also draws its word letter by letter for the eye, which is left out. */
const shown = (html: string) => textOf(html, " ").replaceAll(/i\s+n\s+p\s+r\s+o\s+g\s+r\s+e\s+s\s+s/g, "").replaceAll("&#x27;", "'").replaceAll(/\s+/g, " ").replaceAll(/ ([.,:])/g, "$1").trim();
const detailOf = (kind: TraceKind, id: string): TraceDetail => queries.trace(kind, id)!;
const page = (kind: TraceKind, id: string) => draw(createElement(TracePage, { detail: detailOf(kind, id) }));
/** The words of each container of the page, by its title. */
const parts = (html: string): Record<string, string> => Object.fromEntries([...html.matchAll(/<section data-container="([^"]*)".*?<\/section>/gs)].map(([section, title]) => [title, shown(section)]));
const issue = (number: number, title: string, body = "") => mirrorRow(store, REMOTE, "issue", `I${number}`, { title, body, state: "open", remote_url: `https://${REMOTE}/issues/${number}` });
const decide = (issueId: string, body: string, attribution?: typeof USER | typeof BY_PLANNER) => store.appendComment(PLANNER, { issueId, kind: "decision", body, attribution });

/** A decision with open work, merged work, an assumption, a conflict and a mention. */
function change() {
  const [main, served, missing] = [issue(12, "The change", "## Required outcomes\n\n- [ ] it ends\n"), issue(15, "What builds on it"), issue(18, "What is missing")];
  const old = decide(main, "The old way");
  const decision = decide(main, "**This** way", USER);
  store.decisionLinks.add(PLANNER, decision, { kind: "replaces", targetId: old, reason: "it was slow" });
  store.decisionLinks.add(PLANNER, decision, { kind: "applies_to", targetId: served, reason: "it uses this way" });
  const open = store.appendTask(PLANNER, { issueId: main, title: "Second half", state: "in_progress" });
  store.endRun(PLANNER, store.appendRun(PLANNER, { taskId: open, role: "worker", requestedModel: "opus" }), { outcome: "finished", model: "gpt-6-codex" });
  const done = store.appendTask(PLANNER, { issueId: served, title: "Built on it", state: "in_progress" });
  store.updateTask(HUMAN, done, { state: "done", move: { cause: "merged", causeRef: null } });
  const pullRequest = mirrorRow(store, REMOTE, "pull_request", "P40", { url: `https://${REMOTE}/pull/40`, title: "Deliver it", state: "merged", task_id: done, link_source: "tmb" });
  const assumption = store.appendComment(PLANNER, { issueId: served, kind: "note", body: "We assume it holds", attribution: BY_PLANNER });
  store.decisionLinks.add(PLANNER, assumption, { kind: "waits_on", targetId: missing, reason: "nothing records it yet" });
  const conflict = decide(served, "Another way", BY_PLANNER);
  store.decisionLinks.add(PLANNER, conflict, { kind: "conflicts_with", targetId: decision, reason: "both cannot hold" });
  issue(21, "Only mentions it", "As in #12.");
  return { main, served, missing, old, decision, open, done, pullRequest, assumption, conflict };
}

describe("the page from a decision", () => {
  test("says what it starts from, then each part in its order", () => {
    const { decision } = change();
    const html = page("decision", decision);
    expect(Object.keys(parts(html))).toEqual(["Goal", "What Rests on This", "Possible Connections", "Decisions", "Work", "Waiting", "Linked Issues"]);
    expect(shown(html)).toStartWith("Trace of a decision This way on The change");
  });

  test("gives each confirmed group its entries, each with its reason in words", () => {
    const { decision } = change();
    const resting = parts(page("decision", decision))["What Rests on This"]!;
    const [open, merged, followUps] = [resting.indexOf("Open Work"), resting.indexOf("Merged, Worth Another Look"), resting.indexOf("Follow-ups")];
    expect(resting.slice(open, merged)).toContain("Task Second half in progress on The change It was started after this decision, on its issue The change.");
    expect(resting.slice(open, merged)).toContain("Issue What builds on it open This decision applies to it: it uses this way");
    expect(resting.slice(merged, followUps)).toContain("Task Built on it done on What builds on it #40 merged This decision applies to What builds on it: it uses this way");
    expect(resting.slice(followUps)).toContain("Assumption We assume it holds on What builds on it It waits on What is missing: nothing records it yet");
    expect(resting.slice(followUps)).toContain("Decision Another way on What builds on it It conflicts with this decision: both cannot hold");
    expect(resting.slice(followUps)).toContain("Decision The old way on The change This decision replaces it: it was slow");
  });

  test("keeps what only mentions its issue in a part of its own, which says so", () => {
    const { decision } = change();
    const found = parts(page("decision", decision));
    expect(found["Possible Connections"]).toBe(
      "Possible Connections These only mention this decision or its issue in text. No link is recorded, and they may not be related. Issue Only mentions it open Names only its issue, as “#12”, at line 1 of its body.",
    );
    expect(Object.entries(found).filter(([, words]) => words.includes("Only mentions it")).map(([title]) => title)).toEqual(["Possible Connections"]);
  });

  test("shows an abandoned task and a closed pull request the decision applies to, each with its state", () => {
    const [main, served] = [issue(12, "The change"), issue(15, "Given up")];
    const decision = decide(main, "This way", USER);
    const task = store.appendTask(PLANNER, { issueId: served, title: "Dropped", state: "abandoned" });
    const pullRequest = mirrorRow(store, REMOTE, "pull_request", "P40", { url: `https://${REMOTE}/pull/40`, title: "Never merged", state: "closed", task_id: task, link_source: "tmb" });
    for (const targetId of [task, pullRequest]) store.decisionLinks.add(PLANNER, decision, { kind: "applies_to", targetId, reason: "it was tried" });
    const groups = () => parts(page("decision", decision))["What Rests on This"]!.split("Merged, Worth Another Look") as [string, string];
    const inGroup = (words: string) => {
      expect(words).toContain("Task Dropped abandoned on Given up #40 closed This decision applies to it: it was tried");
      expect(words).toContain("Pull request Never merged closed This decision applies to it: it was tried");
    };
    inGroup(groups()[0]);
    store.updateIssue(HUMAN, served, { state: "closed" });
    inGroup(groups()[1]);
  });

  test("shows the planner's link on a decision the user signed since as a conflict, never as replaced", () => {
    const main = issue(12, "The change");
    const first = mirrorRow(store, REMOTE, "comment", "D1", { issue_id: main, kind: "decision", body: "The first", decided_by: "planner", agent_family: "Claude" });
    const second = decide(main, "The second", BY_PLANNER);
    for (const kind of ["replaces", "narrows"] as const) store.decisionLinks.add(PLANNER, second, { kind, targetId: first, reason: `it ${kind}` });
    store.mirror.takeEditedText({ kind: "tmb", source: "syncer" }, "comment", first, { body: "The first", decided_by: "human", agent_family: null }, null);
    const found = parts(page("decision", first));
    expect(found["Decisions"]).toMatch(/The second Decision in conflict decided by the planner .* In conflict with The first: it replaces .* The first Decision in conflict decided by the user .* In conflict with The second: it replaces In conflict with The second: it narrows/);
    expect(found["Decisions"]).not.toMatch(/Replaced by|Narrowed by/);
    for (const reason of ["it replaces", "it narrows"]) expect(found["What Rests on This"]).toContain(`It conflicts with this decision: ${reason}`);
  });

  test("shows two links of one pair that read as one conflict for one reason in one line, on its issue and on another", () => {
    for (const isElsewhere of [false, true]) {
      const main = issue(isElsewhere ? 14 : 12, "The change");
      const first = mirrorRow(store, REMOTE, "comment", `D${main}`, { issue_id: main, kind: "decision", body: "The first", decided_by: "planner", agent_family: "Claude" });
      const second = decide(isElsewhere ? issue(13, "Another") : main, "The second", BY_PLANNER);
      for (const kind of ["replaces", "narrows"] as const) store.decisionLinks.add(PLANNER, second, { kind, targetId: first, reason: "it is faster" });
      store.mirror.takeEditedText({ kind: "tmb", source: "syncer" }, "comment", first, { body: "The first", decided_by: "human", agent_family: null }, null);
      const [fromDecision, fromIssue] = [parts(page("decision", first)), parts(page("issue", main))];
      expect(fromDecision["What Rests on This"]!.split("it is faster")).toHaveLength(2);
      for (const found of [fromDecision, fromIssue]) expect(found["Decisions"]!.split("In conflict with The second: it is faster")).toHaveLength(2);
      expect(fromIssue["Decisions"]!.split("conflicts with The first: it is faster")).toHaveLength(isElsewhere ? 2 : 1);
    }
  });

  test("says in one line where each group is empty", () => {
    const found = parts(page("decision", decide(issue(30, "Alone"), "Stands alone", BY_PLANNER)));
    expect(found).toEqual({
      Goal: "Goal Issue Alone Part of No parent issue Milestone No milestone",
      "What Rests on This": "What Rests on This Open Work No open work rests on it. Merged, Worth Another Look No merged change rests on it. Follow-ups No other decision, note or blocked issue follows from it.",
      "Possible Connections": "Possible Connections No other text mentions this decision or its issue.",
      Decisions: expect.stringContaining("no later link recorded decided by the planner"),
      Work: "Work No task is recorded for this change.",
      Waiting: "Waiting Open Tasks No task is open. Outcomes Not Ticked No required outcome waits to be ticked.",
      "Linked Issues": "Linked Issues No other issue is linked.",
    });
  });
});

describe("the page from any other record", () => {
  test("has no part for what rests on a decision", () => {
    const { main, open, pullRequest } = change();
    for (const [kind, id] of [["issue", main], ["task", open], ["pull_request", pullRequest]] as const) expect(Object.keys(parts(page(kind, id)))).toEqual(["Goal", "Decisions", "Work", "Waiting", "Linked Issues"]);
  });

  test("says who decided, or that it is not recorded, and each status with its cause", () => {
    const { main } = change();
    const { Decisions: words } = parts(page("issue", main));
    expect(words).toMatch(/This way Decision in conflict decided by the user .* In conflict with Another way: both cannot hold Applies to What builds on it: it uses this way/);
    expect(words).toMatch(/The old way Decision replaced who decided is not recorded .* Replaced by This way: it was slow/);
  });

  test("marks a note that waits on an issue as an assumption, and no other note", () => {
    const { served, missing } = change();
    const note = store.appendComment(PLANNER, { issueId: served, kind: "note", body: "Just a note", attribution: BY_PLANNER });
    store.decisionLinks.add(PLANNER, note, { kind: "applies_to", targetId: missing, reason: "about it" });
    expect(parts(page("issue", served))["Decisions"]).toMatch(/Just a note Note no later link recorded written by the planner .* We assume it holds Assumption waiting .* Waits on What is missing, which is open: nothing records it yet/);
    store.updateIssue(HUMAN, missing, { state: "closed" });
    expect(parts(page("issue", served))["Decisions"]).toContain("It waited on What is missing, which is closed now: nothing records it yet");
  });

  test("names an issue with work and no decision as having no recorded reason", () => {
    const main = issue(31, "Undecided");
    store.appendTask(PLANNER, { issueId: main, title: "Work", state: "in_progress" });
    expect(parts(page("issue", main))["Decisions"]).toContain("No Recorded Reason These issues have work and no decision. Issue Undecided open");
  });

  test("shows each task's state, pull request, merge and agents, marking those of the branch", () => {
    const main = issue(32, "Worked on");
    const feature = store.createFeature(PLANNER, { name: "feat/x", baseBranch: "main", baseCommit: "b0" });
    const task = store.appendTask(PLANNER, { issueId: main, title: "The work", state: "in_progress", featureId: feature });
    store.endRun(PLANNER, store.appendRun(PLANNER, { taskId: task, role: "worker", requestedModel: "opus" }), { outcome: "finished", model: "gpt-6-codex" });
    store.appendRun({ ...PLANNER, host: "claude-code" }, { featureId: feature, role: "reviewer" });
    expect(parts(page("task", task))["Work"]).toBe(
      "Work 0 of 1 merged Task The work in progress Not merged Not in a pull request yet on Worked on Worker · Codex · gpt-6-codex, opus requested · 1 run Reviewer · Claude Code · model not recorded · 1 run · of the branch, for no single task",
    );
    expect(parts(page("task", task))["Waiting"]).toContain("Open Tasks Task The work in progress");
  });

  test("lists each conversation once under a task, with every role and host its sessions ran as", () => {
    const main = issue(35, "Handed on");
    const opened = (hostSessionId: string, role = "planner", parentId?: string) => ({ kind: "agent", role, host: "claude-code", session: store.openSession({ host: "claude-code", hostSessionId, role, ...(parentId === undefined ? {} : { parentId }) }) }) as const;
    const [before, other] = [opened("before"), opened("other")];
    const after = opened("after");
    store.conversations.joinListed(HUMAN, "claude-code", { id: "talk", hostSessionIds: ["before", "after"], currentHostSessionId: "after" }, { isCurrentInUse: true });
    const worker = opened("worker", "worker", before.session);
    store.sessions.setHostName(HUMAN, after.session, "The long talk");
    store.sessions.setHostName(HUMAN, other.session, "Another talk");
    const task = store.appendTask(before, { issueId: main, title: "The work", state: "in_progress" });
    for (const by of [after, worker, other]) store.updateTask(by, task, { title: `The work of ${by.session}` });
    const [{ conversations }] = detailOf("task", task).tasks as [TraceDetail["tasks"][number]];
    expect(conversations.map(({ session, ran_as }) => [session?.name, ran_as])).toEqual([
      ["The long talk", [{ role: "planner", host: "claude-code" }, { role: "worker", host: "claude-code" }]],
      ["Another talk", [{ role: "planner", host: "claude-code" }]],
    ]);
    const { Work: words } = parts(page("task", task));
    expect(words!.match(/The long talk/g)).toHaveLength(1);
    expect(words).toContain("The long talk · Planner on Claude Code · Worker on Claude Code");
  });

  test("says what an open outcome waits for, and how each issue is linked", () => {
    const { main, missing } = change();
    store.linkIssues(missing, "blocked_by", main, HUMAN);
    const found = parts(page("issue", main));
    expect(found["Waiting"]).toContain("Outcomes Not Ticked Not ticked it ends on The change");
    expect(found["Linked Issues"]).toBe("Linked Issues What is missing is blocked by this issue.");
  });

  test("gives a pull request tied to no work its name and no goal", () => {
    const alone = mirrorRow(store, REMOTE, "pull_request", "P50", { url: `https://${REMOTE}/pull/50`, title: "Alone", state: "open" });
    const found = parts(page("pull_request", alone));
    expect(found["Goal"]).toBe("Goal This pull request is linked to no issue, so no goal is recorded.");
    expect(found["Work"]).toContain("Pull Requests With No Task #50 open");
  });

  test("shows a long list's first rows in a box of its own that scrolls, and loads the next as its end comes near", () => {
    const main = issue(33, "Long");
    for (let n = 1; n <= 18; n += 1) store.appendTask(PLANNER, { issueId: main, title: `Step ${n}`, state: "in_progress" });
    const html = page("issue", main);
    const { Work: words } = parts(html);
    expect(words).toContain("Step 18");
    expect(words).toContain("Step 3 ");
    expect(words).not.toContain("Step 2 ");
    expect(html).not.toContain("Show all");
    const [box] = html.match(/<div data-list-box="Work"[^>]*>.*?<\/ol><div data-load-more=""/s) ?? [];
    expect(box).toMatch(/^<div data-list-box="Work"[^>]*class="max-h-[^"]*overflow-y-auto/);
    expect(box!.match(/data-traced-task=/g)).toHaveLength(16);
    expect(page("task", store.appendTask(PLANNER, { issueId: issue(36, "Short"), title: "Alone", state: "in_progress" }))).not.toContain("data-load-more");
  });
});

test("links keep the address's repo and account, and open each record's own page", () => {
  const { main, decision, done } = change();
  const held = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { hash: `#/trace/decision/${decision}?repo=shop&account=ada` }, addEventListener() {}, removeEventListener() {} } });
  let html: string;
  try {
    html = page("decision", decision);
  } finally {
    if (held === undefined) Reflect.deleteProperty(globalThis, "window");
    else Object.defineProperty(globalThis, "window", held);
  }
  const hrefs = [...html.matchAll(/href="(#[^"]*)"/g)].map(([, href]) => href!.replaceAll("&amp;", "&"));
  expect(hrefs).toContain(`#/tasks/${done}?repo=shop&account=ada`);
  expect(hrefs).toContain(`#/issues/${main}?entry=${decision}&repo=shop&account=ada`);
  expect(hrefs.filter((href) => !href.endsWith("repo=shop&account=ada"))).toEqual([]);
});

describe("the ways in", () => {
  const linkTo = (kind: TraceKind, id: string) => `href="#/trace/${kind}/${id}"`;

  test("stand on the pages of an issue, a task and a pull request, and on each decision, with its status where a link gives one", () => {
    const { main, served, open, pullRequest, old, decision, assumption, conflict } = change();
    const issuePage = (id: string) => draw(createElement(IssuePage, { id, detail: { ...queries.issueDetail(id), changed_on_remote: [] } }));
    const html = issuePage(main);
    for (const link of [linkTo("issue", main), linkTo("decision", old), linkTo("decision", decision)]) expect(html).toContain(link);
    expect(shown(html)).toMatch(/The old way Earlier decision replaced .* This way Newest decision in conflict/);
    const other = issuePage(served);
    expect(other).toContain(linkTo("decision", conflict));
    expect(other).not.toContain(linkTo("note", assumption));
    const plain = issue(34, "Plain");
    decide(plain, "Plainly", USER);
    expect(shown(issuePage(plain))).not.toContain("no later link recorded");
    expect(draw(createElement(TaskPage, { detail: queries.taskDetail(open) }))).toContain(linkTo("task", open));
    expect(draw(createElement(PullRequestPage, { detail: queries.pullRequestDetail(pullRequest) }))).toContain(linkTo("pull_request", pullRequest));
  });

  test("are buttons in the dashboard's style that are still links", () => {
    const { open } = change();
    const [link] = draw(createElement(TaskPage, { detail: queries.taskDetail(open) })).match(new RegExp(`<a [^>]*${linkTo("task", open)}[^>]*>`)) ?? [];
    expect(link).toContain("rounded-control border");
    expect(link).toContain("no-underline");
    expect(link).not.toContain("tmb-link");
  });

  test("lead to a page named Trace with no tour, which says what to do where the address names no record", () => {
    expect(PAGE_NAME[helpKey("trace", "issue")]).toBe("Trace");
    expect(tourAt("trace", "issue")).toBeNull();
    expect(shown(draw(createElement(TraceView, { kind: undefined, id: undefined })))).toContain("No Record Chosen Press Trace on an issue, a task, a pull request or a decision to follow it.");
  });
});

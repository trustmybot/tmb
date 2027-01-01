// An issue's page over a seeded record: its comments and its tasks, each folded to a summary, then its sidebar.
import { Database } from "bun:sqlite";
import { afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Actor } from "../../../src/engine/index.ts";
import { closePageWindow, openPageWindow } from "../../lib/page-window.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import type { FoldsReport } from "./container-folds-render.ts";
import { textOf } from "./html-text.ts";
import { PLANNER_MEANING } from "../../../src/dashboard/web/shared/help-copy.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const { IssuePage } = await import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "issues", "IssuePage.tsx"));
const { setUserName } = await import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "index.ts"));
const { firstLine } = await import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "ui", "index.ts"));

const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const REMOTE = "github.com/o/r";

let record: TestRecord;
let db: Database;
let queries: RecordQueries;

beforeEach(() => {
  record = openRecord();
  db = new Database(record.path, { readonly: true });
  queries = new RecordQueries(db);
});
afterEach(() => {
  setUserName(null);
  db.close();
  record.close();
});

function mirrored(fields: Record<string, unknown>): string {
  const { store } = record;
  return store.mirror.createMirrored(SYNCER, "issue", { title: "The goal", body: "", repo_id: store.registerRepo(HUMAN, null), state: "open", remote: REMOTE, remote_id: "I5", remote_url: `https://${REMOTE}/issues/5`, ...fields });
}

function page(id: string, fields: Record<string, unknown> = {}): string {
  const detail = { ...queries.issueDetail(id), changed_on_remote: [], ...fields };
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(IssuePage, { id, detail })));
}

/** Rendered text with the apostrophe React writes as an entity, its parts apart by one bar. */
const shown = (html: string) => textOf(html, "|").replaceAll("&#x27;", "'").replaceAll("\u00a0", " ").replaceAll(/\|+/g, "|");
const container = (markup: string, title: string) => new RegExp(`<section data-container="${title}".*?</section>`, "s").exec(markup)?.[0] ?? "";
const sidebarOf = (markup: string, title: string) => new RegExp(`<section data-sidebar-section="${title}".*?</section>`, "s").exec(markup)?.[0] ?? "";
const totalOf = (section: string) => textOf(/<span data-total="true"[^>]*>(.*?)<\/span>(?:<\/div>|<div class="ml-auto)/s.exec(section)![1]!).replaceAll("\u00a0", " ").trim();
const pullRequest = (number: number, fields: Record<string, unknown>) =>
  record.store.mirror.createMirrored(SYNCER, "pull_request", { url: `https://${REMOTE}/pull/${number}`, repo_id: record.store.registerRepo(HUMAN, null), state: "open", remote: REMOTE, remote_id: `P${number}`, link_source: "tmb", ...fields });
const task = (issueId: string, title: string, state = "in_progress", spec?: string) => record.store.appendTask(PLANNER, { issueId, title, state, spec });

describe("an issue's comments", () => {
  const entriesOf = (markup: string) => container(markup, "Comments").split(/(?=<li class="[^"]*" data-comment=)/).slice(1);
  const lineOf = (entry: string) => /<span data-first-line="true"[^>]*>(.*?)<\/span><span data-comment-facts/s.exec(entry)![1]!;
  const factsOf = (entry: string) => shown(/<span data-comment-facts="true"[^>]*>(.*?)<\/a>/s.exec(entry)![1]!).split("|").slice(1, 3);
  const LONG = "A note that runs past the length of a short one by some way, so that it is folded to a line and opens to all of it.";

  test("come first, over tasks, the description on top, then every entry by time, each closed and saying its first line, its kind, its author and its time", () => {
    const id = mirrored({ body: "## Goal\n\nA **dark** mode for [the page](https://example.com).\n\nMore." });
    const { store } = record;
    store.backdated("2026-12-21T10:00:00.000Z", () => store.appendComment(PLANNER, { issueId: id, kind: "decision", body: "- Use `localStorage`\n- not a cookie" }));
    store.backdated("2026-12-20T10:00:00.000Z", () => store.appendComment(HUMAN, { issueId: id, kind: "note", body: LONG }));
    store.backdated("2026-12-22T10:00:00.000Z", () => store.appendComment(HUMAN, { issueId: id, kind: "decision", body: "Ship it **now**." }));
    const markup = page(id);
    const entries = entriesOf(markup);
    expect(entries.map(lineOf)).toEqual(["Goal: A dark mode for the page.", LONG, "Use localStorage", "Ship it now."]);
    expect(entries.map((entry) => factsOf(entry))).toEqual([["Description", "tmb"], ["Note", "User"], ["Earlier decision", "Planner"], ["Newest decision", "User"]]);
    for (const entry of entries) {
      expect(entry).toMatch(/<details class/);
      expect(entry).toMatch(/<time /);
      expect(/<span data-first-line="true" class="([^"]*)"/.exec(entry)![1]!.split(" ")).toContain("truncate");
    }
    expect(totalOf(container(markup, "Comments"))).toBe("4 entries");
    expect(markup.indexOf('data-container="Comments"')).toBeLessThan(markup.indexOf('data-container="Tasks"'));
    expect(container(markup, "Comments").indexOf("<form")).toBeGreaterThan(container(markup, "Comments").lastIndexOf("data-comment"));
  });

  test("the user's entries are by git's name for them, with its letters, and by User and the icon when it has none", () => {
    const id = mirrored({});
    record.store.appendComment(HUMAN, { issueId: id, kind: "note", body: "Tested on a phone." });
    const chipOf = (entry: string) => /<span aria-hidden="true" class="tmb-tinted[^>]*>(.*?)<\/span>/s.exec(entry)![1]!;
    const unnamed = entriesOf(page(id))[1]!;
    expect(factsOf(unnamed)).toEqual(["Note", "User"]);
    expect(chipOf(unnamed)).toContain("<svg");
    setUserName("Ann Lee");
    const markup = page(id);
    const named = entriesOf(markup)[1]!;
    expect(factsOf(named)).toEqual(["Note", "Ann Lee"]);
    expect(chipOf(named)).toBe("AN");
    expect(shown(sidebarOf(markup, "Participants"))).toContain("|Ann Lee|");
    expect(shown(markup)).not.toContain("|User|");
  });

  test("a short note is all on its line, with nothing to open, unless its line leaves out marks", () => {
    const id = mirrored({});
    record.store.appendComment(HUMAN, { issueId: id, kind: "note", body: "Tested on a phone." });
    record.store.appendComment(HUMAN, { issueId: id, kind: "note", body: "See [the run](https://example.com)." });
    const [description, short, marked] = entriesOf(page(id));
    expect(lineOf(short!)).toBe("Tested on a phone.");
    expect(short).not.toContain("<details");
    expect(marked).toContain('href="https://example.com"');
    expect(lineOf(description!)).toBe("No description provided.");
    expect(description).not.toContain("<details");
  });

  test("the author filter stands in the head of the comments, before the button that opens them all, and not over the entries", () => {
    const id = mirrored({});
    for (const body of ["One line.\n\nMore of it.", "Another.\n\nMore of it."]) record.store.appendComment(HUMAN, { issueId: id, kind: "note", body });
    const comments = page(id).split('data-container="Comments"')[1]!;
    const head = comments.slice(0, comments.indexOf("<ol"));
    const [title, filter] = ["section-Comments", 'data-filter-menu="author"'].map((part) => head.indexOf(part));
    expect(title).toBeGreaterThan(-1);
    expect(filter).toBeGreaterThan(title!);
    expect(head.match(/<div class="[^"]*border-b/g)).toHaveLength(1);
    expect(comments.slice(comments.indexOf("<ol"))).not.toContain('data-filter-menu="author"');
  });

  test("each entry's time is a link that names it", () => {
    const id = mirrored({});
    const note = record.store.appendComment(HUMAN, { issueId: id, kind: "note", body: "Tested on a phone." });
    expect(entriesOf(page(id))[1]).toContain(`href="#/issues/${id}?entry=${note}"`);
  });
});

test("the discussion author filter keeps issue context, clears, and follows navigation", async () => {
  const { store } = record;
  const id = mirrored({ body: "The issue description" });
  const otherId = store.createIssue(HUMAN, { title: "Another issue", body: "Another description" });
  const human = store.appendComment(HUMAN, { issueId: id, kind: "note", body: "The human note" });
  store.mirror.createMirrored({ ...SYNCER, remote: "human" }, "comment", {
    issue_id: id, kind: "comment", body: "The mirrored comment", remote: REMOTE, remote_id: "C1", remote_author: "human",
  });
  const session = store.openSession({ host: "codex", hostSessionId: "discussion", role: "planner" });
  store.sessions.setHostName(PLANNER, session, "Dashboard design");
  const planner = store.appendComment({ ...PLANNER, host: "codex", session }, { issueId: id, kind: "decision", body: "The planner decision" });
  store.appendComment(PLANNER, { issueId: id, kind: "note", body: "Another planner's note" });
  store.appendComment(HUMAN, { issueId: otherId, kind: "note", body: "The other issue's note" });
  const comments = [
    ...queries.issueDetail(id)!.comments,
    { id: "unknown", kind: "comment", body: "An unattributed comment", opened_at: "2026-12-29T00:00:00Z" },
  ];

  type Element = { click(): void; textContent: string; open: boolean; querySelector(selector: string): Element | null; querySelectorAll(selector: string): Iterable<Element> };
  const dom = globalThis as unknown as {
    document: { body: { appendChild(el: Element): void }; createElement(tag: string): Element };
    IS_REACT_ACT_ENVIRONMENT?: boolean;
    location: { hash: string };
  };
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  let root: import("react-dom/client").Root | undefined;
  let restoreFetch: (() => void) | undefined;

  openPageWindow({ url: `http://127.0.0.1/#/issues/${id}` });
  try {
    const { createRoot } = await import("react-dom/client");
    dom.IS_REACT_ACT_ENVIRONMENT = true;
    const pendingRead = Object.assign(() => new Promise<Response>(() => {}), { preconnect: fetch.preconnect });
    const fetchRead = spyOn(globalThis, "fetch").mockImplementation(pendingRead);
    restoreFetch = () => fetchRead.mockRestore();
    const host = dom.document.createElement("div");
    dom.document.body.appendChild(host);
    const mountedRoot = createRoot(host as never);
    root = mountedRoot;
    const draw = (issueId: string) => act(async () => {
      const detail = queries.issueDetail(issueId)!;
      mountedRoot.render(createElement(QueryClientProvider, { client }, createElement(IssuePage, {
        id: issueId,
        detail: { ...detail, changed_on_remote: [], comments: issueId === id ? comments : detail.comments },
      })));
    });
    const lines = () => [...host.querySelectorAll("[data-comment] [data-first-line]")].map((entry) => entry.textContent);
    let offered: string[] = [];
    const pick = async (name: string) => {
      const menu = host.querySelector('[data-container="Comments"] [data-filter-menu="author"]');
      expect(menu).not.toBeNull();
      await act(async () => menu!.querySelector("button")!.click());
      offered = [...menu!.querySelectorAll('[role="option"]')].map((option) => option.querySelector(".truncate")!.textContent!);
      expect(offered).toContain(name);
      await act(async () => [...menu!.querySelectorAll('[role="option"]')][offered.indexOf(name)]!.click());
      await act(async () => menu!.querySelector("button")!.click());
    };

    await draw(id);
    const all = lines();
    expect(all).toHaveLength(6);
    await pick("User");
    expect(lines()).toEqual(["The issue description", "The human note"]);
    expect(host.querySelector(`a[href="#/issues/${id}?entry=${human}"]`)).not.toBeNull();
    expect(host.querySelector('[data-container="Comments"] form')).not.toBeNull();
    expect(host.querySelector("[data-edit-issue]")).not.toBeNull();
    await pick("@human");
    expect(lines()).toEqual(["The issue description", "The mirrored comment"]);
    await pick("Dashboard design");
    expect(lines()).toEqual(["The issue description", "The planner decision"]);
    await pick("No author");
    expect(lines()).toEqual(["The issue description", "An unattributed comment"]);
    await pick("Any author");
    expect(lines()).toEqual(all);

    setUserName("Human");
    await draw(id);
    await pick("Human");
    expect(lines()).toEqual(["The issue description", "The human note", "The mirrored comment"]);
    expect(offered).not.toContain("@human");
    setUserName(null);
    await draw(id);
    await pick("Any author");

    await pick("User");
    await act(async () => {
      dom.location.hash = `#/issues/${id}?entry=${planner}`;
      await Bun.sleep(20);
    });
    const plannerEntry = () => host.querySelector(`details:has(a[href^="#/issues/${id}?entry=${planner}"])`);
    expect(plannerEntry()?.open).toBe(true);
    await pick("User");
    expect(plannerEntry()).toBeNull();
    await act(async () => {
      dom.location.hash = `#/issues/${id}?entry=${planner}&account=another`;
      await Bun.sleep(20);
    });
    expect(plannerEntry()?.open).toBe(true);
    expect(lines()).toEqual(all);
    await pick("Dashboard design");
    await draw(otherId);
    expect(lines()).toEqual(["Another description", "The other issue's note"]);
  } finally {
    try {
      await act(async () => root?.unmount());
    } finally {
      client.clear();
      restoreFetch?.();
      await closePageWindow();
    }
  }
});

describe("who acted on an issue", () => {
  /** A planner in a session of its own, which its host shows as `name`. */
  function planner(name: string, host = "claude-code"): Actor {
    const session = record.store.openSession({ host, hostSessionId: name, role: "planner" });
    record.store.sessions.setHostName(PLANNER, session, name);
    return { kind: "agent", role: "planner", host, session };
  }
  const comment = (actor: Actor, issueId: string, fields: Record<string, unknown> = {}) => record.store.appendComment(actor, { issueId, kind: "note", body: "Read it.", ...fields });
  const authored = (id: string) => (queries.issueDetail(id)!.comments as Array<Record<string, unknown>>).map((row) => [row.author, row.author_session && (row.author_session as { name: string }).name]);

  test("two planners are two participants, each by its app's logo and its session's name, and one with no session is Planner", () => {
    const [dashboard, search] = [planner("Dashboard"), planner("Search", "codex")];
    const id = record.store.createIssue(dashboard, { title: "The goal", body: "" });
    for (const actor of [search, dashboard, { ...PLANNER, host: "codex" }, HUMAN]) comment(actor, id);
    const markup = page(id);
    const participants = sidebarOf(markup, "Participants");
    expect(shown(participants)).toBe("|Participants|Dashboard|Search|Planner|User|");
    expect([...participants.matchAll(/role="img" aria-label="([^"]+)" title="\1" data-app-logo/g)].map(([, app]) => app)).toEqual(["Claude Code", "Codex", "Codex"]);
    expect(shown(markup)).toMatch(/ by \|Dashboard\|/);
    expect(shown(sidebarOf(markup, "Recorded By"))).toBe("|Recorded By|Dashboard|");
    expect(container(markup, "Comments")).toMatch(/aria-label="Codex" title="Codex" data-app-logo="codex" class="[^"]*size-10/);
  });

  test("a decision of the user's that a planner recorded reads as the user's", () => {
    const actor = planner("Dashboard");
    const id = record.store.createIssue(HUMAN, { title: "The goal", body: "" });
    comment(actor, id, { kind: "decision", attribution: { decidedBy: "human", family: null } });
    comment(actor, id, { kind: "decision", attribution: { decidedBy: "planner", family: "Claude" } });
    expect(authored(id)).toEqual([["human", "Dashboard"], ["planner", "Dashboard"]]);
    const markup = page(id);
    expect(shown(sidebarOf(markup, "Participants"))).toBe("|Participants|User|Dashboard|");
    expect(container(markup, "Comments").match(/<ol>.*?<\/ol>/s)?.[0]?.split("data-app-logo")).toHaveLength(2);
  });

  /** An issue mirrored from `login`, with a note of the user's and a mirrored comment of `login`'s. */
  function writtenBy(login: string): string {
    const id = mirrored({});
    comment(HUMAN, id);
    record.store.mirror.createMirrored({ kind: "tmb", source: "syncer", remote: login }, "comment", { issue_id: id, kind: "comment", body: "Seen.", remote: REMOTE, remote_id: "C1", remote_author: login });
    return id;
  }

  test("the user is one participant when git's name for them is their login in another case, and two when it is not", () => {
    const id = writtenBy("ann-lee");
    const people = () => [...sidebarOf(page(id), "Participants").matchAll(/<li .*?<\/li>/gs)].map(([line]) => shown(line).split("|").at(-2));
    setUserName("Ann-Lee");
    expect(people()).toEqual(["tmb", "Ann-Lee"]);
    setUserName("Ann Lee");
    expect(people()).toEqual(["tmb", "Ann Lee", "ann-lee"]);
    setUserName(null);
    expect(people()).toEqual(["tmb", "User", "ann-lee"]);
  });

  test("a session the record does not hold is none", () => {
    const id = record.store.createIssue(PLANNER, { title: "The goal", body: "" });
    comment(planner("Dashboard"), id);
    const writable = new Database(record.path);
    writable.query("UPDATE comments SET created_by = json_set(created_by, '$.session', 'gone')").run();
    writable.close();
    expect(authored(id)).toEqual([["planner", null]]);
  });

  test("a list resolves each session once, however many rows name it", () => {
    const actor = planner("Dashboard");
    const queriesOfList = () => {
      const spy = spyOn(db, "query");
      const listed = queries.issues();
      const calls = spy.mock.calls.length;
      spy.mockRestore();
      return { listed: listed.length, calls };
    };
    record.store.createIssue(actor, { title: "The first", body: "" });
    const one = queriesOfList();
    for (let n = 0; n < 30; n++) record.store.createIssue(actor, { title: `Another ${n}`, body: "" });
    const many = queriesOfList();
    expect([one.listed, many.listed]).toEqual([1, 31]);
    expect(one.calls).toBeGreaterThan(1);
    expect(many.calls).toBe(one.calls);
  });
});

test("an issue's sidebar names each planner behind its tasks, with its app and no session id, shows a dash for none, and explains the word", () => {
  const id = mirrored({});
  const HELP = `|Planner|${PLANNER_MEANING}|`;
  expect(shown(sidebarOf(page(id), "Planner"))).toBe(`${HELP}—|`);
  for (const [host, hostSessionId, name] of [["codex", "codex-own-id", "Checkout"], ["claude-code", "claude-own-id", "Dashboard"]] as const) {
    const session = record.store.openSession({ host, hostSessionId, role: "planner" });
    record.store.sessions.setHostName(PLANNER, session, name);
    record.store.appendTask({ kind: "agent", role: "planner", host, session }, { issueId: id, title: name });
  }
  const section = sidebarOf(page(id), "Planner");
  expect(shown(section)).toBe(`${HELP}Dashboard|Claude Code|Checkout|Codex|`);
  expect(section).toMatch(/<button type="button"[^>]*aria-describedby="([^"]+)"[^>]*>Planner<\/button><div id="\1"[^>]*role="tooltip"/);
  expect(section).not.toContain("About Planner");
  expect(section).not.toMatch(/own-id|session id/);
  const { planners: _none, ...unread } = queries.issueDetail(id)!.issue as Record<string, unknown>;
  expect(shown(sidebarOf(page(id, { issue: unread }), "Planner"))).toBe(`${HELP}—|`);
});

describe("the first line of a text", () => {
  test.each([
    ["Plain.\nSecond.", "Plain."],
    ["# Title\n\n## Sub", "Title"],
    ["## Problem\nIt *breaks* on `null`.", "Problem: It breaks on null."],
    ["<!-- hidden -->\n\n![a chart](x.png) of ~~old~~ use", "a chart of old use"],
    ["| a | b |\n|---|---|\n| 1 | 2 |", "a b"],
    ["```ts\nconst a = 1;\nb();\n```", "const a = 1;"],
    ["> 1. quoted", "quoted"],
    ["<!-- only -->", ""],
    ["", ""],
  ])("%j reads %j", (text, line) => {
    expect(firstLine(text)).toBe(line);
  });
});

describe("an issue's tasks", () => {
  const rowsOf = (section: string) => [...section.matchAll(/data-task-row="([^"]*)">.*?<summary[^>]*>(.*?)<\/summary>/gs)].map(([, state, summary]) => ({ state, title: /<a href="#\/tasks\/[^"]*" title="([^"]*)"/.exec(summary!)?.[1], facts: shown(/<span data-task-facts="true"[^>]*>(.*)<\/span>/s.exec(summary!)![1]!) }));

  test("stand under its comments, oldest first, each closed with its state and the pull request it is in or that it is in none, the abandoned folded at the end", () => {
    const id = mirrored({});
    const first = task(id, "Dropped", "abandoned");
    const shipped = task(id, "Ships alone", "done");
    task(id, "Waits");
    const own = pullRequest(24, { task_id: shipped, title: "Ship it" });
    const markup = page(id);
    const section = container(markup, "Tasks");
    const [open, folded] = section.split(/Abandoned \(1\)/);
    expect(rowsOf(open!).map(({ state, title }) => [state, title])).toEqual([["done", "Ships alone"], ["in_progress", "Waits"]]);
    expect(rowsOf(open!)[0]!.facts).toContain("#24");
    expect(open).toContain(`href="#/pulls/${own}"`);
    expect(rowsOf(open!)[1]!.facts).toContain("Not in a pull request yet");
    expect(rowsOf(folded!).map(({ title }) => title)).toEqual(["Dropped"]);
    expect(folded).toContain(`href="#/tasks/${first}"`);
    expect(section).not.toMatch(/<details open/);
    expect(totalOf(section)).toBe("1 of 2 done · 1 abandoned");
  });

  test("are headed by their figures, each with what it leaves out in brackets after it, and none where it leaves nothing out", () => {
    const id = mirrored({});
    task(id, "Waits");
    const headedBy = (left: { notMeasured: number; priced: number }) => {
      const tasks_usage = { tokens: { total: 12_000_000, runs: 2, notMeasured: left.notMeasured }, amount: { totals: [{ currency: "USD", low: 10.43, high: 10.43 }], partial: false, runs: 2, priced: left.priced, estimates: 1 } };
      return totalOf(container(page(id, { tasks_usage }), "Tasks")).replaceAll(/\s+/g, " ");
    };
    expect(headedBy({ notMeasured: 1, priced: 1 })).toBe("0 of 1 done · 12M tokens (1 of 2 runs not measured) · USD 10.43 est. estimate (1 of 2 runs, 1 not priced) · agent runs only");
    expect(headedBy({ notMeasured: 0, priced: 2 })).toBe("0 of 1 done · 12M tokens · USD 10.43 est. estimate · agent runs only");
  });

  test("with none, it says so", () => {
    expect(container(page(mirrored({})), "Tasks")).toContain("No task is recorded for this issue yet.");
  });
});

describe("a container's button and its entries, on the issue's, the pull request's and the task's page", () => {
  let report: FoldsReport;
  beforeAll(async () => {
    const proc = Bun.spawn(["bun", path.join(import.meta.dir, "container-folds-render.ts")], { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) throw new Error(`container-folds-render.ts exited ${code}: ${err}`);
    report = JSON.parse(out) as FoldsReport;
  });
  const EXPAND = { button: "Expand all", label: "Expand all comments" };
  const COLLAPSE = { button: "Collapse all", label: "Collapse all comments" };

  test("one press opens every entry and the next closes them all", () => {
    expect(report.comments.first).toEqual({ ...EXPAND, open: [false, false, false] });
    expect(report.comments.afterExpand).toEqual({ ...COLLAPSE, open: [true, true, true] });
    expect(report.comments.afterCollapse).toEqual({ ...EXPAND, open: [false, false, false] });
  });

  test("an entry closed by hand closes alone and turns the button back to Expand all, and one opened by hand opens alone", () => {
    expect(report.comments.afterOneClosed).toEqual({ ...EXPAND, open: [true, false, true] });
    expect(report.comments.afterExpandAgain).toEqual({ ...COLLAPSE, open: [true, true, true] });
    expect(report.comments.afterOneOpened).toEqual({ ...EXPAND, open: [false, false, true] });
  });

  test("a container with a single entry has no button", () => {
    for (const single of [report.oneTask, report.taskPage.spec]) expect(single).toEqual({ button: null, label: null, open: [false] });
    expect(report.taskPage.runs).toEqual({ button: "Expand all", label: "Expand all runs & gates", open: [false, false] });
  });

  test("on Tasks it opens the ones behind Show all and the abandoned ones too, each with its intent at once and a loading state of its own, three reads at a time", () => {
    expect(report.tasks.first.open).toEqual(Array.from({ length: 13 }, () => false));
    expect(report.tasks.expanded).toEqual({ button: "Collapse all", label: "Collapse all tasks", open: Array.from({ length: 15 }, () => true), intents: 14, loading: 14, reads: 3 });
    expect(report.tasks.loaded.mostReadsAtOnce).toBe(3);
    expect(report.tasks.afterCollapse).toEqual({ ...report.tasks.first, rows: 12 });
  });

  test("an opened task shows its runs, each still closed, and a link to its page; opening one of them is no matter of the button's", () => {
    expect(report.tasks.loaded).toMatchObject({ entries: 24, nestedOpen: 0, pageLinks: 14 });
    expect(report.tasks.afterNestedOpened).toEqual({ button: "Collapse all", label: "Collapse all tasks", open: Array.from({ length: 15 }, () => true) });
  });

  test("a link to one entry opens it, and the fold it is in, and scrolls to it", () => {
    expect(report.linked).toEqual({ open: true, otherOpen: false, scrolledTo: true });
    expect(report.linkedAbandoned).toEqual({ groupOpen: true, open: true, scrolledTo: true });
  });
});

describe("an issue's development in the sidebar", () => {
  test("lists its pull requests, those that close it first and told apart in words from those that only cite it, and no task", () => {
    const id = mirrored({});
    pullRequest(26, { task_id: task(id, "Cites it", "done"), title: "Citing", closes: JSON.stringify([55]), closes_read: 1 });
    const closing = pullRequest(27, { title: "Closing", state: "merged", closes: JSON.stringify([5]), closes_read: 1 });
    const development = sidebarOf(page(id), "Development");
    expect(shown(development)).toBe("|Development|Pull Requests|o/r#27|merged|Closing|Closes this issue|o/r#26|open|Citing|Only cites this issue|");
    expect(development).toContain(`href="#/pulls/${closing}"`);
    for (const gone of ["#/tasks/", "Tasks", "progressbar"]) expect(development).not.toContain(gone);
  });
});

test("a linked issue has the status, status category and priority the issues list gives it, from either end of the link", () => {
  const { store } = record;
  const issue = (title: string) => store.createIssue(HUMAN, { title, body: "" });
  const [id, parent, child] = [issue("Centre"), issue("Parent"), issue("Child")];
  store.updateIssue(HUMAN, parent, { status: "in_progress", priority: "high" });
  store.updateIssue(HUMAN, child, { status: "not_planned" });
  store.linkIssues(id, "parent", parent, PLANNER);
  store.linkIssues(child, "parent", id, PLANNER);
  const { links, linked } = queries.issueDetail(id)!.relationships;
  expect(links).toMatchObject([{ id: parent, status: "in_progress", status_category: "started", priority: "high" }]);
  expect(linked).toMatchObject([{ id: child, status: "not_planned", status_category: "not_planned", priority: null }]);
  const listed = new Map(queries.issues().map((row) => [row.id, row]));
  for (const { id: other, status, status_category, priority } of [...links, ...linked]) expect(listed.get(other)).toMatchObject({ status, status_category, priority });
});

describe("an issue's linked branches", () => {
  test("are listed by name under Branches", () => {
    const markup = page(mirrored({ linked_branches: JSON.stringify(["feat/one", "fix/two"]) }));
    expect(markup).toContain('aria-label="Branches"');
    for (const name of ["feat/one", "fix/two"]) expect(markup).toContain(`>${name}</span>`);
  });

  test("add nothing when there are none, or none are stored", () => {
    for (const id of [mirrored({ linked_branches: "[]" }), record.store.createIssue(HUMAN, { title: "Local", body: "" })]) expect(page(id)).not.toContain('aria-label="Branches"');
  });
});

describe("a locked issue", () => {
  test("shows a lock icon and the word, with the stored reason", () => {
    const markup = page(mirrored({ locked: 1, lock_reason: "too heated" }));
    expect(markup).toContain("octicon-lock");
    expect(markup).toContain("Locked: too heated<");
  });

  test("shows the word alone when no reason is stored", () => {
    expect(page(mirrored({ locked: 1 }))).toContain("Locked<");
  });

  test("shows no badge when it is not locked, or is local", () => {
    for (const id of [mirrored({ locked: 0 }), record.store.createIssue(HUMAN, { title: "Local", body: "" })]) expect(page(id)).not.toContain("octicon-lock");
  });
});

describe("an issue's sync status", () => {
  const syncSection = (markup: string) => /<section data-sidebar-section="Sync".*?<\/section>/s.exec(markup)?.[0] ?? "";

  test("is Synced, with an icon and the issue's address on the remote, for an issue the record holds an address for", () => {
    const section = syncSection(page(mirrored({})));
    expect(section).toMatch(/<span data-sync-status="synced"[^>]*><svg[^>]*aria-hidden="true"[^>]*class="octicon octicon-sync"[^>]*>.*?<\/svg>Synced<\/span>/s);
    expect(section).toContain(`href="https://${REMOTE}/issues/5"`);
  });

  test("is Local, with an icon and no address, for an issue only the record holds", () => {
    const section = syncSection(page(record.store.createIssue(HUMAN, { title: "Local", body: "" })));
    expect(section).toMatch(/<span data-sync-status="local"[^>]*><svg[^>]*aria-hidden="true"[^>]*class="octicon octicon-device-desktop"[^>]*>.*?<\/svg>Local<\/span>/s);
    expect(section).not.toContain("<a ");
    expect(section).not.toContain("Synced");
  });
});

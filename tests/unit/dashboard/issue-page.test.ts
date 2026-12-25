// An issue's page over a seeded record: the branches linked to it on its remote, and its lock in words.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Actor } from "../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { textOf } from "./html-text.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const { IssuePage } = await import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "issues", "IssuePage.tsx"));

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
  db.close();
  record.close();
});

function mirrored(fields: Record<string, unknown>): string {
  const { store } = record;
  return store.mirror.createMirrored(SYNCER, "issue", { title: "The goal", body: "", repo_id: store.registerRepo(HUMAN, null), state: "open", remote: REMOTE, remote_id: "I5", remote_url: `https://${REMOTE}/issues/5`, ...fields });
}

function page(id: string): string {
  const detail = { ...queries.issueDetail(id), changed_on_remote: [] };
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(IssuePage, { id, detail })));
}

describe("an issue's linked pull requests", () => {
  /** Rendered text with the apostrophe React writes as an entity. */
  const shown = (html: string, separator = "") => textOf(html, separator).replaceAll("&#x27;", "'").replaceAll(/\|+/g, "|");
  const section = (markup: string) => /<section class="space-y-3"><h3 [^>]*>Linked pull requests<\/h3>.*?<\/section>/s.exec(markup)?.[0] ?? "";
  const entriesOf = (markup: string) => section(markup).split(/(?=<li class="flex gap-3" data-pull-request-group=)/).slice(1);
  const headersOf = (markup: string) => entriesOf(markup).map((entry) => shown(entry.slice(0, entry.indexOf("</h4>")), "|"));
  const taskTitlesOf = (entry: string) => [...entry.matchAll(/<a href="#\/tasks\/[^"]*" title="([^"]*)"/g)].map(([, title]) => title);
  const task = (issueId: string, title: string, state = "in_progress") => record.store.appendTask(PLANNER, { issueId, title, state });
  const pullRequest = (number: number, fields: Record<string, unknown>) =>
    record.store.mirror.createMirrored(SYNCER, "pull_request", { url: `https://${REMOTE}/pull/${number}`, repo_id: record.store.registerRepo(HUMAN, null), state: "open", remote: REMOTE, remote_id: `P${number}`, link_source: "tmb", ...fields });
  const withGroups = (id: string, groups: unknown[]) =>
    renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(IssuePage, { id, detail: { ...queries.issueDetail(id), changed_on_remote: [], task_groups: groups } })));

  test("are a timeline after the issue's body and before its comments: one folded entry per pull request with its share of the issue's tasks, and a last entry for the tasks in none", () => {
    const id = mirrored({});
    const shipped = task(id, "Ships alone");
    const waiting = task(id, "Waits");
    const own = pullRequest(24, { task_id: shipped, title: "Ship it" });
    record.store.appendComment(HUMAN, { issueId: id, kind: "note", body: "A long note that is drawn as a card of its own, since it runs past the length of a short one by some way." });
    const markup = page(id);
    expect(headersOf(markup)).toEqual(["|Pull request|Ship it|open|references this issue · 1 of this issue's 2 tasks will ship in it · 1 in progress|", "|Not in a pull request yet|1 task · 1 in progress|"]);
    const [linked, unbound] = entriesOf(markup);
    expect(linked).toContain(`<a href="#/pulls/${own}" title="Ship it"`);
    expect(linked).toMatch(/<span data-entry-kind="true" data-cited="true"[^>]*><svg[^>]*octicon-link[^>]*>.*?<\/svg>Pull request<\/span>/);
    expect(linked).toMatch(/^<li class="flex gap-3" data-pull-request-group="[^"]+"><div class="flex w-10 shrink-0 flex-col items-center"><span class="[^"]*"><svg[^>]*octicon-git-pull-request".*?<span aria-hidden="true" class="w-0\.5 flex-1 bg-\(--tmb-line\)">/s);
    expect(taskTitlesOf(linked!)).toEqual(["Ships alone"]);
    expect(linked).toContain(`href="#/tasks/${shipped}"`);
    expect(unbound).toMatch(/^<li class="flex gap-3" data-pull-request-group=""><div class="flex w-10 shrink-0 flex-col items-center"><span class="[^"]*"><svg[^>]*octicon-tasklist/);
    expect(unbound!.slice(0, unbound!.indexOf("</h4>"))).not.toContain("octicon-link");
    expect(unbound).toContain(`href="#/tasks/${waiting}"`);
    expect(shown(linked!.match(/aria-label="([^"]*tasks in [^"]*)"/)![1]!)).toBe("This issue's tasks in Ship it");
    for (const entry of [linked!, unbound!]) {
      const [, controls] = /<button type="button" aria-expanded="false" aria-controls="([^"]+)" aria-label="[^"]*[Tt]asks in [^"]+"/.exec(entry)!;
      expect(entry).toContain(`<div id="${controls}" hidden="" class="`);
      expect(entry).toContain('<ol data-task-timeline="true"><li class="flex gap-3" data-task-row="in_progress">');
      expect(entry).toMatch(/<span data-entry-kind="true"[^>]*>Task<\/span>/);
    }
    const [body, comment] = [markup.indexOf("data-comment"), markup.lastIndexOf("data-comment")];
    expect(body).toBeLessThan(markup.indexOf(">Linked pull requests</h3>"));
    expect(markup.indexOf(">Linked pull requests</h3>")).toBeLessThan(comment);
    expect(shown(section(markup))).not.toMatch(/contain/i);
    expect(markup).toContain('data-sidebar-section="Development"');
  });

  test("come oldest first as the read gives them, each with its state's icon and word and a title or its repo and number; a task abandoned is in no share", () => {
    const id = mirrored({});
    for (const title of ["First", "Second", "Third", "Given up"]) task(id, title, title === "Given up" ? "abandoned" : "done");
    pullRequest(24, { task_id: task(id, "Fifth"), title: "Ship it" });
    const all = (queries.issueDetail(id)!.task_groups as Array<{ tasks: Array<{ title: string }> }>).flatMap((group) => group.tasks);
    const [first, second, third, givenUp] = ["First", "Second", "Third", "Given up"].map((title) => all.find((listed) => listed.title === title)!);
    const bound = { number: 21, title: "Round 21", state: "merged", url: `https://${REMOTE}/pull/21`, draft: false, merged: true, opened_at: "2026-12-20T10:00:00Z", merged_at: "2026-12-21T10:00:00Z" };
    const markup = withGroups(id, [
      { pull_request: { ...bound, id: "p21" }, closes_issue: true, tasks: [first, second] },
      { pull_request: { ...bound, id: "p22", number: 22, title: null, state: "open", draft: true, merged: false, merged_at: null, url: `https://${REMOTE}/pull/22` }, tasks: [third, givenUp] },
      { pull_request: { ...bound, id: "p23", number: 23, title: "Dropped", state: "closed", merged: false, merged_at: null, url: `https://${REMOTE}/pull/23` }, tasks: [givenUp] },
    ]);
    expect(headersOf(markup)).toEqual([
      "|Pull request|Round 21|merged|closes this issue · 2 of this issue's 3 tasks shipped in it · 2 done|",
      "|Pull request|o/r#22|draft|references this issue · 1 of this issue's 3 tasks will ship in it · 1 done, 1 abandoned|",
      "|Pull request|Dropped|closed|references this issue · None of this issue's tasks were in this pull request, closed without merging · 1 abandoned|",
    ]);
    const [merged, draft, closed] = entriesOf(markup);
    expect(merged!.slice(0, merged!.indexOf("</svg>"))).toContain("octicon-git-merge");
    expect(draft!.slice(0, draft!.indexOf("</svg>"))).toContain("octicon-git-pull-request-draft");
    expect(closed!.slice(0, closed!.indexOf("</svg>"))).toContain("octicon-git-pull-request-closed");
    expect(taskTitlesOf(merged!)).toEqual(["First", "Second"]);
    expect([...closed!.matchAll(/bg-\(--tmb-line\)/g)]).toHaveLength(0);
    const whole = withGroups(id, [{ pull_request: { ...bound, id: "p21" }, tasks: [first, second, third] }]);
    expect(headersOf(whole)).toEqual(["|Pull request|Round 21|merged|references this issue · All 3 of this issue's tasks shipped in it · 3 done|"]);
  });

  test("one that lists the issue among those it closes says it closes it, as its own page does", () => {
    const id = mirrored({});
    const closing = pullRequest(26, { task_id: task(id, "Closes it"), title: "Closing", closes: JSON.stringify([5]), closes_read: 1 });
    pullRequest(27, { task_id: task(id, "Cites it"), title: "Citing", closes: JSON.stringify([55]), closes_read: 1 });
    expect(headersOf(page(id)).map((header) => header.split(" · ")[0])).toEqual(["|Pull request|Closing|open|closes this issue", "|Pull request|Citing|open|references this issue"]);
    expect(queries.pullRequestDetail(closing)!.issues.map(({ issue }) => issue?.id)).toEqual([id]);
  });

  test("one that closes the issue and holds none of its tasks says so by its state, with no fold, beside one that holds several", () => {
    const id = mirrored({});
    const feature = record.store.createFeature(PLANNER, { name: "feat/shared", baseBranch: "dev", baseCommit: "base" });
    for (const title of ["First", "Second"]) record.store.appendTask(PLANNER, { issueId: id, title, state: "in_progress", featureId: feature });
    pullRequest(26, { feature_id: feature, title: "Holds both", remote_created_at: "2026-12-20T10:00:00Z" });
    const closes = { closes: JSON.stringify([5]), closes_read: 1 };
    pullRequest(27, { ...closes, title: "Closing", state: "merged", remote_created_at: "2026-12-21T10:00:00Z", remote_merged_at: "2026-12-21T11:00:00Z" });
    pullRequest(28, { ...closes, title: "Waiting", remote_created_at: "2026-12-22T10:00:00Z" });
    pullRequest(29, { ...closes, title: "Dropped", state: "closed", remote_created_at: "2026-12-23T10:00:00Z" });
    const markup = page(id);
    expect(headersOf(markup)).toEqual([
      "|Pull request|Holds both|open|references this issue · All 2 of this issue's tasks will ship in it · 2 in progress|",
      "|Pull request|Closing|merged|closes this issue · None of this issue's tasks shipped in it|",
      "|Pull request|Waiting|open|closes this issue · None of this issue's tasks will ship in it|",
      "|Pull request|Dropped|closed|closes this issue · None of this issue's tasks were in this pull request, closed without merging|",
    ]);
    const [holder, ...closing] = entriesOf(markup);
    expect(holder).toContain("aria-expanded");
    for (const entry of closing) for (const gone of ["<button", "aria-expanded", "data-task-row", "octicon-chevron-right"]) expect(entry).not.toContain(gone);
  });

  test("an issue with no task shows the section when a pull request closes it", () => {
    const id = mirrored({});
    pullRequest(26, { title: "Closing", closes: JSON.stringify([5]), closes_read: 1 });
    expect(headersOf(page(id))).toEqual(["|Pull request|Closing|open|closes this issue · None of this issue's tasks will ship in it|"]);
  });

  test("an issue with no task that no pull request closes has no such section", () => {
    expect(page(mirrored({}))).not.toContain("Linked pull requests");
  });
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

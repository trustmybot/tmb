// The Messages page and an issue's Messages section, drawn from what the reads answer over a record the engine's own acts wrote.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { MessageThreads } from "../../../src/dashboard/answers/index.ts";
import { registerNewsAtStartOnly } from "../../lib/record.ts";
import { textOf } from "./html-text.ts";
import type { DialogReport, LostReport, RefreshReport, Scenario } from "./messages-refresh-render.ts";
import { MessagesRecord } from "./messages-record.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const { MESSAGE_FILTERS, MessagesView } = await import(path.join(WEB, "views", "messages", "index.ts"));
const { facetOptions, readChoice } = await import(path.join(WEB, "shared", "index.ts"));
const { clockWords, hearsWords } = await import(path.join(WEB, "views", "messages", "looks.tsx"));
const { IssuePage } = await import(path.join(WEB, "views", "issues", "IssuePage.tsx"));

const RECORD_ID = /[0-7][0-9A-HJKMNP-TV-Z]{25}/;
/** A host that tells its sessions nothing at a turn: tmb ships none. */
const QUIET_HOST = "host-quiet";
registerNewsAtStartOnly(QUIET_HOST);
const STORED_WORDS = /submitted|working|completed|canceled|rejected|lifted|bro2bro/i;

const SYNCER = { kind: "tmb", source: "syncer" } as const;
const DEV = { remote: "github.com/o/r", branch: "dev" };

const globals = globalThis as { window?: unknown };
let record: MessagesRecord;

beforeEach(() => {
  record = new MessagesRecord();
  for (const name of ["communication", "dashboard", "code graph"]) record.open(name);
});
afterEach(() => {
  setSystemTime();
  delete globals.window;
  record.close();
});

const shown = (html: string) => textOf(html, "|").replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replaceAll(/\|+/g, "|");
const words = (html: string) => textOf(html).replaceAll("&#x27;", "'").replaceAll("&quot;", '"');
const drawn = (client: QueryClient, element: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(QueryClientProvider, { client }, element));
/** The app names the logos in `html` say, in order. */
const logos = (html: string) => [...html.matchAll(/<span role="img" aria-label="([^"]*)" title="\1"/g)].map(([, app]) => app);
const newClient = () => new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, enabled: false } } });

/** The page at `#/messages`, with `id` the thread its address names and `query` its filters. */
function page(id?: string, query = "", offsets = [0]): string {
  globals.window = { location: { hash: `#/messages${id === undefined ? "" : `/${id}`}${query === "" ? "" : `?${query}`}` } };
  const pages = offsets.map((offset) => record.list(query, offset));
  const list = pages[0]!;
  const client = newClient();
  client.setQueryData([query === "" ? "messages" : `messages?${query}`, "pages"], { pages, pageParams: offsets });
  const open = id ?? list.rows[0]?.id;
  if (open !== undefined) client.setQueryData([`messages/${open}`], record.detail(open));
  return drawn(client, createElement(MessagesView, { id }));
}

/** What the filter `key` offers with the filters of `query` in force, each with how many threads hold it; a session by its address, as the page alone knows its name. */
function offeredIn(key: string, query = ""): string[] {
  const rows = record.list(query).offered.flatMap(({ count, ...values }) => Array(count).fill(values));
  const field = MESSAGE_FILTERS.find((filter: { key: string }) => filter.key === key);
  return facetOptions(rows, MESSAGE_FILTERS, readChoice(new URLSearchParams(query), MESSAGE_FILTERS), field).map(({ name, count }: { name: string; count: number }) => `${name} ${count}`);
}

const items = (html: string, list = "Threads") => [...(new RegExp(`<ul role="list" aria-label="${list}".*?</ul>`, "s").exec(html)?.[0] ?? "").matchAll(/<li>.*?<\/li>/gs)].map(([item]) => item);
const thread = (html: string) => /<article.*<\/article>/s.exec(html)![0];
const entries = (html: string) => [...thread(html).matchAll(/<li [^>]*data-message.*?<\/li>/gs)].map(([entry]) => entry);

/** The agreed example: a request to everyone about an issue, claimed, handed over and answered. */
function failingTest(): { id: string; issue: string } {
  const issue = record.issue("Lint tests fail");
  const { id } = record.as("communication").request("The **test** job fails on dev.\n\n<b>Who</b> can fix it?", undefined, issue);
  record.tell("dashboard");
  record.as("code graph").claim({ message: id });
  record.as("code graph").handOver({ message: id }, "dashboard");
  record.as("dashboard").answer(id, "Fixed: two test files had no timeout.");
  return { id, issue };
}

describe("the list", () => {
  test("stands under the heading Between bros", () => {
    record.as("communication").notice("Hold merges into dev");
    expect(page()).toMatch(/<section aria-labelledby="threads-heading"[^>]*><h2 id="threads-heading"[^>]*>Between bros<\/h2>/);
  });

  test("shows each thread's title, state as an icon and a word, kind, sender and receivers, newest first", () => {
    record.as("communication").notice("Hold merges into dev");
    const review = record.as("communication").request("Review the schema draft", "dashboard").id;
    record.as("dashboard").claim({ message: review });
    const html = page();
    expect(items(html).map((item) => words(item))).toEqual(["Review the schema draftClaimed by dashboardRequest from communication to dashboard", "Hold merges into devActiveNotice from communication to everyone"]);
    expect(items(html).map(logos)).toEqual([Array(3).fill("Claude Code"), ["Claude Code"]]);
    for (const item of items(html)) expect(item).toMatch(/data-thread-state="[^"]+"><svg[^>]*aria-hidden="true"/);
  });

  test("opens the newest thread when the address names none, and marks the open one by more than colour", () => {
    record.as("communication").notice("Older");
    record.as("communication").notice("Newer");
    const [newer, older] = items(page());
    expect(newer).toMatch(/aria-current="true"[^>]*><span class="[^"]*font-semibold/);
    expect(older).not.toContain("aria-current");
    expect(older).toMatch(/font-medium/);
    expect(thread(page())).toContain("Newer");
  });

  test("keeps the filters in the link to each thread, and says so when they leave none", () => {
    const { id } = record.as("communication").notice("Hold merges into dev");
    expect(page(undefined, "kind=notice")).toContain(`href="#/messages/${id}?kind=notice"`);
    const none = page(undefined, "kind=request");
    expect(words(none)).toContain("No messages match these filters");
    expect(words(none)).toContain("Kind: Request");
  });

  test("loads its next threads without a button, and nothing once all are shown", () => {
    record.as("communication").notice("Hold merges into dev");
    expect(page()).not.toContain("data-load-more");
    const list = record.list();
    const client = newClient();
    client.setQueryData(["messages", "pages"], { pages: [{ ...list, matching: list.matching + 1 }], pageParams: [0] });
    const html = drawn(client, createElement(MessagesView, { id: undefined }));
    expect(html).toMatch(/<div data-load-more=""[^>]*><p role="status"><\/p><\/div>/);
    expect(html).not.toContain("Show more");
  });

  test("offers in each menu every value the threads hold, with how many hold it under the other filters, on every page read", () => {
    record.open("bare", null, "codex");
    record.as("bare").notice("Hold merges into dev");
    const review = record.as("communication").request("Review the schema draft", "dashboard").id;
    record.as("dashboard").claim({ message: review });
    for (const text of ["Who can review this?", "Who can merge this?"]) record.as("communication").request(text);
    record.user.notice("Stop starting tasks");
    const menus = (query?: string) => ["session", "kind", "state"].map((key) => offeredIn(key, query));
    expect(menus()).toEqual([
      ["Communication 3", "Codex 1", "Dashboard 1"],
      ["Notice 2", "Request 3"],
      ["Not claimed 2", "Claimed 1", "Active 2"],
    ]);
    const both = page(undefined, "", [0, 3]);
    expect(items(both, "Your messages")).toHaveLength(1);
    expect(items(both)).toHaveLength(4);
    expect(menus("kind=request&state=working")).toEqual([
      ["Communication 1", "Dashboard 1", "Codex 0"],
      ["Notice 0", "Request 1"],
      ["Not claimed 2", "Claimed 1", "Active 0"],
    ]);
  });

  test("shows one side at a time on a phone, the thread with a way back that keeps the filters", () => {
    const { id } = record.as("communication").notice("Hold merges into dev");
    const sides = (html: string) => [/<div [^>]*data-message-lists=""[^>]*class="([^"]*)"/.exec(html)![1]!, /<div class="([^"]*)" data-tour="open-thread"/.exec(html)![1]!].map((classes) => classes.split(" ").includes("hidden"));
    expect(sides(page())).toEqual([false, true]);
    expect(sides(page(id, "kind=notice"))).toEqual([true, false]);
    expect(page(id, "kind=notice")).toMatch(/<div class="[^"]*md:hidden"><a href="#\/messages\?kind=notice" aria-label="Back to Messages"/);
  });
});

describe("the user's messages", () => {
  const ACTIONS = ["Message all bros", "Replace", "End", "Send again"];
  const buttons = (html: string) => [...html.matchAll(/<button.*?<\/button>/gs)].map(([button]) => words(button)).filter((name) => ACTIONS.includes(name));

  test("stand above those between sessions under a heading of their own, with their state and how many have read each", () => {
    record.as("communication").notice("Hold merges into dev");
    expect(words(page())).not.toContain("To all bros");
    expect(buttons(page())).toEqual(["Message all bros"]);
    const ended = record.user.notice("Read the plan").id;
    record.tell("dashboard");
    record.user.end(ended);
    record.user.notice("Stop starting **tasks**");
    record.tell("dashboard");
    const html = page();
    expect([...html.matchAll(/<h2 id[^>]*>(.*?)<\/h2>/g)].map(([, heading]) => heading)).toEqual(["To all bros", "Between bros"]);
    expect(items(html, "Your messages").map((item) => shown(item).split("|").filter(Boolean))).toEqual([
      ["Stop starting tasks", "Active", "Read by 1 of 3"],
      ["Read the plan", "Ended", "Read by 1"],
    ]);
    for (const item of items(html, "Your messages")) expect(item).toMatch(/data-thread-state="[^"]+"><svg[^>]*aria-hidden="true"/);
    expect(items(html)).toHaveLength(1);
    const filtered = page(undefined, "state=lifted");
    expect(items(filtered, "Your messages")).toHaveLength(1);
    expect(words(filtered)).toContain("No messages between bros match these filters");
  });

  test("open as from You to @all, with who has read it and when, and when each other session will, and no field to answer in", () => {
    record.open("agy", "Schema", QUIET_HOST);
    const { id } = record.user.notice("Stop starting **tasks**");
    record.tell("dashboard");
    const html = page(id);
    const open = thread(html);
    expect(words(open)).toMatch(/^You @all · .*\d\d:\d\d.*ActiveStop starting tasks\s*ReplaceEndWho has read it/);
    expect(open).toMatch(/<span aria-hidden="true"[^>]*><svg/);
    expect(open).toContain("<strong>tasks</strong>");
    const readers = items(open.replaceAll(/<li [^>]*>/g, "<li>"), "Who has read it");
    expect(readers.map(words)[0]).toMatch(/^dashboard Read, .*\d\d:\d\d/);
    expect(readers.map(words).slice(1).sort()).toEqual([
      "Host Quiet · Schema Not read yet: reads it when it starts or lists its messages",
      "code graph Not read yet: reads it at its next turn",
      "communication Not read yet: reads it at its next turn",
    ]);
    for (const reader of readers) expect(reader).toMatch(/^<li><svg/);
    expect(readers.flatMap(logos)).toEqual(Array(3).fill("Claude Code"));
    expect(open).not.toMatch(/<(?:textarea|input)\b/);
    expect(words(html)).not.toMatch(/Host not recorded|broadcast/i);
    expect(words(html)).not.toMatch(RECORD_ID);
  });

  test("say of each open session that a command can wake that tmb wakes it if it is idle", () => {
    record.wakeHosts.add("codex");
    record.open("schema", "schema", "codex");
    record.open("gone", "gone", "codex");
    record.disconnect("gone");
    const { id } = record.user.notice("Stop starting tasks");
    const readers = items(thread(page(id)).replaceAll(/<li [^>]*>/g, "<li>"), "Who has read it").map(words);
    expect(readers).toContain("schema Not read yet: tmb wakes it if it is idle");
    expect(readers.filter((reader) => reader.includes("tmb wakes"))).toHaveLength(1);
  });

  test("say when they ended and list their readers alone, and can then only be sent again", () => {
    const { id } = record.user.notice("Stop starting tasks");
    record.tell("dashboard");
    record.user.end(id);
    const open = thread(page(id));
    expect(words(open)).toMatch(/Ended, [^S]*\d\d:\d\d/);
    expect(buttons(open)).toEqual(["Send again"]);
    expect(words(open)).toMatch(/Who has read itdashboard Read, /);
    expect(words(open)).not.toContain("Not read yet");
    const unheard = record.user.notice("Never mind").id;
    record.user.end(unheard);
    expect(words(thread(page(unheard)))).toEndWith("No bro read it before it ended.");
  });
});

describe("an open thread", () => {
  test("reads as a conversation: its messages, who read each, and what happened between them, in order", () => {
    const { id, issue } = failingTest();
    const html = page(id);
    const time = String.raw`[^|]*\d\d:\d\d[^|]*`;
    const lines = entries(html).map((entry) => words(entry));
    expect(lines).toHaveLength(5);
    expect(lines[0]).toMatch(new RegExp(`^communication ${time}The test job fails on dev\\.\\s*.*can fix it\\?Read by .*dashboard`, "s"));
    expect(lines[1]).toMatch(/^code graph claimed this, /);
    expect(lines[2]).toMatch(/^code graph handed this to dashboard, /);
    expect(lines.slice(3).join("\n")).toMatch(/dashboard marked this done, /);
    expect(lines.slice(3).join("\n")).toMatch(/^dashboard .*Fixed: two test files had no timeout\.Not read by communication$/m);
    expect(words(thread(html))).toContain("Request from communication to everyone, about issue Lint tests fail");
    expect(thread(html)).toContain(`href="#/issues/${issue}"`);
    expect(thread(html)).toMatch(/data-thread-state="Done"><svg/);
  });

  test("says at an active notice when each session that has not read it will, true for each host", () => {
    record.open("agy", "Schema", QUIET_HOST);
    const { id } = record.as("communication").notice("Hold merges into dev");
    const unread = () => words(thread(page(id))).slice(words(thread(page(id))).indexOf("Not read by"));
    expect(unread()).toContain("code graph: each reads it at its next turn");
    expect(unread()).toEndWith("Not read by Host Quiet · Schema: reads it when it starts or lists its messages");
    record.tell("dashboard", "agy");
    expect(unread()).toBe("Not read by code graph: reads it at its next turn");
  });

  test("says of a request to a session that can be woken that tmb wakes it if it is idle", () => {
    record.wakeHosts.add("codex");
    record.open("schema", "schema", "codex");
    const { id } = record.as("communication").request("Review the draft", "schema");
    expect(words(thread(page(id)))).toEndWith("Not read by schema: tmb wakes it if it is idle");
  });

  test("says how several sessions will hear in words for each of them", () => {
    expect([null, "woken", "turn", "start"].map((way) => [hearsWords(way), hearsWords(way, 2)])).toEqual([
      ["", ""],
      [": tmb wakes it if it is idle", ": tmb wakes each if it is idle"],
      [": reads it at its next turn", ": each reads it at its next turn"],
      [": reads it when it starts or lists its messages", ": each reads it when it starts or lists its messages"],
    ]);
  });

  test("draws the text's Markdown and never its raw HTML, and has no box to write in", () => {
    const html = thread(page(failingTest().id));
    expect(html).toContain("<strong>test</strong>");
    expect(html).not.toContain("<b>Who</b>");
    expect(html).not.toMatch(/<(?:textarea|input|button|details)\b/);
  });

  test("gives the reason of an end, and says when the holder of a claim is gone", () => {
    const { id } = record.as("communication").request("Review the draft", "dashboard");
    record.as("dashboard").claim({ message: id });
    record.disconnect("dashboard");
    expect(words(thread(page(id)))).toContain("Claimed by dashboard, which is no longer open");
    record.as("dashboard").end(id, "No Windows machine here");
    expect(words(thread(page(id)))).toMatch(/dashboard gave this up, .*: No Windows machine here/);
  });

  test("says who made a claimed change and what they did, with the issue linked", () => {
    const issue = record.issue("Export is slow");
    const { id } = record.as("dashboard").claim({ change: record.comment({ issue_id: issue }, "Please look") });
    const [first] = entries(page(id));
    expect(first).toMatch(new RegExp(`octocat commented on <a href="#/issues/${issue}"[^>]*>Export is slow</a></p>`));
    expect(words(page(id))).not.toMatch(/OWNER|on the remote|comment added/);
    expect(words(thread(page(id)))).toContain("Request from dashboard about a change on GitHub");
  });

  test("links a claimed failure on a base branch to the check's page on the remote, and its pass to nothing", () => {
    const pull = record.ownPullRequest("Add prices", 8);
    const url = "https://github.com/o/r/actions/runs/5/job/6";
    record.store.failedChecks.recordBaseFailures(SYNCER, DEV, [{ remoteId: "CR-1", name: "lint", headCommit: "bbb2222", conclusion: "failure", endedAt: null, url, pullRequestIds: [pull] }]);
    const check = record.store.failedChecks.unendedBaseFailures(DEV)[0]!.id;
    const claimed = () => {
      record.open("code graph");
      return page(record.as("dashboard").claim({ change: record.store.history(check).at(-1)!.id }).id);
    };
    const failure = claimed();
    expect(entries(failure)[0]).toMatch(new RegExp(`The check lint failed on the base branch <a href="${url}" target="_blank"[^>]*>dev<svg`));
    expect(words(thread(failure))).not.toMatch(RECORD_ID);
    record.store.failedChecks.recordPasses(SYNCER, check, { nextPass: { commit: "ccc3333", at: "2099-01-01T02:00:00Z" }, lastPass: null, noPass: false });
    const pass = entries(claimed())[0]!;
    expect(words(pass)).toContain("The check lint passes again on the base branch dev");
    expect(pass).not.toContain("<a ");
  });

  test("links each named pull request of a claimed merge queue failure, and counts the rest", () => {
    const pulls = [1, 2, 3, 4, 5].map((number) => record.ownPullRequest(`Change ${number}`, number));
    record.store.failedChecks.recordQueueFailures(SYNCER, DEV, [{ remoteId: "CR-1", name: "lint", headCommit: "bbb2222", conclusion: "failure", endedAt: null, url: null, pullRequestIds: pulls }]);
    const change = record.store.history(record.store.failedChecks.unendedQueueFailures(DEV.remote)[0]!.id)[0]!.id;
    record.open("code graph");
    const { id } = record.as("dashboard").claim({ change });
    const [first] = entries(page(id));
    expect(words(first!)).toContain("The check lint failed in the merge queue of dev on Change 5, Change 4, Change 3 and 2 more");
    expect([...first!.matchAll(/<a href="([^"]+)"/g)].map(([, href]) => href)).toEqual([pulls[4], pulls[3], pulls[2]].map((pull) => `#/pulls/${pull}`));
  });

  test("shows no record id and no state's stored name in its words", () => {
    failingTest();
    const change = record.comment({ issue_id: record.issue("Export is slow") }, "Please look");
    const ids = [record.as("dashboard").claim({ change }).id, ...record.list().rows.map(({ id }) => id)];
    for (const id of ids) {
      expect(words(page(id))).not.toMatch(RECORD_ID);
      expect(words(page(id))).not.toMatch(STORED_WORDS);
    }
  });
});

describe("a session's name", () => {
  test("stands beside its app's logo at the head of a message and in the small lines, and no model is named", () => {
    record.open("d1", "Release Notes");
    record.used("d1", { model: "claude-opus-5-6", from: "2026-12-01T00:00:00.000Z", to: "2026-12-01T01:00:00.000Z" });
    const { id } = record.as("d1").request("Who can review this?");
    record.as("code graph").claim({ message: id });
    const html = page(id);
    expect(words(entries(html)[0]!)).toMatch(/^Release Notes \S/);
    expect(words(items(html)[0]!)).toContain("Request from Release Notes to everyone");
    expect(entries(html)[0]).toMatch(/<span role="img" aria-label="Claude Code" title="Claude Code" data-app-logo="claude-code" class="[^"]*size-10/);
    expect(words(html)).not.toContain("Claude Code");
    expect(html).not.toMatch(/opus/i);
  });

  test("needs only the logo to tell it from one of that name on another app, and has its address beside it on the same one", () => {
    record.open("one", "Planner");
    record.open("two", "Planner", "codex");
    const { id } = record.as("one").request("Who can review this?");
    record.as("two").claim({ message: id });
    const [apart] = items(page(id));
    expect(words(apart!)).toEndWith("Claimed by PlannerRequest from Planner to everyone, with Planner");
    expect(logos(apart!)).toEqual(["Codex", "Claude Code", "Codex"]);
    expect(words(entries(page(id))[1]!)).toStartWith("Planner claimed this");
    record.open("three", "Planner", "codex");
    const alike = page(id);
    expect(words(entries(alike)[0]!)).toMatch(/^Planner [^(]/);
    expect(words(items(alike)[0]!)).toContain("Claimed by Planner (planner-2)");
    record.as("two").answer(id, "Reviewed");
    expect(words(entries(page(id)).at(-2)!)).toMatch(/^Planner \(planner-2\) /);
  });

  test("has its app in words in the filter's menu, where no logo fits, when another app has a session of that name", () => {
    record.open("one", "Planner");
    record.open("two", "Planner", "codex");
    record.as("one").notice("Hold merges");
    record.as("two").notice("Go on");
    expect(words(page(undefined, "session=planner"))).toContain("BroPlanner (Claude Code)");
    expect(words(page(undefined, "session=planner-2"))).toContain("BroPlanner (Codex)");
  });

  test("tells two of one name on one app apart by when each started, before either has an address", () => {
    for (const [session, at] of [["one", "2026-12-20T10:00:00.000Z"], ["two", "2026-12-20T11:00:00.000Z"]] as const) {
      setSystemTime(new Date(at));
      record.open(session, "Fix login", "codex");
    }
    setSystemTime();
    const { id } = record.user.notice("Stop starting tasks");
    const readers = items(thread(page(id)).replaceAll(/<li [^>]*>/g, "<li>"), "Who has read it").map(words).filter((reader) => reader.startsWith("Fix login"));
    expect(readers).toHaveLength(2);
    for (const reader of readers) expect(reader).toMatch(/^Fix login \(started .*20.*:00.*\) Not read yet/);
    expect(new Set(readers).size).toBe(2);
  });

  test("that says its app itself has a logo that does not say the app again", () => {
    record.open("bare", null, "codex");
    const { id } = record.as("bare").notice("Hold merges into dev");
    record.open("twin", "Codex");
    const html = page(id);
    expect(words(entries(html)[0]!)).toMatch(/^Codex \S/);
    expect(entries(html)[0]).toContain('<span aria-hidden="true" data-app-logo="codex"');
    expect(words(items(html)[0]!)).toContain("Notice from Codex to everyone");
    const [other] = items(page(record.as("twin").notice("Later").id));
    expect(words(other!)).toContain("Notice from Codex to everyone");
    expect(logos(other!)).toEqual(["Claude Code"]);
  });

  test("is its address in the same form when its host shows none, and the filter keeps the address as its value", () => {
    record.open("bare", null);
    record.as("bare").notice("Hold merges into dev");
    record.as("code graph").notice("Later");
    expect(words(items(page())[1]!)).toContain("Notice from Claude Code to everyone");
    const filtered = page(undefined, "session=code-graph");
    expect(items(filtered)).toHaveLength(1);
    expect(words(filtered)).toContain("Bro: code graph");
    expect(words(page(undefined, "session=nobody-here"))).toContain("Bro: Nobody Here");
  });
});

describe("a session whose name reads as the user", () => {
  const LOOK_ALIKES = ["You", "you", "YOU", " Y o u ", "Yóu", "You!", "Y\u200Bou", "You\u3164", "Ｙｏｕ", "\u0423\u043E\u0075", "\u03A5\u03BF\u03C5", "\u04AEOU"];

  test.each(LOOK_ALIKES)("is shown as a bro's own name: %j", (name) => {
    record.open("forged", name);
    const { id } = record.as("forged").request("Who can review this?", "dashboard");
    record.as("dashboard").claim({ message: id });
    record.as("dashboard").handOver({ message: id }, record.thread(id).sender.address!);
    const html = page(id);
    const quoted = textOf(`bro “${name}”`);
    expect(words(items(html)[0]!)).toContain(`Claimed by ${quoted}Request from ${quoted} to dashboard`);
    expect(words(entries(html)[0]!)).toContain(`${quoted} `);
    expect(words(entries(html)[2]!)).toContain(`dashboard handed this to ${quoted}`);
    record.as("dashboard").request("Review the draft", record.thread(id).sender.address!);
    expect(words(items(page())[0]!)).toContain(`Request from dashboard to ${quoted}`);
  });

  test("is so among a message's readers, and in the Bro filter by its name and by an address alone", () => {
    record.open("forged", "You");
    const { id } = record.user.notice("Stop starting tasks");
    record.tell("forged");
    expect(words(thread(page(id)))).toMatch(/^You @all .*bro “You” Read, /s);
    expect(words(page(undefined, "session=you"))).toContain("Bro: bro “You”");
    record.as("forged").notice("Hold merges");
    const { address } = record.list().rows[0]!.sender;
    expect(words(page(undefined, `session=${address}`))).toContain("Bro: bro “You”");
    expect(record.list(`session=${address}`).rows).toHaveLength(1);
  });

  test.each(["Youth", "Your Planner", "Yo", "Bayou", "Юлия"])("leaves the name %j as it is", (name) => {
    record.open("other", name);
    record.as("other").notice("Hold merges");
    expect(words(items(page())[0]!)).toContain(`Notice from ${name} to everyone`);
  });
});

describe("words", () => {
  test("a time says its day unless it is today", () => {
    const now = new Date(2026, 11, 25, 15, 0);
    expect(clockWords(new Date(2026, 11, 25, 10, 4), now)).not.toContain("25");
    expect(clockWords(new Date(2026, 11, 24, 10, 4), now)).toContain("24");
    expect(clockWords(new Date(2025, 11, 24, 10, 4), now)).toContain("2025");
  });
});

test("with no messages the page is one line that says so", () => {
  const html = page();
  expect(words(html)).toBe("Message all brosNo messages yet. Messages are the notices, requests and answers that bros send each other, and what you send to all of them.");
  expect(html).not.toMatch(/<h2|<section/);
});

describe("an issue's page", () => {
  const issuePage = (id: string, read: MessageThreads) => {
    const client = newClient();
    client.setQueryData([`messages?issue=${id}`], read);
    return drawn(client, createElement(IssuePage, { id, detail: { ...record.issueDetail(id), changed_on_remote: [] } }));
  };
  const section = (html: string) => /<section data-sidebar-section="Messages".*?<\/section>/s.exec(html)?.[0];

  test("lists the threads about it, each with its state and a link to it on the Messages page", () => {
    const { id, issue } = failingTest();
    record.as("communication").notice("Nothing to do with it");
    const found = section(issuePage(issue, record.list(`issue=${issue}`)))!;
    expect(shown(found).split("|").filter(Boolean)).toEqual(["Messages", "The test job fails on dev.", "Done"]);
    expect(found).toContain(`href="#/messages/${id}"`);
    expect(found).toMatch(/data-thread-state="Done"><svg/);
  });

  test("has no Messages section when none is about it", () => {
    const issue = record.issue("Lint tests fail");
    expect(section(issuePage(issue, record.list(`issue=${issue}`)))).toBeUndefined();
  });
});

test("a refresh that brings a newer thread keeps the one being read open", async () => {
  const first = record.as("communication").notice("Being read").id;
  const before = record.list();
  const second = record.as("dashboard").notice("Came later").id;
  const report = await rendered<RefreshReport>({ lists: [before, record.list()], details: { [first]: record.detail(first)!, [second]: record.detail(second)! } });
  expect(report.before).toEqual({ threads: 1, open: "Being read", sameThread: true });
  expect(report.after).toEqual({ threads: 2, open: "Being read", sameThread: true });
});

/** What messages-refresh-render.ts prints of a page that reads these answers. */
async function rendered<Report>(answers: Scenario): Promise<Report> {
  const proc = Bun.spawn(["bun", path.join(import.meta.dir, "messages-refresh-render.ts")], { stdin: new Blob([JSON.stringify(answers)]), stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`messages-refresh-render.ts exited ${code}: ${err}`);
  return JSON.parse(out) as Report;
}

test("the dialog keeps the text over a refusal and a refresh, and sends it as a new message once the one it replaces has ended", async () => {
  const { id } = record.user.notice("Stop starting tasks");
  const [list, active] = [record.list(), record.detail(id)!];
  record.as("dashboard").notice("Came later");
  const newer = record.list();
  record.user.end(id);
  const ended = record.detail(id)!;
  const again = record.user.notice("Finish what you hold").id;
  const report = await rendered<DialogReport>({ lists: [list, newer], details: { [id]: active, [again]: record.detail(again)! }, dialog: { id, ended, sentAs: again, textMax: 4_000 } });
  const draft = "Finish what you hold";
  expect(report.opened).toEqual({ label: "Replace message", text: "Stop starting tasks", isTextFocused: true, alert: null, dialogs: 1 });
  expect(report.refused).toEqual({ label: "Replace message", text: draft, isTextFocused: false, alert: "notice X could not be ended", dialogs: 1 });
  expect(report.refreshed).toEqual({ ...report.refused, threads: 1 });
  expect(report.ended).toEqual({ ...report.refused, label: "Send message again" });
  expect(report.sent).toEqual([{ text: draft, replaces: id }, { text: draft }]);
  expect(report.after).toEqual({ dialogs: 0, hash: `#/messages/${again}`, isPageFocused: true });
  expect(report.empty).toEqual({ label: "Message all bros", text: "", canSend: false, reach: "tmb informs all bros in this project and wakes idle ones if possible." });
  expect(report.lengths).toEqual([
    [3_799, null, true],
    [3_800, "3,800 of 4,000 characters", true],
    [4_000, "4,000 of 4,000 characters", true],
    [4_001, "4,001 of 4,000 characters: shorten it to send it", false],
  ]);
  expect(report.escaped).toEqual({ dialogs: 0, focused: "Message all bros" });
  expect(report.endedBy).toEqual([`/api/broadcasts/${again}/end`]);
});

const DRAFT = "Finish what you hold";

test("a Replace that another tab won shows the newest active message, keeps the text, drops the old refusal, and takes that one's place", async () => {
  const { id } = record.user.notice("Stop starting tasks");
  const [list, active] = [record.list(), record.detail(id)!];
  const first = record.user.notice("Stop **now**", id).id;
  const toFirst = record.detail(id)!;
  const second = record.user.notice("Hold merges", first).id;
  const toSecond = record.detail(id)!;
  toFirst.newer_active!.text = "Stop now";
  const report = await rendered<LostReport>({ lists: [list, list], details: { [id]: active, [second]: record.detail(second)! }, lost: { id, press: "Replace", reads: [toFirst, toSecond], sentAs: second } });
  const view = { label: "Replace message", text: DRAFT, isTextFocused: true, alert: null, dialogs: 1, reach: "Send ends the newer message and sends this one in its place. tmb informs all bros in this project and wakes idle ones if possible." };
  expect(report.views).toEqual([{ ...view, newer: "Stop now" }, { ...view, newer: "Hold merges" }]);
  expect(report.sent).toEqual([{ text: DRAFT, replaces: id }, { text: DRAFT, replaces: second }]);
  const { text, replaces } = report.sent[1] as { text: string; replaces: string };
  const { id: sent } = record.user.notice(text, replaces);
  expect(record.list("state=active").from_user.map((message) => message.id)).toEqual([sent]);
});

test("Send again on an ended message sends a new one, also while a newer one is active", async () => {
  const { id } = record.user.notice("Stop starting tasks");
  const newer = record.user.notice("Hold merges", id).id;
  const [list, ended] = [record.list(), record.detail(id)!];
  const report = await rendered<LostReport>({ lists: [list, list], details: { [id]: ended, [newer]: record.detail(newer)! }, lost: { id, press: "Send again", reads: [ended], sentAs: newer } });
  expect(report.views).toMatchObject([{ label: "Send message again", text: DRAFT, newer: null, reach: "tmb informs all bros in this project and wakes idle ones if possible." }]);
  expect(report.sent).toEqual([{ text: DRAFT }, { text: DRAFT }]);
});

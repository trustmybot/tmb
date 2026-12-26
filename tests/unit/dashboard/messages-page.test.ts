// The Messages page and an issue's Messages section, drawn from what the reads answer over a record the engine's own acts wrote.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { MessageThreads } from "../../../src/dashboard/record/index.ts";
import { textOf } from "./html-text.ts";
import type { RefreshReport } from "./messages-refresh-render.ts";
import { MessagesRecord } from "./messages-record.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const { MessagesView } = await import(path.join(WEB, "views", "messages", "index.ts"));
const { clockWords, lettersOf } = await import(path.join(WEB, "views", "messages", "looks.tsx"));
const { IssuePage } = await import(path.join(WEB, "views", "issues", "IssuePage.tsx"));

const RECORD_ID = /[0-7][0-9A-HJKMNP-TV-Z]{25}/;
const STORED_WORDS = /submitted|working|completed|canceled|rejected|lifted|bro2bro/i;

const globals = globalThis as { window?: unknown };
let record: MessagesRecord;

beforeEach(() => {
  record = new MessagesRecord();
  for (const name of ["communication", "dashboard", "code graph"]) record.open(name);
});
afterEach(() => {
  delete globals.window;
  record.close();
});

const shown = (html: string) => textOf(html, "|").replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replaceAll(/\|+/g, "|");
const words = (html: string) => textOf(html).replaceAll("&#x27;", "'").replaceAll("&quot;", '"');
const drawn = (client: QueryClient, element: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(QueryClientProvider, { client }, element));
const newClient = () => new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, enabled: false } } });

/** The page at `#/messages`, with `id` the thread its address names and `query` its filters. */
function page(id?: string, query = ""): string {
  globals.window = { location: { hash: `#/messages${id === undefined ? "" : `/${id}`}${query === "" ? "" : `?${query}`}` } };
  const list = record.list(query);
  const client = newClient();
  client.setQueryData([query === "" ? "messages" : `messages?${query}`, "pages"], { pages: [list], pageParams: [0] });
  const open = id ?? list.rows[0]?.id;
  if (open !== undefined) client.setQueryData([`messages/${open}`], record.detail(open));
  return drawn(client, createElement(MessagesView, { id }));
}

const items = (html: string) => [.../<ul role="list" aria-label="Threads".*?<\/ul>/s.exec(html)![0].matchAll(/<li>.*?<\/li>/gs)].map(([item]) => item);
const thread = (html: string) => /<article.*<\/article>/s.exec(html)![0];
const entries = (html: string) => [...thread(html).matchAll(/<li class="[^"]*" data-message.*?<\/li>/gs)].map(([entry]) => entry);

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
  test("shows each thread's title, state as an icon and a word, kind, sender and receivers, newest first", () => {
    record.as("communication").notice("Hold merges into dev");
    const review = record.as("communication").request("Review the schema draft", "dashboard").id;
    record.as("dashboard").claim({ message: review });
    const html = page();
    expect(items(html).map((item) => shown(item).split("|").filter(Boolean))).toEqual([
      ["Review the schema draft", "Claimed by dashboard", "Request from communication to dashboard"],
      ["Hold merges into dev", "Active", "Notice from communication to everyone"],
    ]);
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

  test("shows one side at a time on a phone, the thread with a way back that keeps the filters", () => {
    const { id } = record.as("communication").notice("Hold merges into dev");
    const sides = (html: string) => [/<section aria-label="Threads"[^>]*class="([^"]*)"/.exec(html)![1]!, /<div class="([^"]*)" data-tour="open-thread"/.exec(html)![1]!].map((classes) => classes.split(" ").includes("hidden"));
    expect(sides(page())).toEqual([false, true]);
    expect(sides(page(id, "kind=notice"))).toEqual([true, false]);
    expect(page(id, "kind=notice")).toMatch(/<div class="[^"]*md:hidden"><a href="#\/messages\?kind=notice" aria-label="Back to Messages"/);
  });
});

describe("an open thread", () => {
  test("reads as a conversation: its messages, who read each, and what happened between them, in order", () => {
    const { id, issue } = failingTest();
    const html = page(id);
    const time = String.raw`[^|]*\d\d:\d\d[^|]*`;
    const lines = entries(html).map((entry) => words(entry));
    expect(lines).toHaveLength(5);
    expect(lines[0]).toMatch(new RegExp(`^COcommunication Claude Code, ${time}The test job fails on dev\\.\\s*.*can fix it\\?Read by .*dashboard`, "s"));
    expect(lines[1]).toMatch(/^code-graph claimed this, /);
    expect(lines[2]).toMatch(/^code-graph handed this to dashboard, /);
    expect(lines.slice(3).join("\n")).toMatch(/dashboard marked this done, /);
    expect(lines.slice(3).join("\n")).toMatch(/^DAdashboard Claude Code, .*Fixed: two test files had no timeout\.Not read by communication$/m);
    expect(shown(thread(html))).toContain("Request from communication to everyone, about issue |Lint tests fail");
    expect(thread(html)).toContain(`href="#/issues/${issue}"`);
    expect(thread(html)).toMatch(/data-thread-state="Done"><svg/);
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

  test("names a claimed change by its issue, linked, and what changed", () => {
    const issue = record.issue("Export is slow");
    const { id } = record.as("dashboard").claim({ change: record.comment({ issue_id: issue }, "Please look") });
    const [first] = entries(page(id));
    expect(first).toMatch(new RegExp(`<a href="#/issues/${issue}"[^>]*>Export is slow</a>: comment added`));
    expect(words(thread(page(id)))).toContain("Request from dashboard about a change on GitHub");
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

describe("words", () => {
  test("a sender's two letters are its first two words' initials, else its first two letters", () => {
    const letters = (address: string | null, host = "claude-code") => lettersOf({ address, host });
    expect([letters("code-graph"), letters("communication"), letters("x"), letters(null, "codex"), letters(null)]).toEqual(["CG", "CO", "X", "CO", "CC"]);
  });

  test("a time says its day unless it is today", () => {
    const now = new Date(2026, 11, 25, 15, 0);
    expect(clockWords(new Date(2026, 11, 25, 10, 4), now)).not.toContain("25");
    expect(clockWords(new Date(2026, 11, 24, 10, 4), now)).toContain("24");
    expect(clockWords(new Date(2025, 11, 24, 10, 4), now)).toContain("2025");
  });
});

test("with no messages the page is one line that says so", () => {
  const html = page();
  expect(words(html)).toBe("No messages yet. Messages are the notices, requests and answers that sessions send each other.");
  expect(html).toStartWith("<p ");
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
  const answers = { lists: [before, record.list()], details: { [first]: record.detail(first), [second]: record.detail(second) } };
  const proc = Bun.spawn(["bun", path.join(import.meta.dir, "messages-refresh-render.ts")], { stdin: new Blob([JSON.stringify(answers)]), stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`messages-refresh-render.ts exited ${code}: ${err}`);
  const report = JSON.parse(out) as RefreshReport;
  expect(report.before).toEqual({ threads: 1, open: "Being read", sameThread: true });
  expect(report.after).toEqual({ threads: 2, open: "Being read", sameThread: true });
});

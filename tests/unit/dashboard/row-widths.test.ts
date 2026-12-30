// What keeps rows in line: a task's facts, of which only the issue's title gives way in a wide list, and the Code page's
// files per language, whose rows share one set of columns.
import { expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { textOf } from "./html-text.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
// Imported by a computed path: the tests' tsconfig has no JSX setting for a .tsx import.
const { taskRow } = await import(path.join(WEB, "views", "tasks", "taskRow.tsx"));
const { LanguageCounts } = await import(path.join(WEB, "views", "code", "LanguageCounts.tsx"));

const ISSUE = "A long issue title ".repeat(12).trim();
const TASK = { id: "t1", title: "A task", state: "done", kind: "code", issue_id: "i1", issue_title: ISSUE, pull_request: null, branch: "tmb/abcdefgh", last_check: "passed", agent_runs: 2, updated_at: "2026-01-01T10:00:00.000Z" };

const classesOf = (tag: string) => /class="([^"]*)"/.exec(tag)![1]!.split(/\s+/).filter(Boolean);
/** The classes that apply only in a wide list. */
const wideOnly = (tag: string) => classesOf(tag).filter((name) => name.startsWith("@min-[48rem]:"));

test("a task's issue title is cut in a wide list alone, and is whole in its tooltip and its text", () => {
  const facts = renderToStaticMarkup(taskRow(TASK).facts);
  const [link, tag, text] = /(<a [^>]*href="#\/issues\/i1"[^>]*>)(.*?)<\/a>/s.exec(facts)!;
  expect(tag).toContain(`title="${ISSUE}"`);
  expect(textOf(text!)).toBe(ISSUE);
  expect(classesOf(tag!)).toContain("@min-[48rem]:truncate");
  expect(classesOf(tag!)).not.toContain("truncate");
  expect(facts.replace(link, "")).not.toContain("truncate");
});

test("the issue is the only fact of a task that gives way in a wide list, and grows no wider than its title", () => {
  const facts = [...renderToStaticMarkup(taskRow(TASK).facts).matchAll(/<span title="([^"]+)" class="inline-flex[^>]*>/g)];
  expect(facts.map(([, name]) => name)).toEqual(["Kind", "Issue", "Branch", "Last check", "Agent runs of every role, check runs not counted"]);
  for (const [tag, name] of facts) {
    if (name === "Issue") expect(wideOnly(tag)).toEqual(expect.arrayContaining(["@min-[48rem]:flex-1", "@min-[48rem]:max-w-max"]));
    else expect(wideOnly(tag)).toEqual([]);
  }
});

test("the rows of the files per language take their columns, the count's among them, from one grid", () => {
  const counts = [{ language: "TypeScript", files: 12345 }, { language: "CSS", files: 7 }, { language: null, files: 80 }];
  const html = renderToStaticMarkup(createElement(LanguageCounts, { counts }));
  expect(html.match(/grid-cols-\[[^\]]*\]/g)).toHaveLength(1);
  const rows = html.match(/<div [^>]*data-language=[^>]*>/g)!;
  expect(rows).toHaveLength(counts.length);
  for (const row of rows) expect(classesOf(row)).toEqual(expect.arrayContaining(["col-span-full", "grid-cols-subgrid"]));
});

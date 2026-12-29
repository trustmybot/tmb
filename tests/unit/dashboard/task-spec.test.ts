// The task's page answers its spec, one written as fields as an object and an older Markdown one as text; the task
// list, which shows none, leaves it out.
import { Database } from "bun:sqlite";
import path from "node:path";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const PLANNER = { kind: "agent", role: "planner", host: "claude-code" } as const;
const FIELDS = { intent: "Add a toggle.", files: ["src/theme.ts"], criteria: ["the toggle flips the theme"] };
const MARKDOWN = "Add a `ThemeToggle` button to the header.";
// Loaded by a non-literal path, which keeps the page, checked by the dashboard's own tsconfig, out of this one.
const SECTIONS = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "tasks", "sections.tsx");

describe("a task's spec in the reads", () => {
  let record: TestRecord;
  let db: Database;
  let issueId: string;
  let fieldsTask: string;
  let markdownTask: string;

  beforeAll(() => {
    record = openRecord();
    const { store } = record;
    issueId = store.createIssue(PLANNER, { title: "Dark mode", body: "" });
    fieldsTask = store.appendTask(PLANNER, { issueId, title: "fields", spec: JSON.stringify(FIELDS), state: "open", kind: "code" });
    markdownTask = store.appendTask(PLANNER, { issueId, title: "markdown", spec: MARKDOWN, state: "open", kind: "code" });
    db = new Database(record.path, { readonly: true });
  });

  afterAll(() => {
    db.close();
    record.close();
  });

  test("the task list holds no spec and no other field that only the task's page shows, and the page has the spec", () => {
    const queries = new RecordQueries(db);
    const listed = queries.tasks();
    expect(listed.map((task) => task.id).toSorted()).toEqual([fieldsTask, markdownTask].toSorted());
    for (const task of listed) for (const key of ["spec", "worktree", "base_commit", "push_detail"]) expect(task).not.toHaveProperty(key);
    expect((queries.taskDetail(fieldsTask)!.task as Record<string, unknown>).spec).toEqual(FIELDS);
    expect((queries.taskDetail(markdownTask)!.task as Record<string, unknown>).spec).toBe(MARKDOWN);
  });
});

describe("a task's review pick on its page", () => {
  const html = async (review: unknown) => {
    const { SpecSection } = (await import(SECTIONS)) as { SpecSection: FunctionComponent<{ body: unknown }> };
    return renderToStaticMarkup(createElement(SpecSection, { body: { review } }));
  };

  test("shows as a line of text with its value and reason, not as JSON", async () => {
    const shown = await html({ value: "deep", reason: "changes the schema" });
    expect(shown).toContain("Review");
    expect(shown).toContain("deep: changes the schema");
    expect(shown).not.toContain("Other");
  });

  test("of another shape stays listed with the other fields", async () => {
    expect(await html({ value: "deep" })).toContain("Other");
  });
});

describe("a task's criteria on its page", () => {
  const html = async (body: unknown) => {
    const { SpecSection } = (await import(SECTIONS)) as { SpecSection: FunctionComponent<{ body: unknown }> };
    return renderToStaticMarkup(createElement(SpecSection, { body }));
  };
  const criteria = ["it filters", "it exports"];

  test("each shows its mark and note once a close gave them", async () => {
    const shown = await html({ criteria, checklist: [{ item: 1, done: true, note: "a test" }, { item: 2, done: false, note: "no library" }] });
    expect(shown).toMatch(/it filters<p[^>]*>Done: a test<\/p><\/li>/);
    expect(shown).toMatch(/it exports<p[^>]*>Not finished: no library<\/p><\/li>/);
    expect(shown).not.toContain("Other");
  });

  test("with no marks they show alone", async () => {
    expect(await html({ criteria })).toContain("<li>it filters</li>");
  });
});

describe("a task's folded spec", () => {
  const html = async (body: unknown) => {
    const { SpecSection } = (await import(SECTIONS)) as { SpecSection: FunctionComponent<{ body: unknown }> };
    return renderToStaticMarkup(createElement(SpecSection, { body }));
  };
  const line = (markup: string) => /<summary[^>]*>.*?<span data-first-line="true"[^>]*>(.*?)<\/span>/s.exec(markup)?.[1];

  test("is one closed line: the criteria done of how many, the files, the checks and the review picked", async () => {
    const shown = await html({ ...FIELDS, criteria: ["one", "two", "three"], checklist: [{ item: 1, done: true, note: "a" }, { item: 3, done: false, note: "b" }], checks: ["bun test", "tsc"], review: { value: "deep", reason: "it moves money" } });
    expect(line(shown)).toBe("1 of 3 criteria done · 1 file · 2 checks · deep review");
    expect(shown).not.toMatch(/<details open/);
    expect(shown.indexOf("Add a toggle.")).toBeGreaterThan(shown.indexOf("</summary>"));
  });

  test("leaves out what the spec lacks, the marks no close has made included, and gives its first line when it has none of them", async () => {
    expect(line(await html({ criteria: ["one"] }))).toBe("1 criterion");
    expect(line(await html({ intent: "**Add** a toggle.\n\nMore." }))).toBe("Add a toggle.");
    expect(line(await html(MARKDOWN))).toBe("Add a ThemeToggle button to the header.");
  });

  test("has nothing to open when no spec is written", async () => {
    for (const body of [null, "", {}]) {
      const shown = await html(body);
      expect(shown).toContain("No spec written.");
      expect(shown).not.toContain("<details");
    }
  });
});

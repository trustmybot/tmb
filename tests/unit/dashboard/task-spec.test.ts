// Every read of a task answers its spec the same way: a spec written as fields as an object, an
// older Markdown spec as text; the task list and an issue's tasks as the task's own page does.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import { type Actor, openProjectStore, projectDbPath, type Store } from "../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const FIELDS = { intent: "Add a toggle.", files: ["src/theme.ts"], criteria: ["the toggle flips the theme"] };
const MARKDOWN = "Add a `ThemeToggle` button to the header.";

describe("a task's spec in every read", () => {
  let project: string;
  let store: Store;
  let db: Database;
  let issueId: string;
  let fieldsTask: string;
  let markdownTask: string;

  beforeAll(() => {
    project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-task-spec-")));
    const opened = openProjectStore(project, { create: true });
    if (!opened.ok) throw opened.error;
    store = opened.store;
    issueId = store.createIssue(PLANNER, { title: "Dark mode", body: "" });
    fieldsTask = store.appendTask(PLANNER, { issueId, title: "fields", spec: JSON.stringify(FIELDS), state: "open", kind: "code" });
    markdownTask = store.appendTask(PLANNER, { issueId, title: "markdown", spec: MARKDOWN, state: "open", kind: "code" });
    db = new Database(projectDbPath(project), { readonly: true });
  });

  afterAll(() => {
    db.close();
    store.close();
    rmSync(project, { recursive: true, force: true });
  });

  test("the task list, an issue's tasks and the task's page answer the same spec", () => {
    const queries = new RecordQueries(db);
    const specs = (rows: Record<string, unknown>[]) => Object.fromEntries(rows.map((r) => [r.id as string, r.spec]));
    const expected = { [fieldsTask]: FIELDS, [markdownTask]: MARKDOWN };
    expect(specs(queries.tasks())).toEqual(expected);
    expect(specs((queries.issueDetail(issueId)!.tasks as Record<string, unknown>[]))).toEqual(expected);
    expect((queries.taskDetail(fieldsTask)!.task as Record<string, unknown>).spec).toEqual(FIELDS);
    expect((queries.taskDetail(markdownTask)!.task as Record<string, unknown>).spec).toBe(MARKDOWN);
  });
});

setDefaultTimeout(30_000);
// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).

// issue_form_list: the project's issue forms with their fields, read from the base branch tip with
// git, so the planner drafts an issue by the field list a person's web form uses.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HandlerError, issueFormList, NO_FORMS_NOTE, OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";
import { builtInBugForm, parseForm, parseIssueForm } from "../../../../../src/engine/feedback/index.ts";
import { writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";
import { gitRepo } from "../../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };
const HUMAN: Actor = { kind: "human" };

const BUG_FORM = `name: Bug report
description: Something does not work
title: "[bug] "
labels: [bug, triage]
body:
  - type: markdown
    attributes:
      value: Thanks for reporting.
  - type: textarea
    id: what-happened
    attributes:
      label: What happened
      description: In one sentence.
      render: text
    validations:
      required: true
  - type: dropdown
    id: severity
    attributes:
      label: How bad is it
      options:
        - Blocks me
        - Annoys me
  - type: checkboxes
    id: terms
    attributes:
      label: Before you file
      options:
        - label: I searched the open issues
          required: true
        - label: I can share the logs
  - type: input
    attributes:
      label: No id, so not a field
`;

const FEATURE_FORM = `name: Feature request
description: Ask for something new
labels: enhancement, idea
body:
  - type: input
    id: goal
    attributes:
      label: What you want
    validations:
      required: true
`;

const CHOOSER = "blank_issues_enabled: false\ncontact_links: []\n";

let project: string;
let store: Store;

function commitFiles(files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), text);
  }
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "forms");
}

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-issue-form-list-tool-")));
  gitRepo(project, { "README.md": "x" });
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const context = () => ({ projectDir: project });

describe("issue_form_list", () => {
  test("is in the catalog, read-only and closed-world, with a closed schema and the record.read action", () => {
    const operation = OPERATIONS.issue_form_list;
    expect(operation.inputSchema.additionalProperties).toBe(false);
    expect(operation.annotations).toEqual({ readOnlyHint: true, openWorldHint: false });
    expect("permission" in operation && operation.permission).toBe("record.read");
    expect(operation.description).toContain("issue_create");
  });

  test("returns both forms with their fields from the base branch and leaves config.yml out", () => {
    commitFiles({ ".github/ISSUE_TEMPLATE/bug.yml": BUG_FORM, ".github/ISSUE_TEMPLATE/feature.yaml": FEATURE_FORM, ".github/ISSUE_TEMPLATE/config.yml": CHOOSER });
    const result = issueFormList(store, PLANNER, {}, context());
    expect(result.repo).toBe(".");
    expect(result.baseBranch).toBe("main");
    expect(result.commit).toBe(git(project, "rev-parse", "main"));
    expect(result.note).toBeUndefined();
    expect(result.forms.map((form) => form.file)).toEqual(["bug.yml", "feature.yaml"]);
    expect(result.forms[0]).toEqual({
      file: "bug.yml",
      name: "Bug report",
      description: "Something does not work",
      title: "[bug] ",
      labels: ["bug", "triage"],
      type: null,
      fields: [
        { id: "what-happened", type: "textarea", label: "What happened", description: "In one sentence.", required: true, options: [], render: "text", multiple: false },
        { id: "severity", type: "dropdown", label: "How bad is it", description: null, required: false, options: ["Blocks me", "Annoys me"], render: null, multiple: false },
        {
          id: "terms",
          type: "checkboxes",
          label: "Before you file",
          description: null,
          required: false,
          options: [
            { label: "I searched the open issues", required: true },
            { label: "I can share the logs", required: false },
          ],
          render: null,
          multiple: false,
        },
      ],
    });
    expect(result.forms[1]).toMatchObject({ file: "feature.yaml", name: "Feature request", title: null, labels: ["enhancement", "idea"] });
    expect(result.forms[1]!.fields).toEqual([{ id: "goal", type: "input", label: "What you want", description: null, required: true, options: [], render: null, multiple: false }]);
  });

  test("reads a form as the base branch has it, not as the working folder has it", () => {
    commitFiles({ ".github/ISSUE_TEMPLATE/feature.yml": FEATURE_FORM });
    writeFileSync(path.join(project, ".github/ISSUE_TEMPLATE/feature.yml"), FEATURE_FORM.replace("What you want", "Changed on disk"));
    writeFileSync(path.join(project, ".github/ISSUE_TEMPLATE/uncommitted.yml"), BUG_FORM);
    const result = issueFormList(store, PLANNER, {}, context());
    expect(result.forms.map((form) => form.file)).toEqual(["feature.yml"]);
    expect(result.forms[0]!.fields[0]!.label).toBe("What you want");
  });

  test("reads the base branch, not the branch checked out", () => {
    commitFiles({ ".github/ISSUE_TEMPLATE/feature.yml": FEATURE_FORM });
    git(project, "checkout", "-q", "-b", "work");
    commitFiles({ ".github/ISSUE_TEMPLATE/feature.yml": FEATURE_FORM.replace("What you want", "On the work branch") });
    expect(issueFormList(store, PLANNER, {}, context()).forms[0]!.fields[0]!.label).toBe("What you want");
  });

  test("lists a form that fails to parse with its error and no fields, and still returns the others", () => {
    commitFiles({ ".github/ISSUE_TEMPLATE/broken.yml": "name: Broken\ndescription: no body here\n", ".github/ISSUE_TEMPLATE/feature.yml": FEATURE_FORM });
    const result = issueFormList(store, PLANNER, {}, context());
    expect(result.forms.map((form) => form.file)).toEqual(["broken.yml", "feature.yml"]);
    expect(result.forms[0]).toMatchObject({ file: "broken.yml", error: "not an issue form: it has no body", fields: [] });
    expect(result.forms[1]!.fields.map((field) => field.id)).toEqual(["goal"]);
  });

  test("lists a file that is not YAML at all with the parser's error", () => {
    commitFiles({ ".github/ISSUE_TEMPLATE/bad.yml": "name: [unclosed\n" });
    const [form] = issueFormList(store, PLANNER, {}, context()).forms;
    expect(form).toMatchObject({ file: "bad.yml", fields: [] });
    expect("error" in form! && form.error.length).toBeGreaterThan(0);
  });

  test("a repo with no issue form folder returns an empty list and a note", () => {
    const result = issueFormList(store, PLANNER, {}, context());
    expect(result.forms).toEqual([]);
    expect(result.note).toBe(NO_FORMS_NOTE);
    expect(result.note).toContain("free-form");
  });

  test("a repo with only the chooser config and markdown templates has no forms", () => {
    commitFiles({ ".github/ISSUE_TEMPLATE/config.yml": CHOOSER, ".github/ISSUE_TEMPLATE/old.md": "---\nname: Old\n---\n" });
    const result = issueFormList(store, PLANNER, {}, context());
    expect(result.forms).toEqual([]);
    expect(result.note).toBe(NO_FORMS_NOTE);
  });

  test("refuses a repo the project does not have, naming its one repo", () => {
    expect(() => issueFormList(store, PLANNER, { repo: "web" }, context())).toThrow(HandlerError);
    expect(() => issueFormList(store, PLANNER, { repo: "web" }, context())).toThrow(/its one repo is \./);
  });

  test("refuses when no base branch is set, naming settings_set", () => {
    const bare = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-issue-form-list-no-base-")));
    const opened = openCopiedProjectStore(bare);
    if (!opened.ok) throw opened.error;
    try {
      expect(() => issueFormList(opened.store, PLANNER, {}, { projectDir: bare })).toThrow(/no base branch is set.*settings_set/);
    } finally {
      opened.store.close();
      rmSync(bare, { recursive: true, force: true });
    }
  });

  test("shows a form's top-level type and a dropdown's multiple", () => {
    const typed = `name: Task\ntype: Task\nbody:\n  - type: dropdown\n    id: areas\n    attributes:\n      label: Areas\n      multiple: true\n      options: [web, api]\n`;
    commitFiles({ ".github/ISSUE_TEMPLATE/task.yml": typed, ".github/ISSUE_TEMPLATE/bug.yml": BUG_FORM });
    const [bug, task] = issueFormList(store, PLANNER, {}, context()).forms;
    expect(task).toMatchObject({ file: "task.yml", type: "Task" });
    expect(task!.fields[0]).toMatchObject({ id: "areas", multiple: true });
    expect(bug).toMatchObject({ file: "bug.yml", type: null });
  });

  test("refuses a field the tool does not take", () => {
    expect(() => issueFormList(store, PLANNER, { form: "bug.yml" }, context())).toThrow(HandlerError);
  });
});

describe("the general issue form parser", () => {
  test("parses any form and leaves markdown and id-less items out", () => {
    const form = parseIssueForm(BUG_FORM);
    expect(form.name).toBe("Bug report");
    expect(form.fields.map((field) => field.id)).toEqual(["what-happened", "severity", "terms"]);
  });

  test("the bug form keeps its shape for tmb-feedback: boxes from the checkboxes, no options or description", () => {
    const bug = parseForm(BUG_FORM, "built-in copy");
    expect(bug).toMatchObject({ file: "bug.yml", title: "[bug] ", labels: ["bug", "triage"], source: "built-in copy", fallbackReason: null });
    expect(bug.fields[2]).toEqual({ id: "terms", type: "checkboxes", label: "Before you file", required: false, render: null, boxes: [{ label: "I searched the open issues", required: true }, { label: "I can share the logs", required: false }] });
    expect(bug.fields[1]).toEqual({ id: "severity", type: "dropdown", label: "How bad is it", required: false, render: null, boxes: [] });
    expect(parseForm(builtInBugForm, "built-in copy").fields.length).toBe(parseIssueForm(builtInBugForm).fields.length);
  });
});

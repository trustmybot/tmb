setDefaultTimeout(30_000);
// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).

// issue_create with form and fields: the body is the project's own issue form filled in, as GitHub's
// web form writes it, from the form on the base branch tip (ISSUES.md "One board, two authors").
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HandlerError, issueCreate, issueList, issueUpdate, OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";
import { formIssueBody, parseIssueForm } from "../../../../../src/engine/feedback/index.ts";
import { writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";
import { gitRepo } from "../../../../lib/project.ts";

const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };
const HUMAN: Actor = { kind: "human" };

const BUG_FORM = `name: Bug report
description: Something does not work
title: "[bug] "
labels: [theme/regression, not-in-the-list]
body:
  - type: textarea
    id: what-happened
    attributes:
      label: What happened
      render: text
    validations:
      required: true
  - type: dropdown
    id: severity
    attributes:
      label: How bad is it
      multiple: true
      options:
        - Blocks me
        - Annoys me
  - type: checkboxes
    id: terms
    attributes:
      label: Before you file
      options:
        - label: I searched the open issues
        - label: I can share the logs
`;

const BROKEN_FORM = "name: Broken\nlabels: [x]\n";

const SINGLE_FORM = "name: Single\nbody:\n  - type: dropdown\n    id: pick\n    attributes:\n      label: Pick\n      options: [One, Two]\n";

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
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-issue-create-form-")));
  gitRepo(project, { "README.md": "x", ".github/ISSUE_TEMPLATE/bug.yml": BUG_FORM, ".github/ISSUE_TEMPLATE/broken.yml": BROKEN_FORM, ".github/ISSUE_TEMPLATE/single.yml": SINGLE_FORM });
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const create = (input: Record<string, unknown>) => issueCreate(store, PLANNER, input, { projectDir: project });

function refusal(input: Record<string, unknown>): HandlerError {
  try {
    create(input);
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a HandlerError, but issue_create succeeded");
}

const issueCount = () => issueList(store, HUMAN, { state: "all" }).total;

const ANSWERS = { "what-happened": "It crashed.", severity: ["Blocks me"], terms: ["I searched the open issues"] };

describe("issue_create with a form", () => {
  test("the body is formIssueBody's for the base branch's form, with the form's labels the list accepts", () => {
    const issue = create({ title: "Crash on start", form: "bug.yml", fields: ANSWERS, type: "bug", priority: "high", labels: ["area/tests"] });
    expect(issue.body).toBe(formIssueBody(parseIssueForm(BUG_FORM), ANSWERS).body);
    expect(issue.body).toContain("### What happened\n\n```text\nIt crashed.\n```");
    // not-in-the-list names no group of the list in force, so it is dropped rather than refusing the call.
    expect(issue.labels).toEqual(["area/tests", "theme/regression"]);
    expect(issue.title).toBe("Crash on start");
  });

  test("reads the form at the base branch tip, not the working tree", () => {
    writeFileSync(path.join(project, ".github/ISSUE_TEMPLATE/bug.yml"), BUG_FORM.replace("What happened", "Changed on disk"));
    expect(create({ title: "x", form: "bug.yml", fields: ANSWERS }).body).toContain("### What happened");
  });

  test("without form, issue_create keeps the body as given", () => {
    const issue = create({ title: "Plain", body: "Free-form.", type: "bug", priority: "high", labels: ["area/tests"] });
    expect(issue.body).toBe("Free-form.");
    expect(issue.labels).toEqual(["area/tests"]);
  });
});

describe("the form's type and repo in a single-repo project", () => {
  const TYPED_FORM = BUG_FORM.replace("labels:", "type: Bug\nlabels:");

  test("a form's type is the issue's when the call gives none; the call's own type wins", () => {
    commitFiles({ ".github/ISSUE_TEMPLATE/typed.yml": TYPED_FORM });
    expect(create({ title: "x", form: "typed.yml", fields: ANSWERS, priority: "high", labels: ["area/tests"] }).type).toBe("Bug");
    expect(create({ title: "x", form: "typed.yml", fields: ANSWERS, type: "feature" }).type).toBe("feature");
    expect(create({ title: "x", form: "bug.yml", fields: ANSWERS }).type).toBeNull();
  });

  test("the form's type counts as set for the triage mark", () => {
    commitFiles({ ".github/ISSUE_TEMPLATE/typed.yml": TYPED_FORM });
    expect(create({ title: "x", form: "typed.yml", fields: ANSWERS, priority: "high", labels: ["area/tests"] }).labels).not.toContain("status/triage");
    expect(create({ title: "x", form: "bug.yml", fields: ANSWERS, priority: "high", labels: ["area/tests"] }).labels).toContain("status/triage");
  });

  test("repo \".\" files the issue as a call with no repo does", () => {
    const named = create({ title: "x", form: "bug.yml", fields: ANSWERS, repo: "." });
    const unnamed = create({ title: "x", form: "bug.yml", fields: ANSWERS });
    expect(named.body).toBe(unnamed.body);
    expect(named.repoId).toBe(unnamed.repoId);
    expect(create({ title: "Plain", repo: "." }).body).toBe("");
  });

  test("a repo the project does not have is refused as issue_form_list refuses it, and no issue is filed", () => {
    const error = refusal({ title: "x", repo: "web" });
    expect(error.code).toBe("not_found");
    expect(error.message).toContain("its one repo is .");
    expect(issueCount()).toBe(0);
  });
});

describe("the triage mark", () => {
  test("a required field left empty files the issue and marks it status/triage", () => {
    const issue = create({ title: "x", form: "bug.yml", fields: { severity: "Annoys me" }, type: "bug", priority: "high", labels: ["area/tests"] });
    expect(issue.body).toContain("### What happened\n\n_No response_");
    expect(issue.labels).toEqual(["area/tests", "theme/regression", "status/triage"]);
  });

  test("the mark set for an empty required field survives an issue_update of the title, body, state, milestone or links", async () => {
    const issue = create({ title: "x", form: "bug.yml", fields: { severity: "Annoys me" }, type: "bug", priority: "high", labels: ["area/tests"] });
    const other = create({ title: "other" });
    const marked = ["area/tests", "theme/regression", "status/triage"];
    const edits: Record<string, unknown>[] = [
      { title: "renamed" },
      { body: "rewritten" },
      { milestone: "v1" },
      { link: [{ kind: "blocked_by", target: other.id }] },
      { state: "closed" },
    ];
    for (const edit of edits) {
      const updated = await issueUpdate(store, PLANNER, { id: issue.id, ...edit }, { projectDir: project });
      expect(updated.changed.length).toBeGreaterThan(0);
      expect(updated.changed).not.toContain("labels");
      expect(updated.issue.labels).toEqual(marked);
    }
  });

  test("a form with every required field answered and the facts set gets no mark", () => {
    expect(create({ title: "x", form: "bug.yml", fields: ANSWERS, type: "bug", priority: "high", labels: ["area/tests"] }).labels).not.toContain("status/triage");
  });

  test("a list in force without status/triage marks nothing", () => {
    writeSetting(store, HUMAN, "labels", { groups: { theme: { labels: { "theme/regression": "Broke again." } } } });
    expect(create({ title: "x", form: "bug.yml", fields: {} }).labels).toEqual(["theme/regression"]);
  });
});

describe("refusals record no issue", () => {
  const cases: [string, Record<string, unknown>, string[]][] = [
    ["form with body", { title: "x", form: "bug.yml", body: "mine" }, ["form or body, not both", "bug.yml", "drop body"]],
    ["fields without form", { title: "x", fields: { "what-happened": "x" } }, ["what-happened", "no form", "issue_form_list"]],
    ["a form not on the base branch", { title: "x", form: "nope.yml" }, ['"nope.yml"', "base branch main", "broken.yml, bug.yml, single.yml", "issue_form_list"]],
    ["a form that does not parse", { title: "x", form: "broken.yml" }, ["broken.yml", "does not parse", "not an issue form", "write the body"]],
    ["an unknown field id", { title: "x", form: "bug.yml", fields: { nope: "x" } }, ['"nope"', '"what-happened", "severity", "terms"', "issue_form_list"]],
    ["an unknown option", { title: "x", form: "bug.yml", fields: { severity: "Mild" } }, ['"Mild"', '"Blocks me", "Annoys me"']],
    ["two options for a single-choice dropdown", { title: "x", form: "single.yml", fields: { pick: ["One", "Two"] } }, ['the dropdown "pick" takes one option', "issue_form_list"]],
    ["an unknown box", { title: "x", form: "bug.yml", fields: { terms: ["Ticked"] } }, ['"Ticked"', '"I searched the open issues"']],
    ["an answer that is not text", { title: "x", form: "bug.yml", fields: { severity: 3 } }, ['"severity"', "got 3"]],
  ];
  for (const [name, input, words] of cases) {
    test(name, () => {
      const error = refusal(input);
      expect(error.code).toBe("invalid_input");
      for (const word of words) expect(error.message).toContain(word);
      expect(issueCount()).toBe(0);
    });
  }

  test("a form on a branch with no forms says so", () => {
    git(project, "rm", "-q", "-r", ".github");
    git(project, "commit", "-q", "-m", "no forms");
    expect(refusal({ title: "x", form: "bug.yml" }).message).toContain("it has no forms");
  });
});

describe("the description", () => {
  test("issue_create, form and fields name issue_form_list within the cap", () => {
    const operation = OPERATIONS.issue_create;
    expect(operation.description).toContain("issue_form_list");
    expect(operation.description.length).toBeLessThanOrEqual(600);
    const properties = operation.inputSchema.properties;
    expect(properties.form!.description).toContain("issue_form_list");
    expect(properties.fields!.description).toContain("issue_form_list");
  });
});

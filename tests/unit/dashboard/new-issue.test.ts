// The New issue form's rules: what it says about triage before saving, what keeps it from saving,
// and what it sends to issue_create.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { IssueForm, IssueOptions } from "../../../src/dashboard/web/api/index.ts";
import type { Draft } from "../../../src/dashboard/web/views/issues/draft.ts";
import { REPO_ROOT } from "../../lib/paths.ts";

setDefaultTimeout(30_000);

const { createRequest, emptyRequired, saveBlocker, triageNotice } = (await import(
  path.join(REPO_ROOT, "src", "dashboard", "web", "views", "issues", "draft.ts")
)) as typeof import("../../../src/dashboard/web/views/issues/draft.ts");
// A non-literal path keeps the page's parts, which the dashboard's own tsconfig checks, out of the root typecheck.
const { FormFields } = await import(path.join(REPO_ROOT, "src", "dashboard", "web", "views", "issues", "FormFields.tsx"));
const { Labelled } = await import(path.join(REPO_ROOT, "src", "dashboard", "web", "views", "issues", "NewIssue.tsx"));

const field = (id: string, type: string, required: boolean, options: IssueForm["fields"][number]["options"] = []) => ({ id, type, label: id.toUpperCase(), description: null, required, options, render: null, multiple: false });
const FORM: IssueForm = {
  file: "bug.yml",
  name: "Bug",
  description: null,
  title: null,
  labels: [],
  type: null,
  fields: [field("what", "input", true), field("notes", "textarea", false), field("checks", "checkboxes", false, [{ label: "Read", required: true }, { label: "Searched", required: false }])],
};
const OPTIONS: IssueOptions = {
  forms: [FORM],
  forms_problem: null,
  milestones: [],
  types: [],
  assignees: [],
  label_groups: [
    { name: "status", at_most: 1, labels: [{ name: "status/blocked", description: "" }] },
    { name: "area", at_most: null, labels: [{ name: "area/tests", description: "" }] },
  ],
  triage_group: "status",
};
const FULL: Draft = { repo: null, form: null, title: "T", body: "B", answers: {}, type: "bug", priority: "high", labels: ["area/tests"], milestone: "" };

describe("what the form says about triage", () => {
  test("nothing when the issue has a type, a priority, an area and no required field left empty", () => {
    expect(triageNotice(FULL, OPTIONS)).toBeNull();
    expect(triageNotice({ ...FULL, form: FORM, answers: { what: "x", checks: ["Read"] } }, OPTIONS)).toBeNull();
  });

  test("a required field or box left empty is named, and the issue can still be saved", () => {
    const draft = { ...FULL, form: FORM, answers: { what: "  ", checks: ["Searched"] } };
    expect(emptyRequired(FORM, draft.answers)).toEqual(["WHAT", "CHECKS"]);
    expect(triageNotice(draft, OPTIONS)).toBe("You can still save this issue; it will be marked for triage. Required fields are empty: WHAT and CHECKS.");
    expect(saveBlocker(draft, false)).toBeNull();
  });

  test("a missing type, priority and area are named, and the form's own type and labels count", () => {
    const bare = { ...FULL, type: "", priority: "", labels: [] };
    expect(triageNotice(bare, OPTIONS)).toContain("It has no type, no priority and no area label.");
    expect(triageNotice({ ...bare, priority: "low", form: { ...FORM, fields: [], type: "Bug", labels: ["area/tests"] } }, OPTIONS)).toBeNull();
  });

  test("with only the area missing it says tmb may find one from the text", () => {
    expect(triageNotice({ ...FULL, labels: [] }, OPTIONS)).toContain("unless its text names a file whose area tmb knows");
  });

  test("it promises no mark when the project's labels leave no place for one", () => {
    const untyped = { ...FULL, type: "" };
    expect(triageNotice(untyped, { ...OPTIONS, triage_group: null })).toContain("will not be marked for triage");
    expect(triageNotice({ ...untyped, labels: ["area/tests", "status/blocked"] }, OPTIONS)).toContain("will not be marked for triage");
  });
});

test("only a missing title, or a missing repo in a workspace of several, keeps the form from saving", () => {
  expect(saveBlocker({ ...FULL, title: " " }, false)).toContain("title");
  expect(saveBlocker(FULL, true)).toContain("repo");
  expect(saveBlocker({ ...FULL, repo: "shop" }, true)).toBeNull();
});

test("the request holds what was filled in, with the form's answers in place of a body", () => {
  expect(createRequest({ ...FULL, title: " T ", type: "", priority: "", labels: [] })).toEqual({ title: "T", body: "B" });
  expect(createRequest({ ...FULL, repo: "shop", milestone: "v2", form: FORM, answers: { what: "x", notes: "", gone: "y", checks: ["Read"] } })).toEqual({
    title: "T",
    repo: "shop",
    form: "bug.yml",
    fields: { what: "x", checks: ["Read"] },
    type: "bug",
    priority: "high",
    labels: ["area/tests"],
    milestone: "v2",
  });
});

test("a required field says so in the same muted words of normal weight, the repo as an issue form's own field, and no other field does", () => {
  const required = '<span class="font-normal text-fg-muted"> (required)</span>';
  const caption = (props: object) => renderToStaticMarkup(createElement(Labelled, { caption: "Repo", ...props }));
  expect(caption({ required: true })).toContain(`Repo${required}`);
  expect(caption({})).not.toContain("(required)");
  const fields = renderToStaticMarkup(createElement(FormFields, { form: FORM, answers: {}, onAnswer: () => {} }));
  expect(fields.split("(required)")).toHaveLength(3);
  for (const name of ["WHAT", "Read"]) expect(fields).toContain(`${name}${required}`);
});

test("the milestones offered list the open ones first, each other one described under its name and named whole where it stands on one line", async () => {
  const { milestoneChoices } = (await import(path.join(REPO_ROOT, "src", "dashboard", "web", "views", "issues", "repoChoices.ts"))) as { milestoneChoices: (milestones: IssueOptions["milestones"]) => object[] };
  const milestone = (title: string, state: string) => ({ title, state, on_remote: true });
  expect(milestoneChoices([milestone("a", "gone"), milestone("b", "closed"), milestone("c", "open"), milestone("d", "closed"), milestone("e", "open")])).toEqual([
    { value: "c", name: "c", hint: "" },
    { value: "e", name: "e", hint: "" },
    { value: "b", name: "b", hint: "Closed", inLine: "b (closed)" },
    { value: "d", name: "d", hint: "Closed", inLine: "d (closed)" },
    { value: "a", name: "a", hint: "Gone from the remote", inLine: "a (gone from the remote)" },
  ]);
});

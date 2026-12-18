setDefaultTimeout(30_000);
// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
// formIssueBody (#417): any issue form's answers written as the issue body GitHub writes for the
// submitted form, with the required fields left empty and the answers the form cannot take.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { builtInBugForm, FormAnswerError, formIssueBody, issueBody, parseForm, parseIssueForm } from "../../../../src/engine/feedback/index.ts";

const FORM = parseIssueForm(`name: Request
description: Ask for something
title: "[Request] "
labels: [enhancement]
body:
  - type: markdown
    attributes:
      value: Thanks for asking.
  - type: input
    id: summary
    attributes:
      label: Summary
    validations:
      required: true
  - type: textarea
    id: logs
    attributes:
      label: Logs
      render: shell
  - type: dropdown
    id: area
    attributes:
      label: Area
      options: [CLI, Dashboard]
    validations:
      required: true
  - type: dropdown
    id: hosts
    attributes:
      label: Hosts
      multiple: true
      options: [macOS, Linux, Windows]
  - type: textarea
    id: notes
    attributes:
      label: Notes
  - type: checkboxes
    id: terms
    attributes:
      label: Before you file
      options:
        - label: I searched the issues
          required: true
        - label: I can share logs
`);

function thrown(run: () => unknown): FormAnswerError {
  try {
    run();
  } catch (error) {
    if (error instanceof FormAnswerError) return error;
    throw error;
  }
  throw new Error("expected a FormAnswerError");
}

describe("parseIssueForm", () => {
  test("keeps the form's top-level type, trimmed, and null when it has none", () => {
    expect(parseIssueForm("name: T\ntype: Bug\nbody: []\n").type).toBe("Bug");
    expect(parseIssueForm("name: T\ntype: '  '\nbody: []\n").type).toBeNull();
    expect(FORM.type).toBeNull();
  });

  test("keeps a dropdown's multiple, false by default and for any other field", () => {
    expect(FORM.fields.map((field) => [field.id, field.multiple])).toEqual([
      ["summary", false],
      ["logs", false],
      ["area", false],
      ["hosts", true],
      ["notes", false],
      ["terms", false],
    ]);
  });
});

describe("formIssueBody", () => {
  test("writes every kind of field as GitHub does, in form order, with _No response_ for an empty answer", () => {
    const { body, missingRequired } = formIssueBody(FORM, {
      terms: ["I searched the issues"],
      hosts: ["macOS", "Linux"],
      logs: "  line ``` one\nline two ",
      area: "CLI",
      summary: " It broke. ",
      notes: "   ",
    });
    expect(body).toBe(
      [
        "### Summary\n\nIt broke.",
        "### Logs\n\n````shell\nline ``` one\nline two\n````",
        "### Area\n\nCLI",
        "### Hosts\n\nmacOS, Linux",
        "### Notes\n\n_No response_",
        "### Before you file\n\n- [x] I searched the issues\n- [ ] I can share logs",
      ].join("\n\n"),
    );
    expect(missingRequired).toEqual([]);
  });

  test("leaves markdown blocks out and writes _No response_ for fields with no answer", () => {
    const { body } = formIssueBody(FORM, { summary: "x", area: "Dashboard", terms: ["I searched the issues"] });
    expect(body).not.toContain("Thanks for asking");
    expect(body).toContain("### Logs\n\n_No response_");
    expect(body).toContain("### Hosts\n\n_No response_");
  });

  test("returns the ids of required fields left empty and of a required box not ticked", () => {
    expect(formIssueBody(FORM, {}).missingRequired).toEqual(["summary", "area", "terms"]);
    expect(formIssueBody(FORM, { summary: " ", area: [], terms: ["I can share logs"] }).missingRequired).toEqual(["summary", "area", "terms"]);
  });

  test("throws naming an unknown field id and the form's ids", () => {
    const error = thrown(() => formIssueBody(FORM, { sumary: "typo" }));
    expect(error.fieldId).toBe("sumary");
    expect(error.valid).toEqual(["summary", "logs", "area", "hosts", "notes", "terms"]);
    expect(error.message).toContain('"sumary"');
    expect(error.message).toContain('"summary", "logs", "area", "hosts", "notes", "terms"');
  });

  test("throws naming a dropdown option the field lacks and its options", () => {
    const single = thrown(() => formIssueBody(FORM, { area: "API" }));
    expect(single.fieldId).toBe("area");
    expect(single.valid).toEqual(["CLI", "Dashboard"]);
    expect(single.message).toContain('"API"');
    expect(single.message).toContain('"CLI", "Dashboard"');
    const multiple = thrown(() => formIssueBody(FORM, { hosts: ["Linux", "BSD"] }));
    expect(multiple.message).toContain('"BSD"');
    expect(multiple.valid).toEqual(["macOS", "Linux", "Windows"]);
  });

  test("throws naming a single-choice dropdown given several options; a multiple: true one takes them", () => {
    const error = thrown(() => formIssueBody(FORM, { area: ["CLI", "Dashboard"] }));
    expect(error.fieldId).toBe("area");
    expect(error.message).toContain('the dropdown "area" takes one option');
    expect(error.valid).toEqual(["CLI", "Dashboard"]);
    expect(formIssueBody(FORM, { area: ["CLI"] }).body).toContain("### Area\n\nCLI");
    expect(formIssueBody(FORM, { hosts: ["macOS", "Linux", "Windows"] }).body).toContain("### Hosts\n\nmacOS, Linux, Windows");
  });

  test("throws naming a box the checkboxes lack and their boxes", () => {
    const error = thrown(() => formIssueBody(FORM, { terms: ["I agree"] }));
    expect(error.fieldId).toBe("terms");
    expect(error.valid).toEqual(["I searched the issues", "I can share logs"]);
    expect(error.message).toContain('"I agree"');
  });
});

describe("issueBody on formIssueBody", () => {
  test("the bug form's body is formIssueBody's with the required boxes ticked, then the hidden line", () => {
    const bug = parseForm(builtInBugForm, "built-in copy");
    const values = { summary: "It broke.", "what-happened": "Closing a task.", version: "tmb-dev 1.0.0-dev.7", error: "boom", environment: "OS: x" };
    const issueForm = parseIssueForm(builtInBugForm);
    const answers: Record<string, string | string[]> = { ...values };
    for (const field of issueForm.fields) {
      if (field.type === "checkboxes") answers[field.id] = field.options.flatMap((box) => (typeof box === "object" && box.required ? [box.label] : []));
    }
    expect(issueBody(bug, values)).toBe(`${formIssueBody(issueForm, answers).body}\n\n<!-- tmb-feedback form=bug.yml -->\n`);
  });
});

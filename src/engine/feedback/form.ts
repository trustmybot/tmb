// The bug form a report follows: `.github/ISSUE_TEMPLATE/bug.yml` as it stands on the repo's
// default branch, read when a report is drafted, with the copy built into tmb when it cannot be
// read. tmb fills the fields it knows by their `id`; the labels and the other questions are the
// form's own (docs/contributing/README.md#issues).
// The parser itself reads any issue form: issue_form_list lists a project's forms with it
// (docs/architecture/ISSUES.md "One board, two authors").
import builtInBugForm from "../../../.github/ISSUE_TEMPLATE/bug.yml" with { type: "text" };

export { builtInBugForm };

/** The repo a report goes to. */
export type FeedbackRepo = { owner: string; name: string };
export const FEEDBACK_REPO: FeedbackRepo = { owner: "trustmybot", name: "tmb" };
export const BUG_FORM_FILE = "bug.yml";
export const BUG_FORM_PATH = `.github/ISSUE_TEMPLATE/${BUG_FORM_FILE}`;

/** The fields tmb fills in, by their `id` in the form. */
export const KNOWN_FIELDS = ["summary", "what-happened", "version", "error", "environment"] as const;
export type KnownField = (typeof KNOWN_FIELDS)[number];

export type FormField = {
  id: string;
  type: string;
  label: string;
  required: boolean;
  /** A textarea's `render`, which GitHub shows as a fenced block. */
  render: string | null;
  /** A checkboxes field's boxes. */
  boxes: { label: string; required: boolean }[];
};

export type BugForm = {
  file: string;
  title: string | null;
  labels: string[];
  fields: FormField[];
  /** Where the form came from: the repo's default branch, or the copy built into tmb. */
  source: "default branch" | "built-in copy";
  /** Why the default branch's form could not be used; null when it was. */
  fallbackReason: string | null;
};

/** One field of an issue form: an item of its body with an `id`, as GitHub's web form asks it. */
export type IssueFormField = {
  id: string;
  type: string;
  label: string;
  description: string | null;
  required: boolean;
  /** A dropdown's options as text; a checkboxes field's boxes with whether each must be ticked. */
  options: (string | { label: string; required: boolean })[];
  /** A textarea's `render`, which GitHub shows as a fenced block. */
  render: string | null;
  /** A dropdown's `multiple`: whether it takes several options; false for any other field. */
  multiple: boolean;
};

/** Any GitHub issue form (`.github/ISSUE_TEMPLATE/*.yml`): what the chooser shows, the title prefix, the labels and the fields. */
export type IssueForm = {
  name: string | null;
  description: string | null;
  title: string | null;
  labels: string[];
  /** The form's top-level `type:`, the issue type GitHub sets on an issue filed from it; null when it has none. */
  type: string | null;
  fields: IssueFormField[];
};

type RawItem = {
  type?: unknown;
  id?: unknown;
  attributes?: { label?: unknown; description?: unknown; render?: unknown; options?: unknown; multiple?: unknown };
  validations?: { required?: unknown };
};

export function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function optionsOf(type: string, options: unknown[]): IssueFormField["options"] {
  if (type === "checkboxes") {
    return options
      .filter((option): option is { label: string; required?: unknown } => option !== null && typeof option === "object" && typeof (option as { label?: unknown }).label === "string")
      .map((option) => ({ label: option.label, required: option.required === true }));
  }
  if (type === "dropdown") return options.filter((option) => typeof option === "string" || typeof option === "number" || typeof option === "boolean").map(String);
  return [];
}

/**
 * Parses any issue form; throws, saying why, when the text is not one. Markdown blocks and items
 * with no `id` are left out: they ask nothing.
 */
export function parseIssueForm(text: string): IssueForm {
  const raw = Bun.YAML.parse(text) as { name?: unknown; description?: unknown; title?: unknown; labels?: unknown; type?: unknown; body?: unknown } | null;
  if (raw === null || typeof raw !== "object" || !Array.isArray(raw.body)) throw new Error("not an issue form: it has no body");
  const labels = Array.isArray(raw.labels)
    ? raw.labels.filter((label): label is string => typeof label === "string")
    : typeof raw.labels === "string"
      ? raw.labels.split(",").map((label) => label.trim()).filter((label) => label !== "")
      : [];
  const fields: IssueFormField[] = [];
  for (const item of raw.body as RawItem[]) {
    if (item === null || typeof item !== "object" || item.type === "markdown" || typeof item.id !== "string") continue;
    const type = String(item.type);
    const attributes = item.attributes ?? {};
    fields.push({
      id: item.id,
      type,
      label: typeof attributes.label === "string" ? attributes.label : item.id,
      description: textOrNull(attributes.description),
      required: item.validations?.required === true,
      options: optionsOf(type, Array.isArray(attributes.options) ? attributes.options : []),
      render: textOrNull(attributes.render),
      multiple: type === "dropdown" && attributes.multiple === true,
    });
  }
  const issueType = typeof raw.type === "string" && raw.type.trim() !== "" ? raw.type.trim() : null;
  return { name: textOrNull(raw.name), description: textOrNull(raw.description), title: textOrNull(raw.title), labels, type: issueType, fields };
}

/** Parses the bug form; throws when the text is not an issue form. */
export function parseForm(text: string, source: BugForm["source"], fallbackReason: string | null = null): BugForm {
  const form = parseIssueForm(text);
  const fields: FormField[] = form.fields.map((field) => ({
    id: field.id,
    type: field.type,
    label: field.label,
    required: field.required,
    render: field.render,
    boxes: field.type === "checkboxes" ? field.options.filter((option): option is { label: string; required: boolean } => typeof option === "object") : [],
  }));
  return { file: BUG_FORM_FILE, title: form.title, labels: form.labels, fields, source, fallbackReason };
}

/** The form's address on the default branch: one small download that needs no login. */
export function bugFormUrl(repo: FeedbackRepo): string {
  return `https://raw.githubusercontent.com/${repo.owner}/${repo.name}/HEAD/${BUG_FORM_PATH}`;
}

const FORM_TIMEOUT_MS = 5_000;

/** Downloads the form's text from the default branch. */
export async function fetchBugForm(repo: FeedbackRepo): Promise<string> {
  const url = bugFormUrl(repo);
  const response = await fetch(url, { headers: { "user-agent": "tmb-feedback" }, signal: AbortSignal.timeout(FORM_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.text();
}

/** The form on the default branch, or the built-in copy with the reason the other could not be used. */
export async function readBugForm(fetchForm: () => Promise<string>): Promise<BugForm> {
  try {
    return parseForm(await fetchForm(), "default branch");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return parseForm(builtInBugForm, "built-in copy", reason);
  }
}

/**
 * An answer to an issue form, by field id: text for an input, a textarea or a dropdown; the
 * options picked for a multi-select dropdown; the labels of the boxes ticked for checkboxes.
 */
export type FormAnswers = Record<string, string | string[]>;

/** An answer the form cannot take: an unknown field id, an option or a box the field lacks, several options for a single-choice dropdown. */
export class FormAnswerError extends Error {
  constructor(
    message: string,
    /** The field id the bad answer names. */
    readonly fieldId: string,
    /** What would have been accepted: the form's field ids, or the field's options or boxes. */
    readonly valid: string[],
  ) {
    super(message);
    this.name = "FormAnswerError";
  }
}

/** A fence longer than any run of backticks in `text`. */
export function fenceFor(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  return "`".repeat(longest + 1);
}

function quoted(values: string[]): string {
  return values.length === 0 ? "none" : values.map((value) => `"${value}"`).join(", ");
}

function optionTexts(field: IssueFormField): string[] {
  return field.options.map((option) => (typeof option === "string" ? option : option.label));
}

/** The answer's text as GitHub writes it, after checking it against the field; "" for none. */
function answerText(field: IssueFormField, answer: string | string[] | undefined): string {
  if (answer === undefined) return "";
  if (field.type === "dropdown") {
    const picked = (typeof answer === "string" ? [answer] : answer).map((option) => option.trim()).filter((option) => option !== "");
    const options = optionTexts(field);
    if (!field.multiple && picked.length > 1) {
      throw new FormAnswerError(`the dropdown "${field.id}" takes one option, not ${picked.length} (${quoted(picked)}): it has no multiple: true`, field.id, options);
    }
    for (const option of picked) {
      if (!options.includes(option)) throw new FormAnswerError(`"${option}" is not an option of the dropdown "${field.id}": its options are ${quoted(options)}`, field.id, options);
    }
    return picked.join(", ");
  }
  if (typeof answer !== "string") throw new FormAnswerError(`the ${field.type} "${field.id}" takes one text answer, not a list`, field.id, []);
  return answer.trim();
}

/** The labels ticked, after checking each is one of the field's boxes. */
function tickedBoxes(field: IssueFormField, answer: string | string[] | undefined): Set<string> {
  if (answer === undefined) return new Set();
  const boxes = optionTexts(field);
  if (typeof answer === "string") throw new FormAnswerError(`the checkboxes "${field.id}" take the list of box labels ticked, not one text: its boxes are ${quoted(boxes)}`, field.id, boxes);
  for (const label of answer) {
    if (!boxes.includes(label)) throw new FormAnswerError(`"${label}" is not a box of the checkboxes "${field.id}": its boxes are ${quoted(boxes)}`, field.id, boxes);
  }
  return new Set(answer);
}

/**
 * The issue body GitHub writes when `form` is submitted with `answers`: each field in the form's
 * order under `### <label>`, `_No response_` for an empty answer, a textarea with `render` in a
 * fence, checkboxes as `- [x]`/`- [ ]` lines. Markdown blocks ask nothing and are not written.
 * `missingRequired` names the required fields left empty and those with a required box unticked.
 * Throws a FormAnswerError for an unknown field id, a dropdown option or a box the field lacks,
 * and for several options given to a dropdown without `multiple: true`.
 */
export function formIssueBody(form: IssueForm, answers: FormAnswers): { body: string; missingRequired: string[] } {
  const ids = form.fields.map((field) => field.id);
  for (const id of Object.keys(answers)) {
    if (!ids.includes(id)) throw new FormAnswerError(`the form has no field "${id}": its fields are ${quoted(ids)}`, id, ids);
  }
  const missingRequired: string[] = [];
  const sections = form.fields.map((field) => {
    const answer = Object.hasOwn(answers, field.id) ? answers[field.id] : undefined;
    if (field.type === "checkboxes") {
      const ticked = tickedBoxes(field, answer);
      const boxes = field.options.map((option) => (typeof option === "string" ? { label: option, required: false } : option));
      const unticked = boxes.some((box) => box.required && !ticked.has(box.label)) || (field.required && ticked.size === 0);
      if (unticked) missingRequired.push(field.id);
      return `### ${field.label}\n\n${boxes.map((box) => `- [${ticked.has(box.label) ? "x" : " "}] ${box.label}`).join("\n")}`;
    }
    const value = answerText(field, answer);
    if (value === "") {
      if (field.required) missingRequired.push(field.id);
      return `### ${field.label}\n\n_No response_`;
    }
    if (field.render !== null) {
      const fence = fenceFor(value);
      return `### ${field.label}\n\n${fence}${field.render}\n${value}\n${fence}`;
    }
    return `### ${field.label}\n\n${value}`;
  });
  return { body: sections.join("\n\n"), missingRequired };
}

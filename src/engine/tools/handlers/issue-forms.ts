// issue_form_list: a project's GitHub issue forms with their fields, read from the base branch tip
// with git, so the planner drafts an issue by the same field list a person's web form uses
// (docs/architecture/ISSUES.md "One board, two authors").
import { type IssueForm, parseIssueForm } from "../../feedback/index.ts";
import { gitFailure, runGit } from "../../platform/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { resolveRepo } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import type { OperationContext } from "./common.ts";
import { knownBase, noBaseBranch } from "./feature-branches.ts";

/** Where GitHub keeps a repo's issue forms. */
export const ISSUE_FORM_DIR = ".github/ISSUE_TEMPLATE";
/** GitHub's template chooser settings, in the same folder: not a form. */
const CHOOSER_CONFIG = new Set(["config.yml", "config.yaml"]);
const FORM_FILE = /\.ya?ml$/;

export const NO_FORMS_NOTE = `the project has no issue forms (no ${ISSUE_FORM_DIR}/*.yml on its base branch); write the issue's body free-form`;

// --- issue_form_list ------------------------------------------------------------------------------

export const issueFormListSchema: InputSchema = {
  type: "object",
  properties: {
    repo: {
      type: "string",
      description: "The repo's workspace name; needed only in a workspace of several repos.",
      pattern: NOT_BLANK,
    },
  },
  required: [],
  additionalProperties: false,
};

/** One form file: its fields, or the reason it could not be parsed and no fields. */
export type ListedIssueForm = ({ file: string } & IssueForm) | ({ file: string; error: string } & Omit<IssueForm, "fields"> & { fields: [] });

export type IssueFormListResult = {
  repo: string;
  baseBranch: string;
  commit: string;
  forms: ListedIssueForm[];
  /** Set when the base branch has no forms. */
  note?: string;
};

export function issueFormList(store: Store, _actor: Actor, input: unknown, context: OperationContext): IssueFormListResult {
  const { repo } = validateInput<{ repo?: string }>("issue_form_list", issueFormListSchema, input);
  const base = formsAtBase(store, context.projectDir, repo);
  const forms = base.files.map((file) => readForm(base.dir, base.commit, file));
  return { repo: base.repo, baseBranch: base.baseBranch, commit: base.commit, forms, ...(forms.length === 0 ? { note: NO_FORMS_NOTE } : {}) };
}

/**
 * One form, by its file name as issue_form_list gives it, read from the base branch tip of the repo
 * `repo` names (resolved as issue_form_list resolves it) for issue_create; refuses a form not there,
 * naming the ones that are, and one that does not parse.
 */
export function issueFormAtBase(store: Store, projectDir: string, file: string, repo: string | undefined): IssueForm {
  const base = formsAtBase(store, projectDir, repo);
  if (!base.files.includes(file)) {
    const there = base.files.length === 0 ? "it has no forms, so write the body free-form instead" : `its forms are ${base.files.join(", ")}`;
    throw new HandlerError("invalid_input", `no issue form ${JSON.stringify(file)} on the base branch ${base.baseBranch} at ${base.commit}: ${there}; issue_form_list lists them`);
  }
  const form = readForm(base.dir, base.commit, file);
  if ("error" in form) {
    throw new HandlerError("invalid_input", `the issue form ${file} on the base branch ${base.baseBranch} does not parse: ${form.error}; fix the form, or write the body without form`);
  }
  const { file: _file, ...parsed } = form;
  return parsed;
}

/** The form files at the repo's base branch tip, config.yml left out. */
function formsAtBase(store: Store, projectDir: string, repo: string | undefined): { repo: string; dir: string; baseBranch: string; commit: string; files: string[] } {
  const target = resolveRepo(store, projectDir, repo);
  if (target.baseBranch === null) throw new HandlerError("refused", noBaseBranch(target.name));
  const commit = knownBase(target.dir, null, target.baseBranch, "the issue forms");
  const listed = runGit(target.dir, ["ls-tree", "-z", "--name-only", commit, "--", `${ISSUE_FORM_DIR}/`]);
  if (!listed.ok) throw new HandlerError("refused", `cannot list ${ISSUE_FORM_DIR} on the base branch ${target.baseBranch} at ${commit}: ${gitFailure(listed)}`);
  const files = listed.stdout
    .split("\0")
    .filter((entry) => entry !== "")
    .map((entry) => entry.slice(ISSUE_FORM_DIR.length + 1))
    .filter((file) => FORM_FILE.test(file) && !CHOOSER_CONFIG.has(file))
    .sort();
  return { repo: target.name ?? ".", dir: target.dir, baseBranch: target.baseBranch, commit, files };
}

function readForm(dir: string, commit: string, file: string): ListedIssueForm {
  const shown = runGit(dir, ["show", `${commit}:${ISSUE_FORM_DIR}/${file}`]);
  if (!shown.ok) return unreadable(file, gitFailure(shown));
  try {
    return { file, ...parseIssueForm(shown.stdout) };
  } catch (error) {
    return unreadable(file, error instanceof Error ? error.message : String(error));
  }
}

function unreadable(file: string, error: string): ListedIssueForm {
  return { file, error, name: null, description: null, title: null, labels: [], type: null, fields: [] };
}

// Sets a new issue's first area label and Priority from its form's Area and Impact answers, as
// .github/labels.toml maps them (trustmybot/tmb#435). A value already on the issue is kept.
// .github/workflows/form-answers.yml runs it.
//
//   bun scripts/form-answers.ts <issue number> [--repo owner/name]
//
// The issue's body is a stranger's text: only an exact option of the file is ever used, and what
// is sent to GitHub is the file's own value, never the body's.
import { BOARD_REPO, type Gh, type LabelsFile, type PriorityAnswers, readLabelsFile, realGh, runGh } from "./labels.ts";

// The first REST API version with issue field values.
const FIELDS_API = ["-H", "X-GitHub-Api-Version: 2026-03-10"];

/**
 * What the answer under `### <heading>` maps to, or null. A filed form has the heading, a blank
 * line and the option alone on its line. The body may hold fake headings, so answers that
 * disagree count as none.
 */
export function mappedAnswer(body: string, heading: string, options: Record<string, string>): string | null {
  const lines = body.split(/\r?\n/);
  const found = new Set<string>();
  lines.forEach((line, i) => {
    const answer = lines[i + 2];
    if (line !== `### ${heading}` || lines[i + 1] !== "" || answer === undefined || (lines[i + 3] ?? "") !== "") return;
    if (Object.hasOwn(options, answer)) found.add(options[answer]!);
  });
  return found.size === 1 ? [...found][0]! : null;
}

function setPriority(gh: Gh, issuePath: string, field: PriorityAnswers, value: string): string {
  const path = `${issuePath}/issue-field-values`;
  const current = JSON.parse(runGh(gh, ["api", `${path}?per_page=100`, ...FIELDS_API])) as { issue_field_id: number }[];
  if (current.some((entry) => entry.issue_field_id === field.fieldId)) return "Priority: kept, already set";
  // POST adds to the issue's fields; PUT would replace them all.
  runGh(gh, ["api", "--method", "POST", path, ...FIELDS_API, "-F", `issue_field_values[][field_id]=${field.fieldId}`, "-f", `issue_field_values[][value]=${value}`]);
  return `Priority: ${value}`;
}

/** Sets what the answers give and the issue lacks. When one write fails the other is still tried, then it throws. */
export function applyFormAnswers(file: LabelsFile, options: { gh: Gh; repo: string; issue: string; log: (line: string) => void }): void {
  const { gh, repo, issue, log } = options;
  const issuePath = `repos/${repo}/issues/${issue}`;
  const { body, labels } = JSON.parse(runGh(gh, ["api", issuePath])) as { body: string | null; labels: { name: string }[] };
  const area = mappedAnswer(body ?? "", "Area", file.mapping);
  const priority = file.priority === null ? null : mappedAnswer(body ?? "", "Impact", file.priority.answers);

  const errors: string[] = [];
  const attempt = (step: () => string): void => {
    try {
      log(step());
    } catch (error) {
      errors.push((error as Error).message);
    }
  };
  attempt(() => {
    if (area === null) return "Area: no answer to use";
    if (labels.some((label) => label.name.startsWith("area/"))) return "Area: kept, already set";
    runGh(gh, ["api", "--method", "POST", `${issuePath}/labels`, "-f", `labels[]=${area}`]);
    return `Area: ${area}`;
  });
  attempt(() => (file.priority === null || priority === null ? "Priority: no answer to use" : setPriority(gh, issuePath, file.priority, priority)));
  if (errors.length > 0) throw new Error(errors.join("\n"));
}

/** The command line read: one issue number, digits only, and optionally `--repo <owner/name>`. */
export function parseArgs(argv: string[]): { issue: string; repo: string } {
  const usage = "usage: bun scripts/form-answers.ts <issue number> [--repo owner/name]";
  const [issue, flag, repo = BOARD_REPO, ...rest] = argv;
  if (issue === undefined || !/^[1-9][0-9]*$/.test(issue)) throw new Error(`the issue number must be digits, got ${JSON.stringify(issue ?? "")}; ${usage}`);
  if (rest.length > 0 || (flag !== undefined && (flag !== "--repo" || argv.length !== 3))) throw new Error(`unknown arguments; ${usage}`);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`the repo must be owner/name, got ${JSON.stringify(repo)}; ${usage}`);
  return { issue, repo };
}

if (import.meta.main) {
  try {
    applyFormAnswers(readLabelsFile(), { ...parseArgs(process.argv.slice(2)), gh: realGh, log: console.log });
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}

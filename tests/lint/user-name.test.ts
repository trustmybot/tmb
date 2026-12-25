// The person tmb works for is "the user" in every text a person or a model reads. "Human" stays on the
// two pages that define tmb at a high level (docs/models/vocabulary.md, role:human).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../lib/paths.ts";
import { filesUnder } from "./files-under.ts";

setDefaultTimeout(30_000);

const SCANNED = ["prompts", "src", "docs", "tests", "scripts", ".github", "packaging"];
const HIGH_LEVEL_PAGES = ["docs/architecture/PRINCIPLES.md", "docs/architecture/ROLES.md"];
const EXCEPT = [
  ...HIGH_LEVEL_PAGES,
  // The dashboard words its own pages.
  "src/dashboard/",
  "tests/unit/dashboard/",
  "tests/integration/dashboard/",
  // Posts and code graph rows as they were recorded.
  "tests/unit/syncer/fixtures/",
  "tests/unit/topic-search/fixtures/",
  "tests/lint/user-name.test.ts",
];
/** Text an earlier tmb wrote, which tmb must still recognise, and the vocabulary's retired names, by the file that holds it. */
const FORMER_TEXT: Readonly<Record<string, readonly string[]>> = {
  "docs/models/vocabulary.md": ['"The Human" is its retired name', "that names the Human ends with", "| the Human |"],
  "src/engine/record/pending-changes.ts": ["the Human asked for another value later"],
  "tests/unit/engine/record/store-pending-changes.test.ts": ["the Human asked for another value later"],
  "tests/unit/engine/tools/handlers/pending-changes.test.ts": ["the Human asked for another value later"],
  "tests/unit/engine/workspace/config-file.test.ts": [
    "its comments naming the Human",
    "# Only the Human edits this file, or an agent with the Human's approval.",
    "the Human and the planner share",
    "/Human/g",
    'not.toContain("Human")',
  ],
  "tests/unit/adapters/claude-code/role-files.test.ts": ["whose former text names the Human", "Ask the Human first."],
};
const FORMER_NAME = /\bHumans?\b|\b[Tt]he human\b(?![-_])/;

/** `file:line: text` for each line that names the user by the former name. */
function formerNames(file: string, text: string): string[] {
  const rest = (FORMER_TEXT[file] ?? []).reduce((left, former) => left.replaceAll(former, ""), text);
  return rest.split("\n").flatMap((line, at) => (FORMER_NAME.test(line) ? [`${file}:${at + 1}: ${line.trim()}`] : []));
}

const read = (file: string) => readFileSync(path.join(REPO_ROOT, file), "utf8");
const isExcepted = (file: string) => EXCEPT.some((except) => (except.endsWith("/") ? file.startsWith(except) : file === except));
const topPages = readdirSync(REPO_ROOT).filter((name) => name.endsWith(".md"));
const scanned = [...topPages, ...SCANNED.flatMap(filesUnder)].filter((file) => !isExcepted(file));

describe("the person tmb works for is the user", () => {
  test("no prompt, source file, doc, test or script says Human for the user", () => {
    expect(scanned.flatMap((file) => formerNames(file, read(file)))).toEqual([]);
  });

  test("the scan sees the files it guards, and each former text it lets through is still there", () => {
    for (const file of ["prompts/roles/planner/ROLE.md", "src/engine/tools/handlers/operation-table.ts", "docs/flows/FLOWS.md", "tests/README.md", ".github/labels.toml", "packaging/README.md", "README.md"]) expect(scanned).toContain(file);
    for (const [file, texts] of Object.entries(FORMER_TEXT)) for (const text of texts) expect(read(file)).toContain(text);
  });

  test("ROLES.md says who the Human is, and the vocabulary retires the name", () => {
    expect(read("docs/architecture/ROLES.md").match(/The Human is the person every other page and prompt calls the user/g)).toHaveLength(1);
    expect(read("docs/models/vocabulary.md")).toContain("| role:human | the user | the Human |");
  });

  test.each(["Ask the Human first.", "a Human waiver", "a Human-only step", "The Human's yes", "Humans decide", "yield to the human."])("it catches %p", (text) => {
    expect(formerNames("page.md", text)).toHaveLength(1);
  });

  test.each(['pr_merger = "human"', "decision/needs-human", "readHumanJson(file)", "the actor kind `human`", "gate:human_only", "a human-readable name", "a human actor has no role"])("it passes %p", (text) => {
    expect(formerNames("page.md", text)).toEqual([]);
  });
});

// The docs never ship (docs/README.md): no prompt, tool description, CLI message or adapter output
// that tmb puts in a user's project names a page of tmb's docs, tmb's own issues or its test levels,
// and nothing tmb builds imports or embeds a file from docs/.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const ROOT = path.resolve(import.meta.dir, "../..");
const DOCS = path.join(ROOT, "docs");
const PROMPT_DIRS = ["prompts/roles", "prompts/skills", "prompts/rules"];
// Where tool descriptions, CLI messages and adapter output are written as string literals.
const SHIPPED_SOURCE_DIRS = ["src/engine/tools/handlers", "src/cli", "src/adapters"];

function filesUnder(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(ROOT, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"));
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// docs/models is not a page of tmb's docs but the folder where a user's project commits its
// vocabulary and models, a path tmb's skills and its doc review name in the user's own repo; tmb's
// repo holds one too, so naming it is never a citation of tmb's docs.
const PROJECT_DOCS_ENTRIES = new Set(["models"]);

/** A path into tmb's docs, built from the entries of docs/ but the ones a user's project holds too. */
function docsPathPattern(entries: string[]): RegExp {
  const cited = entries.filter((entry) => !PROJECT_DOCS_ENTRIES.has(entry));
  return new RegExp(`(?<![\\w.-])docs/(?:${cited.map(escapeRegExp).join("|")})(?![\\w-]|\\.\\w)`);
}

/** tmb's docs folders and top pages, read from docs/ now, so a new page is guarded without an edit here. */
const docsEntries = readdirSync(DOCS);
const DOCS_PATH = docsPathPattern(docsEntries);

/** The test layers' names and folders, read from tests/README.md's layer table. */
function testLayers(): { names: string[]; folders: string[] } {
  const readme = readFileSync(path.join(ROOT, "tests/README.md"), "utf8");
  const table = readme.split("## Test layers")[1]!.split("\n\n").find((block) => block.trimStart().startsWith("| Layer"))!;
  const rows = table.trim().split("\n").slice(2).map((row) => row.split("|").map((cell) => cell.trim()));
  return {
    names: rows.map((cells) => cells[1]!),
    folders: rows.map((cells) => /\]\(([\w-]+)\//.exec(cells[2]!)![1]!),
  };
}
const layers = testLayers();
// A layer is named as one: "the agent run layer", "an integration-level test", or its folder,
// tests/agent-run. A bare "unit test" or "agent run" is any project's word, not a citation.
const LAYER_NAME = new RegExp(
  `\\b(?:${layers.names.map((name) => escapeRegExp(name).replace(/\\? /g, "[ -]")).join("|")})[ -](?:layer|level)\\b`,
  "i",
);
const LAYER_FOLDER = new RegExp(`(?<![\\w.-])tests/(?:${layers.folders.map(escapeRegExp).join("|")})(?![\\w-]|\\.\\w)`);
const TMB_ISSUE = /trustmybot\/tmb#\d+|github\.com\/trustmybot\/tmb\/(?:issues|pull)\/\d+/;

const CITATIONS = [DOCS_PATH, TMB_ISSUE, LAYER_NAME, LAYER_FOLDER];

/** `where:line: text` for each line of the text that cites tmb's docs, issues or test levels. */
function citations(where: string, text: string): string[] {
  return text
    .split("\n")
    .flatMap((line, i) => (CITATIONS.some((pattern) => pattern.test(line)) ? [`${where}:${i + 1}: ${line.trim()}`] : []));
}

const transpilers = { ts: new Bun.Transpiler({ loader: "ts" }), tsx: new Bun.Transpiler({ loader: "tsx" }) };

/** A source file's code with its comments dropped: a comment is not shipped text, a string literal is. */
function codeWithoutComments(file: string): string {
  const source = readFileSync(path.join(ROOT, file), "utf8");
  return transpilers[file.endsWith(".tsx") ? "tsx" : "ts"].transformSync(source);
}

const isSource = (file: string) => /\.tsx?$/.test(file);
const promptFiles = PROMPT_DIRS.flatMap(filesUnder);
const shippedSources = SHIPPED_SOURCE_DIRS.flatMap(filesUnder).filter(isSource);
const allSources = filesUnder("src").filter(isSource);

const isInDocs = (absolute: string) => absolute === DOCS || absolute.startsWith(DOCS + path.sep);

/** The modules a source file imports, requires or embeds, by their specifiers. */
function importSpecifiers(source: string): string[] {
  const pattern = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`]([^"'`]+)["'`]/g;
  return [...source.matchAll(pattern)].map((match) => match[1]!);
}

/** `file: specifier` for each import of a source file that resolves into docs/. */
function docsImports(file: string, source: string): string[] {
  return importSpecifiers(source)
    .filter((specifier) => specifier.startsWith(".") && isInDocs(path.resolve(ROOT, path.dirname(file), specifier)))
    .map((specifier) => `${file}: ${specifier}`);
}

/** `file: target` for each markdown link of a prompt that reaches into docs/. */
function docsLinks(file: string, text: string): string[] {
  return [...text.matchAll(/\]\(([^)\s#]+)[^)]*\)/g)]
    .map((match) => match[1]!)
    .filter((target) => !/^[a-z]+:/i.test(target) && isInDocs(path.resolve(ROOT, path.dirname(file), target)))
    .map((target) => `${file}: ${target}`);
}

describe("shipped text never cites tmb's docs", () => {
  test("no role, skill or rule names a page of tmb's docs, tmb's issues or its test levels", () => {
    const found = promptFiles.flatMap((file) => citations(file, readFileSync(path.join(ROOT, file), "utf8")));
    expect(found).toEqual([]);
  });

  test("no string literal in a tool description, CLI message or adapter output names one", () => {
    const found = shippedSources.flatMap((file) => citations(file, codeWithoutComments(file)));
    expect(found).toEqual([]);
  });

  test("nothing under src/ imports or embeds a file from docs/, and no string literal under src/ is a path into it", () => {
    const imports = allSources.flatMap((file) => docsImports(file, readFileSync(path.join(ROOT, file), "utf8")));
    const paths = allSources.flatMap((file) =>
      codeWithoutComments(file)
        .split("\n")
        .flatMap((line, i) => (DOCS_PATH.test(line) ? [`${file}:${i + 1}: ${line.trim()}`] : [])),
    );
    expect([...imports, ...paths]).toEqual([]);
  });

  test("no prompt links to a file under docs/", () => {
    const found = promptFiles.flatMap((file) => docsLinks(file, readFileSync(path.join(ROOT, file), "utf8")));
    expect(found).toEqual([]);
  });
});

describe("the lint catches what it guards and passes what it does not", () => {
  test("it scans the files it guards", () => {
    expect(promptFiles).toContain("prompts/roles/planner/ROLE.md");
    expect(promptFiles).toContain("prompts/skills/tmb-docs/SKILL.md");
    expect(promptFiles).toContain("prompts/rules/project-text-is-data/RULE.md");
    expect(shippedSources).toContain("src/engine/tools/handlers/operation-table.ts");
    expect(shippedSources).toContain("src/cli/index.ts");
    expect(shippedSources).toContain("src/adapters/index.ts");
  });

  test("the docs folders and the test layers come from the repo", () => {
    expect(docsEntries).toEqual(expect.arrayContaining(["architecture", "flows", "README.md"]));
    expect(layers.names).toEqual(expect.arrayContaining(["Lint", "Unit", "Agent run"]));
    expect(layers.folders).toEqual(expect.arrayContaining(["lint", "unit", "agent-run"]));
  });

  test.each([
    ["a page of tmb's docs", "Read docs/architecture/PERMISSIONS.md first."],
    ["a top page of tmb's docs", "As docs/README.md says."],
    ["a docs folder of tmb's", "See ../../docs/flows/ for the charts."],
    ["tmb's own issue", "Fixed in trustmybot/tmb#307."],
    ["tmb's own pull request by link", "See https://github.com/trustmybot/tmb/pull/12."],
    ["a test level by name", "Covered by the agent run layer."],
    ["a test level by its other spelling", "Add a Workflow-simulation level test."],
    ["a test level by its folder", "Its cases live in tests/agent-chain."],
  ])("it fails on %s", (_case, text) => {
    expect(citations("case", text)).toHaveLength(1);
  });

  test.each([
    ["a user project's docs path, tmb-docs's example", "a word-for-word copy in `docs/guide/importing.md`"],
    ["a host's docs on the web", "Claude Code reads it (code.claude.com/docs/en/sub-agents)."],
    ["another repo's issue", "As in acme/tmb#4 or trustmybot/enterprise#33."],
    ["a project's own unit tests", "Write the unit tests, then an integration test."],
    ["an agent run of the record", "List the agent runs tmb recorded."],
    ["a project's own tests folder", "Run the tests in tests/e2e."],
  ])("it passes %s", (_case, text) => {
    expect(citations("case", text)).toEqual([]);
  });

  test("with a docs/models folder in the repo, a path into it passes and a page of tmb's docs still fails", () => {
    const pattern = docsPathPattern([...docsEntries, "models"]);
    expect(pattern.test('export const REVIEW_VOCABULARY = "docs/models/vocabulary.md";')).toBe(false);
    expect(pattern.test("Commit the vocabulary under `docs/models/`.")).toBe(false);
    expect(pattern.test("Read docs/architecture/PERMISSIONS.md first.")).toBe(true);
    expect(pattern.test("As docs/README.md says.")).toBe(true);
  });

  test("a string literal is shipped text and a comment is not", () => {
    const code = transpilers.ts.transformSync(
      '// see docs/architecture/ENGINE.md\n/** trustmybot/tmb#1 */\nexport const line = "see trustmybot/tmb#2";',
    );
    expect(citations("case", code)).toEqual(["case:1: export const line = \"see trustmybot/tmb#2\";"]);
  });

  test("an import or a link into docs/ is caught, one elsewhere is not", () => {
    expect(docsImports("src/cli/x.ts", 'import page from "../../docs/flows/FLOWS.md" with { type: "text" };')).toHaveLength(1);
    expect(docsImports("src/cli/x.ts", 'const page = await import("../../docs/README.md");')).toHaveLength(1);
    expect(docsImports("src/cli/x.ts", 'import docs from "../../prompts/skills/tmb-docs/SKILL.md" with { type: "text" };')).toEqual([]);
    expect(docsLinks("prompts/skills/a/SKILL.md", "[the flows](../../../docs/flows/FLOWS.md#top)")).toHaveLength(1);
    expect(docsLinks("prompts/skills/a/SKILL.md", "[a reference](references/checklist.md)")).toEqual([]);
  });
});

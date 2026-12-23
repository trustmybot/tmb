// Step 2's code graph checks after init, which installs the tools of the languages it detects: every
// repo's graph is current and type-based, with no language-tool warning; a warning naming `tools install`
// fails the check (trustmybot/tmb#728, trustmybot/tmb#816).
import { expect, setDefaultTimeout, test } from "bun:test";
import { type Finding, graphCurrent, graphLacksLanguageTool, graphTypeBased } from "./chain.ts";
import { NEEDS_LANGUAGE_TOOL, REPOS } from "./world.ts";

setDefaultTimeout(30_000);

const PROGRAM = "tmb-dev";
const noteOf = (tool: string, languages: string) =>
  `${languages}: ${tool} cannot run (${tool} is missing: tmb's tools folder holds no ${tool}; \`${PROGRAM} tools install\` installs it), so name-based resolution`;
const warned = (repo: string, note: string, fix = `act on the note, then press Re-index on the Code Graph page (\`${PROGRAM} dashboard\`)`): Finding => ({
  check: "code graph",
  scope: "project",
  status: "warn",
  summary: `the code graph of ${repo}: its language tools note "${note}"`,
  fix,
});
const current = (repo: string): Finding => ({ check: "code graph", scope: "project", status: "ok", summary: `the code graph of ${repo} is current with main: 2 files` });

/** What doctor prints for the demo app once init has installed the language tools. */
const afterInit: Finding[] = REPOS.map(current);

test("the repos needing a language tool are among the demo app's, and notes, Markdown only, needs none", () => {
  expect(NEEDS_LANGUAGE_TOOL.every((repo) => (REPOS as readonly string[]).includes(repo))).toBe(true);
  expect(NEEDS_LANGUAGE_TOOL).not.toContain("notes");
});

test("after init, each repo's graph is current and type-based", () => {
  for (const repo of REPOS) {
    expect({ repo, passes: graphTypeBased(afterInit, repo), current: graphCurrent(afterInit, repo), lacksTool: graphLacksLanguageTool(afterInit, repo, PROGRAM) }).toEqual({ repo, passes: true, current: true, lacksTool: false });
  }
});

test("a graph built by name, with doctor's language-tool warning, is not type-based, even beside a current finding", () => {
  const byName = [current("api"), warned("api", noteOf("the TypeScript compiler", "typescript, tsx, javascript"))];
  expect(graphLacksLanguageTool(byName, "api", PROGRAM)).toBe(true);
  expect(graphTypeBased(byName, "api")).toBe(false);
  expect(graphTypeBased([warned("tools", noteOf("pyright", "python"))], "tools")).toBe(false);
});

test("another repo's warning does not fail this repo, and no finding at all is not current", () => {
  expect(graphTypeBased([current("api"), warned("tools", noteOf("pyright", "python"))], "api")).toBe(true);
  expect(graphTypeBased([], "api")).toBe(false);
});

test("a warning that does not name `tools install` or the Re-index button is not a language-tool warning", () => {
  expect(graphLacksLanguageTool([warned("api", "packages are not installed: run bun install")], "api", PROGRAM)).toBe(false);
  expect(graphLacksLanguageTool([warned("api", noteOf("pyright", "python"), "`tmb-dev init`")], "api", PROGRAM)).toBe(false);
});

test("a warning only about the project's uninstalled dependencies still passes, and a name-based or failed note does not", () => {
  const dependencies = 'typescript, tsx, javascript: the TypeScript compiler: the project in the repo\'s top folder (tsconfig.json): 1 imported package (bun:test) could not be found, so calls into them are stored unresolved until the project\'s dependencies are installed';
  expect(graphTypeBased([warned("api", dependencies)], "api")).toBe(true);
  expect(graphTypeBased([warned("api", dependencies), current("api")], "api")).toBe(true);
  expect(graphLacksLanguageTool([warned("api", dependencies)], "api", PROGRAM)).toBe(false);
  expect(graphTypeBased([warned("api", `${dependencies}, so name-based resolution`)], "api")).toBe(false);
  expect(graphTypeBased([warned("api", "typescript: the TypeScript compiler failed to start")], "api")).toBe(false);
  expect(graphTypeBased([current("api"), warned("api", "typescript: the TypeScript compiler failed to start")], "api")).toBe(false);
});

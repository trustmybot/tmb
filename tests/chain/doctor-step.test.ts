// Step 2's code graph checks on a fresh install: a repo whose languages need a language tool the
// install lacks is warned about, naming `tools install`; a repo that needs none is current (trustmybot/tmb#728).
import { expect, setDefaultTimeout, test } from "bun:test";
import { type Finding, graphCurrent, graphLacksLanguageTool } from "./chain.ts";
import { NEEDS_LANGUAGE_TOOL, REPOS } from "./world.ts";

setDefaultTimeout(30_000);

const PROGRAM = "tmb-dev";
const noteOf = (tool: string, languages: string) =>
  `${languages}: ${tool} cannot run (${tool} is missing: tmb's tools folder holds no ${tool}; \`${PROGRAM} tools install\` installs it), so name-based resolution`;
const warned = (repo: string, note: string, fix = `act on the note, then \`${PROGRAM} index\``): Finding => ({
  check: "code graph",
  scope: "project",
  status: "warn",
  summary: `the code graph of ${repo}: its language tools note "${note}"`,
  fix,
});
const current = (repo: string): Finding => ({ check: "code graph", scope: "project", status: "ok", summary: `the code graph of ${repo} is current with main: 2 files` });

/** What doctor printed for the fresh demo app in CI, which holds no language tool. */
const fresh: Finding[] = [warned("api", noteOf("the TypeScript compiler", "typescript, tsx, javascript")), current("notes"), warned("tools", noteOf("pyright", "python"))];

test("the repos needing a language tool are among the demo app's, and notes, Markdown only, needs none", () => {
  expect(NEEDS_LANGUAGE_TOOL.every((repo) => (REPOS as readonly string[]).includes(repo))).toBe(true);
  expect(NEEDS_LANGUAGE_TOOL).not.toContain("notes");
});

test("on a fresh install, each repo passes the check step 2 makes of it", () => {
  for (const repo of REPOS) {
    const passes = NEEDS_LANGUAGE_TOOL.includes(repo) ? graphLacksLanguageTool(fresh, repo, PROGRAM) : graphCurrent(fresh, repo);
    expect({ repo, passes }).toEqual({ repo, passes: true });
  }
});

test("a repo needing a language tool is not taken for current, nor a current one for warned", () => {
  expect(graphCurrent(fresh, "api")).toBe(false);
  expect(graphLacksLanguageTool(fresh, "notes", PROGRAM)).toBe(false);
});

test("a warning that does not name `tools install` or the index command does not pass", () => {
  expect(graphLacksLanguageTool([warned("api", "packages are not installed: run bun install")], "api", PROGRAM)).toBe(false);
  expect(graphLacksLanguageTool([warned("api", noteOf("pyright", "python"), "`tmb-dev init`")], "api", PROGRAM)).toBe(false);
});

test("another repo's warning, or one of another check, does not pass for this repo", () => {
  expect(graphLacksLanguageTool([warned("tools", noteOf("pyright", "python"))], "api", PROGRAM)).toBe(false);
  expect(graphLacksLanguageTool([{ ...warned("api", noteOf("pyright", "python")), check: "settings" }], "api", PROGRAM)).toBe(false);
  expect(graphLacksLanguageTool([], "api", PROGRAM)).toBe(false);
});

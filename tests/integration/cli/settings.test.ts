// `tmb init` and `tmb config` as separate processes, the way the Human runs them: init finds the
// host on PATH, the settings the Human writes in .tmb/config.toml are what tmb config shows, and a
// re-run of init changes no file.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeSettings } from "../../lib/config.ts";
import { pathWithFakeClaude, userConfigFile } from "../../lib/fake-host.ts";
import { REPO_ROOT } from "../../lib/paths.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const ROOT = REPO_ROOT;
const CLI = path.join(ROOT, "src", "cli", "index.ts");

let scratch: string;
let env: Record<string, string>;

beforeAll(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-settings-")));
  // Keep the machine's git configuration out of the project under test.
  env = {
    ...(process.env as Record<string, string>),
    XDG_CONFIG_HOME: path.join(scratch, "no-xdg"),
    GIT_CONFIG_GLOBAL: path.join(scratch, "no-gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    PATH: pathWithFakeClaude(scratch),
  };
  delete env.CLAUDE_PROJECT_DIR;
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function run(args: string[], cwd: string, extraEnv: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...env, ...extraEnv }, encoding: "utf8", timeout: 30_000 });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function tmb(args: string[], cwd: string): string {
  const result = run(args, cwd);
  if (result.status !== 0) throw new Error(`tmb ${args.join(" ")} exited ${result.status}: ${result.stderr}`);
  return result.stdout;
}

/** A fresh git project on branch trunk, with a bun package that has lint and test scripts. */
function newBunProject(): string {
  const project = mkdtempSync(path.join(scratch, "project-"));
  expect(spawnSync("git", ["init", "-q", "-b", "trunk"], { cwd: project, env, timeout: 10_000 }).status).toBe(0);
  writeFileSync(path.join(project, "package.json"), JSON.stringify({ name: "fixture", scripts: { test: "bun test", lint: "x", build: "x" } }));
  writeFileSync(path.join(project, "bun.lock"), "");
  return project;
}

function config(project: string): Record<string, unknown> {
  return JSON.parse(tmb(["config", "--json"], project)) as Record<string, unknown>;
}

describe("tmb init, then the settings in .tmb/config.toml", () => {
  test("init in a fresh git project finds the host; the settings written in its config file are what tmb config shows", () => {
    const project = newBunProject();
    expect(tmb(["init"], project)).toContain("Found Claude Code, the one supported host installed; setting tmb up for it.");
    writeSettings(project, { base_branch: "trunk", branching_strategy: "feature-branch", checks: ["bun run lint", "bun run test"] });
    expect(config(project)).toEqual({ host_roles: { "claude-code": "planner" }, base_branch: "trunk", branching_strategy: "feature-branch", checks: ["bun run lint", "bun run test"], shared_folders: null, graph_resolution: null, issue_sync: null, role_models: null, labels: null, account: null, issue_remote: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, types: null, fields: null, required: null });
    expect(tmb(["config"], project)).toBe("host roles: claude-code planner\nbase branch: trunk\nbranching strategy: Feature branch (feature-branch)\nchecks: \"bun run lint\", \"bun run test\"\nshared folders: (not set)\ngraph resolution: (not set)\nissue sync: open (not set)\nrole models: each role on its own default (not set)\nlabels: status (at most 1): status/triage; decision (at most 1): decision/needs-human, decision/reviewed; theme: theme/design-gap, theme/docs-drift, theme/regression, theme/tech-debt; area: (none) (tmb's default, not set)\naccount: (not set; every issue is the user's)\nissue remote: origin (not set)\npull request merger: human (not set)\npull request tests: (not set; a pass or a waiver runs no tests)\ntmb files: private (not set)\ndashboard: each Theme setting on its default (not set)\n");
  });

  test("a re-run of init keeps the settings and changes no file", () => {
    const project = newBunProject();
    tmb(["init", "--host", "claude-code"], project);
    writeSettings(project, { base_branch: "release", branching_strategy: "feature-branch", checks: ["make lint", "make test"] });
    const files = [userConfigFile(), ...[".claude/settings.local.json", ".git/info/exclude", ".tmb/config.toml"].map((file) => path.join(project, file))];
    const before = files.map((file) => readFileSync(file, "utf8"));
    tmb(["init"], project);
    expect(config(project)).toEqual({ host_roles: { "claude-code": "planner" }, base_branch: "release", branching_strategy: "feature-branch", checks: ["make lint", "make test"], shared_folders: null, graph_resolution: null, issue_sync: null, role_models: null, labels: null, account: null, issue_remote: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, types: null, fields: null, required: null });
    expect(files.map((file) => readFileSync(file, "utf8"))).toEqual(before);
  }, 30_000);

  test("pr_tests written by hand in config.toml is what tmb config shows, and a bad report path names its line", () => {
    const project = newBunProject();
    tmb(["init", "--host", "claude-code"], project);
    const file = path.join(project, ".tmb", "config.toml");
    const kept = readFileSync(file, "utf8");
    writeFileSync(file, `${kept}\n[pr_tests]\ncommand = "bun test --reporter=junit --reporter-outfile=.tmb-pr-tests.xml"\nreport = ".tmb-pr-tests.xml"\n`);
    expect(config(project).pr_tests).toEqual({ command: "bun test --reporter=junit --reporter-outfile=.tmb-pr-tests.xml", report: ".tmb-pr-tests.xml" });
    expect(tmb(["config"], project)).toContain('pull request tests: "bun test --reporter=junit --reporter-outfile=.tmb-pr-tests.xml", report .tmb-pr-tests.xml\n');
    writeFileSync(file, `${kept}\n[pr_tests]\ncommand = "bun test"\nreport = "../out.xml"\n`);
    const refused = run(["config"], project);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("pr_tests' report is a path relative to the checkout and inside it");
  }, 30_000);

  test("init with no host installed exits non-zero naming the supported hosts and writes nothing", () => {
    const project = newBunProject();
    const emptyPath = path.join(scratch, "empty-path");
    mkdirSync(emptyPath, { recursive: true });
    const result = run(["init"], project, { PATH: emptyPath });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("no supported host is installed; tmb supports Claude Code (claude-code), Codex (codex) and Antigravity (antigravity). Install one, then run tmb init again.");
    expect(readdirSync(project).sort()).toEqual([".git", "bun.lock", "package.json"]);
  });
});

describe("tmb config", () => {
  test("in a project with no record, says tmb init has not run and exits 1", () => {
    const project = newBunProject();
    const result = run(["config"], project);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("tmb init has not run");
  });
});

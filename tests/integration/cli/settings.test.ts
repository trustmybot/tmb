// `tmb init` and `tmb config` as separate processes, the way the Human runs them: init finds the
// host on PATH, the settings the Human writes in .tmb/config.toml are what tmb config shows, and a
// re-run of init changes no file.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { initLog } from "../../lib/init-log.ts";
import { writeSettings } from "../../lib/config.ts";
import { codexNotInstalledFolder, pathWithFakeClaude, userConfigFile } from "../../lib/fake-host.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { stdoutOf } from "../../lib/tmb-command.ts";
import { buildGraphsAt } from "../../lib/first-graph.ts";
import { WRITTEN_DEFAULTS } from "../../lib/values.ts";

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
  // The graph is there for the test, and no build of init's outlives it.
  if (args[0] === "init" && result.status === 0) buildGraphsAt(cwd, env);
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function tmb(args: string[], cwd: string): string {
  return stdoutOf(args, run(args, cwd));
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
    expect(tmb(["init"], project)).toStartWith("tmb is set up for Claude Code.\n");
    expect(initLog(project)).toContain("Found Claude Code, the one supported host installed; setting tmb up for it.");
    writeSettings(project, { base_branch: "trunk", checks: ["bun run lint", "bun run test"] });
    expect(config(project)).toEqual({ host_roles: { "claude-code": "planner" }, base_branch: "trunk", checks: ["bun run lint", "bun run test"], shared_folders: null, graph_resolution: "type-based", sync: null, role_models: { "claude-code": { worker: { model: "claude-opus-5-6", effort: "medium" }, reviewer: { model: "claude-opus-5-6", effort: "medium" } } }, labels: null, account: null, wake_from: [], issue_remote: null, attribution: true, pr_merger: "human", pr_tests: null, dashboard: WRITTEN_DEFAULTS.dashboard, host_billing: null, botob: null, tmb_files: "private", role_hosts: {}, types: null, fields: null, required: null });
    expect(tmb(["config"], project)).toBe("host roles: claude-code planner\nrole hosts: each role a subagent of the planner's own host\nbase branch: trunk\nchecks: \"bun run lint\", \"bun run test\"\nshared folders: (not set)\ngraph resolution: type-based\nsync: issues open, pull requests all, labels on, milestones on, releases off (not set)\nrole models: claude-code: reviewer claude-opus-5-6:medium, worker claude-opus-5-6:medium\nlabels: status (at most 1): status/triage; decision (at most 1): decision/needs-human, decision/reviewed; theme: theme/design-gap, theme/docs-drift, theme/regression, theme/tech-debt; area: (none) (tmb's default, not set)\naccount: (not set; every issue is the user's)\nwake from: nobody\nattribution: true\nissue remote: origin (not set)\npull request merger: human\npull request tests: (not set; a review's opening, a pass or a waiver runs no tests)\ntmb files: private\ndashboard: color_mode auto, background static, font jetbrains-mono, docks shown, identity shown\nhost billing: unknown for each host (not set)\nbotob: on (not set)\n");
  });

  test("a re-run of init keeps the settings and changes no file", () => {
    const project = newBunProject();
    tmb(["init", "--host", "claude-code"], project);
    writeSettings(project, { base_branch: "release", checks: ["make lint", "make test"] });
    const files = [userConfigFile(), ...[".claude/settings.local.json", ".git/info/exclude", ".tmb/config.toml"].map((file) => path.join(project, file))];
    const before = files.map((file) => readFileSync(file, "utf8"));
    tmb(["init"], project);
    expect(config(project)).toEqual({ host_roles: { "claude-code": "planner" }, base_branch: "release", checks: ["make lint", "make test"], shared_folders: null, graph_resolution: "type-based", sync: null, role_models: { "claude-code": { worker: { model: "claude-opus-5-6", effort: "medium" }, reviewer: { model: "claude-opus-5-6", effort: "medium" } } }, labels: null, account: null, wake_from: [], issue_remote: null, attribution: true, pr_merger: "human", pr_tests: null, dashboard: WRITTEN_DEFAULTS.dashboard, host_billing: null, botob: null, tmb_files: "private", role_hosts: {}, types: null, fields: null, required: null });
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

  test("botob is on by default, and a hand-written false or delivery survives another init", () => {
    const project = newBunProject();
    tmb(["init", "--host", "claude-code"], project);
    const file = path.join(project, ".tmb", "config.toml");
    const unset = "# [botob] # not set\n# enabled = true # not set: true | false\n# Lets the syncer wake this project's planners through BoToB, for GitHub\n# comments that wake_from allows.\n# deliver_requests = false # not set: true | false\n";
    const kept = readFileSync(file, "utf8");
    expect(kept).toContain(unset);
    for (const [table, value, line] of [
      ["[botob]\nenabled = false\ndeliver_requests = true\n", { enabled: false, deliver_requests: true }, "botob: off\n"],
      ["[botob]\ndeliver_requests = true\n", { deliver_requests: true }, "botob: on, the syncer wakes planners through BoToB for GitHub comments that wake_from allows\n"],
    ] as const) {
      writeFileSync(file, kept.replace(unset, table));
      tmb(["init"], project);
      expect(config(project).botob).toEqual(value);
      expect(tmb(["config"], project)).toEndWith(line);
    }
  }, 30_000);

  test("botob is off while config.toml is missing after an opt-out, and init recreates the file with the default", () => {
    const project = newBunProject();
    tmb(["init", "--host", "claude-code"], project);
    const file = path.join(project, ".tmb", "config.toml");
    const unset = "# [botob] # not set\n# enabled = true # not set: true | false\n# Lets the syncer wake this project's planners through BoToB, for GitHub\n# comments that wake_from allows.\n# deliver_requests = false # not set: true | false\n";
    writeFileSync(file, readFileSync(file, "utf8").replace(unset, "[botob]\nenabled = false\n"));
    expect(tmb(["config"], project)).toEndWith("botob: off\n");
    rmSync(file);
    expect(tmb(["config"], project)).toEndWith("botob: off (config.toml is missing)\n");
    expect(config(project).botob).toBeNull();
    expect(existsSync(file)).toBe(false);
    tmb(["init", "--host", "claude-code"], project);
    expect(readFileSync(file, "utf8")).toContain(unset);
    expect(config(project).botob).toBeNull();
    expect(tmb(["config"], project)).toEndWith("botob: on (not set)\n");
  }, 30_000);

  test("a host_billing line that holds a key pasted by mistake is refused by its line, and tmb config does not show it", () => {
    const project = newBunProject();
    tmb(["init", "--host", "claude-code"], project);
    const file = path.join(project, ".tmb", "config.toml");
    const kept = readFileSync(file, "utf8");
    for (const line of ['host_billing."sk-made-up-0000" = "api"', "host_billing.claude-code = sk-made-up-0000"]) {
      writeFileSync(file, `${kept}\n${line}\n`);
      for (const args of [["config"], ["config", "--json"]]) {
        const refused = run(args, project);
        expect(refused.status).not.toBe(0);
        expect(refused.stderr).toMatch(/config\.toml(:| does not parse as TOML at line )\d+/);
        expect(`${refused.stdout}${refused.stderr}`).not.toContain("sk-made-up");
      }
    }
  }, 30_000);

  test("init with no host installed exits non-zero naming the supported hosts and writes nothing", () => {
    const project = newBunProject();
    // Only a Codex that is not installed: with none on PATH, tmb would run the copy in the machine's ChatGPT app.
    const result = run(["init"], project, { PATH: codexNotInstalledFolder(scratch) });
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

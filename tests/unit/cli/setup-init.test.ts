// tmb init with fake host adapters: choosing the host, an unsupported host, and what init sets.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter as codex } from "../../../src/adapters/codex/index.ts";
import { type HostAdapter, SUPPORTED_HOST_IDS } from "../../../src/adapters/index.ts";
import { SettingError } from "../../../src/engine/index.ts";
import { SetupError, type SetupFlags } from "../../../src/cli/commands/setup.ts";
import { InitCommand } from "../../../src/cli/commands/init.ts";
import type { Runtime } from "../../../src/cli/program/index.ts";
import { isolateCodexHome } from "../../lib/codex-home.ts";
import { writeSettings } from "../../lib/config.ts";
import { git } from "../../lib/git.ts";
import { TEST_AUTHOR } from "../../lib/values.ts";
import { A, auditCount, B, fakeHost, init, MISSING, output, project, settings, setUpEachTest, setUpWith } from "./setup-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();
isolateCodexHome();

describe("choosing the host", () => {
  test("with none installed, fails naming every supported host and writes nothing", async () => {
    await expect(init({ adapters: [MISSING, fakeHost("d", false)] })).rejects.toThrow(
      new SetupError("no supported host is installed; tmb supports Host C (c) and Host D (d). Install one, then run tmb init again."),
    );
    expect(readdirSync(project)).toEqual([]);
    expect(setUpWith).toEqual([]);
  });

  test("with one installed, says which and uses it", async () => {
    await init({ adapters: [MISSING, A] });
    expect(setUpWith).toEqual(["a"]);
    expect(output[0]).toBe("Found Host A, the one supported host installed; setting tmb up for it.");
    expect(Object.keys(settings().host_roles ?? {})[0]).toBe("a");
    // init writes host_roles only: no `host` line.
    expect(readFileSync(path.join(project, ".tmb", "config.toml"), "utf8")).not.toMatch(/^host = /m);
    expect(readFileSync(path.join(project, ".tmb", "config.toml"), "utf8")).toContain('a = "planner"');
  });

  test("a set-up host whose wiring is not where setup puts it is set up again, beside a new host, and keeps its role", async () => {
    await init({ adapters: [A] });
    writeSettings(project, { host_roles: { a: "reviewer" } });
    const moved = { ...A, needsSetup: () => true };
    setUpWith.length = 0;
    output.length = 0;
    await init({ adapters: [moved] });
    expect(output[0]).toBe("Host A is set up here, but not wired where this tmb wires it; setting it up again.");
    expect(setUpWith).toEqual(["a"]);
    output.length = 0;
    await init({ adapters: [moved, B] });
    expect(output[0]).toBe("Host A is set up here, but not wired where this tmb wires it; setting it up again and adding Host B.");
    expect(settings().host_roles).toEqual({ a: "reviewer", b: "planner" });
    output.length = 0;
    await init({ adapters: [{ ...A, needsSetup: () => false }, B] });
    expect(output[0]).toContain("already set up here; nothing to add");
  });

  test("a plain init puts back a Codex hook the user's hooks file lost, and then has nothing to add", async () => {
    const installed = Object.assign(Object.create(codex), { detect: () => ({ installed: true }) }) as HostAdapter;
    await init({ adapters: [installed] });
    const file = path.join(process.env.CODEX_HOME!, "hooks.json");
    const wired = readFileSync(file, "utf8");
    for (const lost of ["{}", JSON.stringify({ hooks: { ...JSON.parse(wired).hooks, PreToolUse: [] } })]) {
      writeFileSync(file, lost);
      output.length = 0;
      await init({ adapters: [installed] });
      expect(output[0]).toBe("Codex is set up here, but not wired where this tmb wires it; setting it up again.");
      expect(Object.keys(JSON.parse(readFileSync(file, "utf8")).hooks).sort()).toEqual(Object.keys(JSON.parse(wired).hooks).sort());
      expect(codex.wiringGaps(project)).toEqual([]);
    }
    output.length = 0;
    await init({ adapters: [installed] });
    expect(output[0]).toContain("already set up here; nothing to add");
  });

  test("with several installed, never asks: sets up each, the stored host first, and names --host", async () => {
    await init({ adapters: [A, B] });
    expect(output[0]).toBe("Several hosts are installed (Host A and Host B); setting tmb up for each. Pass --host to set up one.");
    expect(Object.keys(settings().host_roles ?? {})[0]).toBe("a");
    expect(settings().host_roles).toEqual({ a: "planner", b: "planner" });
    expect(output.filter((line) => line.startsWith("tmb is set up for "))).toEqual(["tmb is set up for Host A. Next:", "tmb is set up for Host B. Next:"]);
  });

  test("on a set-up project, adds only the hosts not yet wired and keeps the stored settings", async () => {
    await init({ adapters: [A, MISSING] });
    writeSettings(project, { host_roles: { a: "reviewer" } });
    const before = settings();
    setUpWith.length = 0;
    output.length = 0;
    await init({ adapters: [A, B], flags: { role: "planner" } });
    expect(setUpWith).toEqual(["b"]);
    expect(output[0]).toBe("Host A is already set up here; adding Host B.");
    expect(output.filter((line) => line.startsWith("tmb is set up for "))).toEqual(["tmb is set up for Host B. Next:"]);
    expect(settings()).toEqual({ ...before, host_roles: { a: "reviewer", b: "planner" } });
  });

  test("with every installed host already wired, a plain init sets up none and says so in one line", async () => {
    await init({ adapters: [A, B] });
    setUpWith.length = 0;
    output.length = 0;
    const before = settings();
    await init({ adapters: [A, B] });
    expect(setUpWith).toEqual([]);
    expect(output.filter((line) => line.includes("already set up here"))).toEqual(["Host A and Host B are already set up here; nothing to add. Pass --host to set one up again."]);
    expect(output.filter((line) => line.startsWith("tmb is set up for "))).toEqual([]);
    expect(settings()).toEqual(before);
  });

  test("--host sets up the named host even when it is already wired", async () => {
    await init({ adapters: [A, B] });
    setUpWith.length = 0;
    await init({ adapters: [A, B], flags: { host: "b" } });
    expect(setUpWith).toEqual(["b"]);
    expect(settings().host_roles).toEqual({ a: "planner", b: "planner" });
  });

  test("with several installed, the --role names the role of each, and the workspace steps run once", async () => {
    await init({ adapters: [A, B], flags: { role: "reviewer" } });
    expect(settings().host_roles).toEqual({ a: "reviewer", b: "reviewer" });
    expect(output.filter((line) => line.startsWith("This project runs "))).toHaveLength(1);
  });

  test("--host picks the host and refuses one unknown or not installed, before writing anything", async () => {
    await expect(init({ adapters: [A, MISSING], flags: { host: "zz" } })).rejects.toThrow(/unknown host 'zz'; tmb supports Host A \(a\) and Host C \(c\)/);
    await expect(init({ adapters: [A, MISSING], flags: { host: "c" } })).rejects.toThrow("Host C is not installed");
    expect(readdirSync(project)).toEqual([]);
    await init({ adapters: [A, B], flags: { host: "b" } });
    expect(setUpWith).toEqual(["b"]);
  });
});

describe("a host this release does not support yet", () => {
  test("is set up so it can be tried, with a warning first and last", async () => {
    const warning = "Warning: Host B is not supported yet in this release: tmb sets it up so you can try it, but nothing guarantees it works.";
    await init({ adapters: [A, B], flags: { host: "b" }, supportedHostIds: ["a"] });
    expect(output[1]).toBe(warning);
    expect(output.at(-1)).toBe(warning);
    output.length = 0;
    await init({ adapters: [A, B], flags: { host: "a" }, supportedHostIds: ["a"] });
    expect(output.join("\n")).not.toContain("Warning:");
  });

  test("without --host, is never detected, chosen or named: the one supported host installed is found", async () => {
    await init({ adapters: [A, B], supportedHostIds: ["a"] });
    expect(output[0]).toBe("Found Host A, the one supported host installed; setting tmb up for it.");
    expect(setUpWith).toEqual(["a"]);
  });

  test("without --host, with only it installed, stops with the no-supported-host error naming supported hosts only", async () => {
    await expect(init({ adapters: [MISSING, B], supportedHostIds: ["c"] })).rejects.toThrow(
      new SetupError("no supported host is installed; tmb supports Host C (c). Install one, then run tmb init again."),
    );
    expect(setUpWith).toEqual([]);
  });

  test("without --host, a stored host that is not supported is not chosen", async () => {
    await init({ adapters: [A, B], flags: { host: "b" }, supportedHostIds: ["a"] });
    output.length = 0;
    await init({ adapters: [A, B], supportedHostIds: ["a"] });
    expect(output[0]).toBe("Found Host A, the one supported host installed; setting tmb up for it.");
    expect(setUpWith).toEqual(["b", "a"]);
  });

  test("in this release, Claude Code, Codex and Antigravity are supported", () => {
    expect(SUPPORTED_HOST_IDS).toEqual(["claude-code", "codex", "antigravity"]);
  });
});

describe("this release's supported hosts", () => {
  const CLAUDE_CODE = fakeHost("claude-code", true);
  const CODEX = fakeHost("codex", true);
  const CODEX_MISSING = fakeHost("codex", false);
  const release = () => [...SUPPORTED_HOST_IDS];

  test("--host codex sets Codex up with no not-supported warning", async () => {
    await init({ adapters: [CLAUDE_CODE, CODEX], flags: { host: "codex" }, supportedHostIds: release() });
    expect(output.join("\n")).not.toContain("Warning:");
    expect(setUpWith).toEqual(["codex"]);
    expect(Object.keys(settings().host_roles ?? {})[0]).toBe("codex");
  });

  test("with only Claude Code installed, init finds and sets up Claude Code alone, as when it was the one supported host", async () => {
    await init({ adapters: [CLAUDE_CODE, CODEX_MISSING], supportedHostIds: release() });
    const now = [...output];
    expect(now[0]).toBe("Found Host CLAUDE-CODE, the one supported host installed; setting tmb up for it.");
    expect(now.join("\n")).not.toContain("Warning:");
    expect(setUpWith).toEqual(["claude-code"]);
    expect(Object.keys(settings().host_roles ?? {})[0]).toBe("claude-code");
    // The same project initialised again under the old list prints the same lines.
    output.length = 0;
    await init({ adapters: [CLAUDE_CODE, CODEX_MISSING], supportedHostIds: ["claude-code"] });
    const before = [...output];
    output.length = 0;
    await init({ adapters: [CLAUDE_CODE, CODEX_MISSING], supportedHostIds: release() });
    expect(output).toEqual(before);
  });

  test("with both installed, init never asks: it sets up each, the stored host first, and names --host", async () => {
    await init({ adapters: [CLAUDE_CODE, CODEX], supportedHostIds: release() });
    expect(output[0]).toBe("Several hosts are installed (Host CLAUDE-CODE and Host CODEX); setting tmb up for each. Pass --host to set up one.");
    expect(setUpWith).toEqual(["claude-code", "codex"]);
    expect(settings().host_roles).toEqual({ "claude-code": "planner", codex: "planner" });
  });

  test("a project wired for Claude Code only gets Codex added, and Claude Code's role is untouched", async () => {
    await init({ adapters: [CLAUDE_CODE, CODEX_MISSING], supportedHostIds: release() });
    writeSettings(project, { host_roles: { "claude-code": "reviewer" } });
    setUpWith.length = 0;
    output.length = 0;
    await init({ adapters: [CLAUDE_CODE, CODEX], supportedHostIds: release() });
    expect(setUpWith).toEqual(["codex"]);
    expect(output[0]).toBe("Host CLAUDE-CODE is already set up here; adding Host CODEX.");
    expect(Object.keys(settings().host_roles ?? {})[0]).toBe("claude-code");
    expect(settings().host_roles).toEqual({ "claude-code": "reviewer", codex: "planner" });
  });

  test("an installed host that is not supported is neither set up nor named", async () => {
    await init({ adapters: [CLAUDE_CODE, CODEX, fakeHost("ollama", true)], supportedHostIds: release() });
    expect(setUpWith).toEqual(["claude-code", "codex"]);
    expect(output.join("\n")).not.toContain("OLLAMA");
    expect(settings().host_roles).toEqual({ "claude-code": "planner", codex: "planner" });
  });
});

describe("tmb init", () => {
  test("with no terminal, asks nothing, sets only the host and its role, and ends saying how the settings get filled and that no task starts without a review mode", async () => {
    writeFileSync(path.join(project, "go.mod"), "module x\n");
    await init();
    expect(settings()).toEqual({ account: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, issue_remote: null, host_roles: { a: "planner" }, base_branch: null, branching_strategy: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null, types: null, fields: null, required: null });
    expect(output).toContain("Settings in the record:");
    expect(output.slice(-5)).toEqual([
      "tmb is set up for Host A. Next:",
      "  1. Run `host-a` in this folder.",
      "  2. Send `@bro`.",
      "The settings are still empty: base branch and checks; bro applies the ones it recommends. To set them yourself, ask the planner, or edit `.tmb/config.toml`.",
      "No branching strategy is set yet: bro applies the preset it recommends at the first session and tells you which and why; to change it, ask bro or edit `.tmb/config.toml`. No task starts until it is set.",
    ]);
  });

  test("names no onboard command in its closing lines, whatever the program", async () => {
    await init({ program: { name: "tmb-dev", version: "1.0.0-dev.1" } });
    expect(output.slice(-2).join("\n")).not.toContain("onboard");
    expect(output.at(-2)).toEndWith("To set them yourself, ask the planner, or edit `.tmb/config.toml`.");
  });

  test("paints the commands to run when colour is on, and only then", async () => {
    await init({ colour: true });
    const painted = output.slice(-5).join("\n");
    expect(painted).toContain("`\u001b[1m\u001b[36mhost-a\u001b[39m\u001b[22m`");
    expect(painted).toContain("`\u001b[1m\u001b[36m@bro\u001b[39m\u001b[22m`");
    expect(painted).toContain("`\u001b[1m\u001b[36m.tmb/config.toml\u001b[39m\u001b[22m`");
    output.length = 0;
    await init({ colour: false });
    expect(output.join("\n")).not.toContain("\u001b[");
  });

  test("keeps the settings in .tmb/config.toml, and a re-run changes nothing", async () => {
    await init();
    writeSettings(project, { host_roles: { a: "reviewer" }, base_branch: "trunk", branching_strategy: "github-flow", checks: ["make check"] });
    const recorded = auditCount();
    output.length = 0;
    await init();
    expect(settings()).toEqual({ account: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, issue_remote: null, host_roles: { a: "reviewer" }, base_branch: "trunk", branching_strategy: "github-flow", checks: ["make check"], shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null, types: null, fields: null, required: null });
    expect(auditCount()).toBe(recorded);
    expect(output).toContain("No setting changed, so nothing was recorded.");
    expect(output).toContain("Host A is already set up here; nothing to add. Pass --host to set one up again.");
    expect(output.filter((line) => line.startsWith("tmb is set up for "))).toEqual([]);
    expect(output.at(-1)).toBe("To change the settings, ask the planner, or edit `.tmb/config.toml`.");
  });

  test("sets the role --role names, and a reviewer host leaves the settings to the planner's", async () => {
    await init({ flags: { role: "reviewer" } });
    expect(settings().host_roles).toEqual({ a: "reviewer" });
    expect(output.at(-2)).toBe(
      "The settings are still empty: base branch and checks; the planner's host applies the ones it recommends at its first session. To set them yourself, ask the planner, or edit `.tmb/config.toml`.",
    );
    expect(output.at(-1)).toBe(
      "No branching strategy is set yet: the planner applies the preset it recommends at the first session and tells you which and why; to change it, ask the planner or edit `.tmb/config.toml`. No task starts until it is set.",
    );
  });

  test("refuses an unknown role before anything is written", async () => {
    await expect(init({ flags: { role: "boss" } })).rejects.toThrow(new SettingError('a host\'s role must be planner or reviewer, got "boss"'));
    expect(setUpWith).toEqual([]);
    expect(existsSync(path.join(project, ".tmb"))).toBe(false);
  });
});

describe("a repo with no commit (trustmybot/tmb#464)", () => {
  const IDENTITY = { GIT_AUTHOR_NAME: TEST_AUTHOR.name, GIT_AUTHOR_EMAIL: TEST_AUTHOR.email, GIT_COMMITTER_NAME: TEST_AUTHOR.name, GIT_COMMITTER_EMAIL: TEST_AUTHOR.email };
  const head = (dir: string) => spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
  const noCommitLine = (which: string) =>
    `${which} has no commit yet, so work starts after its first commit, which the Human makes, for example \`git commit --allow-empty -m "first commit"\`, or a commit of the files there.`;

  /** Runs init with these variables set in git's environment, and puts the old ones back after. */
  async function initWith(env: Record<string, string | undefined>): Promise<void> {
    const before = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
    const set = (values: Record<string, string | undefined>) => {
      for (const [name, value] of Object.entries(values)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    };
    set(env);
    try {
      await init();
    } finally {
      set(before);
    }
  }

  test("in an empty folder in no repo, runs git init and makes an empty first commit as the Human, so HEAD names a commit", async () => {
    await initWith(IDENTITY);
    expect(head(project)).toMatch(/^[0-9a-f]{40}$/);
    expect(git(project, "log", "--format=%an <%ae>|%s")).toBe(`${TEST_AUTHOR.name} <${TEST_AUTHOR.email}>|first commit`);
    expect(git(project, "show", "--name-only", "--format=", "HEAD")).toBe("");
    expect(output).toContain("This folder was empty, so tmb ran git init and made an empty first commit in it: it is a project of one repo.");
    expect(output.join("\n")).not.toContain("has no commit yet");
  });

  test("in a folder with files in no repo, runs git init, makes no commit, and says the Human makes the first", async () => {
    writeFileSync(path.join(project, "notes.md"), "# notes\n");
    await initWith(IDENTITY);
    expect(existsSync(path.join(project, ".git"))).toBe(true);
    expect(head(project)).toBe("");
    expect(output).toContain("This folder held no git repo, so tmb ran git init in it: it is a project of one repo.");
    expect(output).toContain(noCommitLine("This project's repo"));
  });

  test("in a repo the Human made with no commit, makes none and says the Human makes the first", async () => {
    git(project, "init", "--quiet");
    await initWith(IDENTITY);
    expect(head(project)).toBe("");
    expect(output.join("\n")).not.toContain("git init");
    expect(output).toContain(noCommitLine("This project's repo"));
  });

  test("in a workspace, names the repo with no commit and indexes the one with a commit", async () => {
    const fresh = path.join(project, "fresh");
    const done = path.join(project, "done");
    for (const dir of [fresh, done]) {
      mkdirSync(dir);
      git(dir, "init", "--quiet", "--initial-branch=main");
    }
    writeFileSync(path.join(done, "a.ts"), "export const a = 1;\n");
    git(done, "add", "-A");
    git(done, "commit", "--quiet", "-m", "first");
    await initWith(IDENTITY);
    expect(head(fresh)).toBe("");
    expect(output).toContain(noCommitLine("The repo fresh"));
    expect(output.join("\n")).not.toContain("The repo done has no commit");
    expect(output.some((said) => said.startsWith("Indexed the code graph of done"))).toBe(true);
  });

  test("when the empty first commit fails for want of a git identity, init finishes, says why, and says the Human makes the first commit", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "tmb-no-identity-"));
    try {
      await initWith({
        HOME: home,
        XDG_CONFIG_HOME: home,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: path.join(home, "none"),
        // Without a configured identity, git would otherwise guess one from the machine's names.
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "user.useConfigOnly",
        GIT_CONFIG_VALUE_0: "true",
        GIT_AUTHOR_NAME: undefined,
        GIT_AUTHOR_EMAIL: undefined,
        GIT_COMMITTER_NAME: undefined,
        GIT_COMMITTER_EMAIL: undefined,
        EMAIL: undefined,
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
    expect(head(project)).toBe("");
    const failed = output.find((said) => said.startsWith("This folder was empty, so tmb ran git init in it"));
    expect(failed).toContain("The empty first commit failed (");
    expect(failed).toContain("user.email");
    expect(failed).toEndWith("so the Human makes the first commit.");
    expect(output).toContain(noCommitLine("This project's repo"));
    expect(output.at(-1)).toContain("No task starts until it is set.");
  });
});

describe("tmb init --add-push-gate (trustmybot/tmb#184)", () => {
  const HUSKY = '#!/bin/sh\necho "lint: ok"\n';
  const hookFile = () => path.join(project, ".git", "hooks", "pre-push");

  test("adds tmb's one line first in a pre-push hook another tool owns, and says the gate is on there", async () => {
    await init();
    writeFileSync(hookFile(), HUSKY, { mode: 0o755 });
    output.length = 0;
    await init({ flags: { addPushGate: true } });
    const [shebang, line, ...rest] = readFileSync(hookFile(), "utf8").split("\n");
    expect(shebang).toBe("#!/bin/sh");
    expect(line).toContain("'tmb' 'pre-push' '--project' '.'");
    expect(line).toContain("tmb: added for the push gate");
    expect([shebang, ...rest].join("\n")).toBe(HUSKY);
    expect(output.some((said) => said.startsWith("Added tmb's line first in git's pre-push hook"))).toBe(true);
    expect(output.join("\n")).not.toContain("push gate is off");
    // A second run finds the line there and adds no other.
    output.length = 0;
    await init({ flags: { addPushGate: true } });
    expect(readFileSync(hookFile(), "utf8").split("tmb: added for the push gate").length).toBe(2);
    expect(output.join("\n")).not.toContain("push gate is off");
  });

  test("without it, leaves the hook untouched and says the gate is off, naming init --add-push-gate", async () => {
    await init();
    writeFileSync(hookFile(), HUSKY, { mode: 0o755 });
    output.length = 0;
    await init();
    expect(readFileSync(hookFile(), "utf8")).toBe(HUSKY);
    const off = output.find((said) => said.startsWith("The push gate is off in"));
    expect(off).toContain("`tmb init --add-push-gate`");
    expect(output.join("\n")).not.toContain("onboard");
  });
});

describe("tmb init's command line", () => {
  class Probe extends InitCommand {
    flagsOf(args: string[]): SetupFlags {
      return this.parse(args);
    }
  }
  const command = new Probe({} as Runtime);

  test("its help lists --add-push-gate and --role", () => {
    expect(command.usage()).toContain("tmb init [--host <id>] [--role planner|reviewer] [--add-push-gate]");
    expect(command.usage()).toContain("--add-push-gate adds tmb's one line first in a pre-push hook");
  });

  test("reads --add-push-gate and --role, and refuses a setting init does not take", () => {
    expect(command.flagsOf(["--add-push-gate", "--role", "reviewer"])).toEqual({ host: undefined, role: "reviewer", addPushGate: true });
    expect(command.flagsOf([]).addPushGate).toBeUndefined();
    expect(() => command.flagsOf(["--review-mode", "agile"])).toThrow();
  });
});

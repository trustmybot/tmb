// tmb init with fake host adapters: choosing the host, an unsupported host, and what init sets.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SetupError, type SetupFlags } from "../../../src/cli/commands/setup.ts";
import { InitCommand } from "../../../src/cli/commands/init.ts";
import type { DoctorEnv, Runtime } from "../../../src/cli/program/index.ts";
import { writeSettings } from "../../lib/config.ts";
import { fakeEnv } from "../../lib/feedback.ts";
import { git } from "../../lib/git.ts";
import { existingRecord } from "../../lib/record.ts";
import { TEST_AUTHOR, WRITTEN_DEFAULTS } from "../../lib/values.ts";
import { A, auditCount, B, fakeHost, init, MISSING, output, project, screen, settings, setUpEachTest, setUpWith, withoutGitIdentity } from "./setup-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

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
});

describe("this release's supported hosts", () => {
  const CLAUDE_CODE = fakeHost("claude-code", true);
  const CODEX = fakeHost("codex", true);
  const CODEX_MISSING = fakeHost("codex", false);
  /** SUPPORTED_HOST_IDS, which the Codex adapter's test holds to this list. */
  const release = () => ["claude-code", "codex", "antigravity"];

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
  test("with no terminal, asks nothing, sets only the host and its role, and ends saying how the settings get filled", async () => {
    writeFileSync(path.join(project, "go.mod"), "module x\n");
    await init();
    expect(settings()).toEqual({ account: null, wake_from: [], pr_merger: "human", pr_tests: null, dashboard: WRITTEN_DEFAULTS.dashboard, tmb_files: "private", role_hosts: {}, issue_remote: null, attribution: true, host_roles: { a: "planner" }, base_branch: null, checks: null, shared_folders: null, graph_resolution: "type-based", repos: null, sync: null, role_models: null, quota_balancer: null, labels: null, types: null, fields: null, required: null });
    expect(output).toContain("Settings in the record:");
    expect(output.slice(-4)).toEqual([
      "tmb is set up for Host A. Next:",
      "  1. Run `host-a` in this folder.",
      "  2. Send `@bro`.",
      "The settings are still empty: base branch and checks; bro applies the ones it recommends. To set them yourself, ask the planner, or edit `.tmb/config.toml`.",
    ]);
  });

  test("names no onboard command in its closing lines, whatever the program", async () => {
    await init({ program: { name: "tmb-dev", version: "1.0.0-dev.1" } });
    expect(output.slice(-2).join("\n")).not.toContain("onboard");
    expect(output.at(-1)).toEndWith("To set them yourself, ask the planner, or edit `.tmb/config.toml`.");
  });

  test("paints the heading and the commands to run when colour is on, and only then", async () => {
    await init({ colour: true });
    const painted = screen.join("\n");
    expect(painted).toContain("\u001b[1m\u001b[32mStart here\u001b[39m\u001b[22m");
    expect(painted).toContain("`\u001b[1m\u001b[36mhost-a\u001b[39m\u001b[22m`");
    expect(painted).toContain("`\u001b[1m\u001b[36m@bro\u001b[39m\u001b[22m`");
    // The log is plain whatever the screen takes.
    expect(output.join("\n")).not.toContain("\u001b[");
    screen.length = 0;
    await init({ colour: false });
    expect(screen.join("\n")).not.toContain("\u001b[");
  });

  test("keeps the settings in .tmb/config.toml, and a re-run changes nothing", async () => {
    await init();
    writeSettings(project, { host_roles: { a: "reviewer" }, base_branch: "trunk", checks: ["make check"] });
    const recorded = auditCount();
    output.length = 0;
    await init();
    expect(settings()).toEqual({ account: null, wake_from: [], pr_merger: "human", pr_tests: null, dashboard: WRITTEN_DEFAULTS.dashboard, tmb_files: "private", role_hosts: {}, issue_remote: null, attribution: true, host_roles: { a: "reviewer" }, base_branch: "trunk", checks: ["make check"], shared_folders: null, graph_resolution: "type-based", repos: null, sync: null, role_models: null, quota_balancer: null, labels: null, types: null, fields: null, required: null });
    expect(readFileSync(path.join(project, ".tmb", "config.toml"), "utf8")).not.toContain("quota_balancer");
    expect(auditCount()).toBe(recorded);
    expect(output).toContain("No setting changed, so nothing was recorded.");
    expect(output).toContain("Host A is already set up here; nothing to add. Pass --host to set one up again.");
    expect(output.filter((line) => line.startsWith("tmb is set up for "))).toEqual([]);
    expect(output.at(-1)).toBe("To change the settings, ask the planner, or edit `.tmb/config.toml`.");
  });

  test("in a new project, writes a line for every setting except the unset quota_balancer", async () => {
    await init();
    const text = readFileSync(path.join(project, ".tmb", "config.toml"), "utf8");
    const { quota_balancer, ...otherSettings } = settings();
    expect(quota_balancer).toBeNull();
    expect(text).not.toContain("quota_balancer");
    for (const name of Object.keys(otherSettings)) expect(text).toMatch(new RegExp(`^(?:# )?\\[?${name}(?:[.\\]]| = )`, "m"));
    expect(text).toContain('\npr_merger = "human" # human | planner\n# base_branch = "" # not set: a branch name\n');
  });

  test("adds the lines an older config.toml lacks, changes no value and records nothing; the next run leaves the file alone", async () => {
    await init();
    const file = path.join(project, ".tmb", "config.toml");
    writeFileSync(file, 'base_branch = "trunk"\npr_merger = "planner"\nhost_roles.a = "planner"\nsync.preset = "ignore"\n\n[dashboard]\nfont = "geist"\n');
    const before = settings();
    const recorded = auditCount();
    const completed = "Wrote `.tmb/config.toml` with a line for every setting; no value changed.";
    output.length = 0;
    screen.length = 0;
    await init();
    expect(settings()).toEqual({ ...before, ...WRITTEN_DEFAULTS, pr_merger: "planner", dashboard: { ...WRITTEN_DEFAULTS.dashboard, font: "geist" } });
    expect(auditCount()).toBe(recorded);
    expect(output).toContain(completed);
    expect(screen).not.toContain(completed);
    const text = readFileSync(file, "utf8");
    expect(text).toContain("\n# checks = [] # not set: commands run at each task's close\n");
    const { mtimeMs, ino } = statSync(file);
    output.length = 0;
    await init();
    expect(readFileSync(file, "utf8")).toBe(text);
    expect(statSync(file)).toMatchObject({ mtimeMs, ino });
    expect(output).not.toContain(completed);
  });

  test.each([["a file that lacks no line", true], ["a file that lacks lines", false]])("removes the retired keys from %s and names them in one line; the next run leaves the file alone", async (_what, whole) => {
    await init();
    const file = path.join(project, ".tmb", "config.toml");
    const clean = readFileSync(file, "utf8");
    const old = (text: string) => `issue_sync = "all"\nreview_mode = "agile"\n${text}\n[role_models.a]\ncurator = { model = "old-value" }\n\n[repos.web]\nbase_branch = "main"\nbranching_strategy = "old-value"\n`;
    writeFileSync(file, old(whole ? clean : 'base_branch = "trunk"\nhost_roles.a = "planner"\n'));
    const before = settings();
    const recorded = auditCount();
    output.length = 0;
    await init();
    const line = "Removed from `.tmb/config.toml` what tmb no longer uses: issue_sync, repos.web.branching_strategy, review_mode, role_models.a.curator.";
    expect(output.filter((said) => said.startsWith("Removed from `.tmb/config.toml`"))).toEqual([line]);
    expect(screen.filter((said) => said.startsWith("Removed from"))).toEqual([line]);
    expect([...output, ...screen].join("\n")).not.toContain("old-value");
    const text = readFileSync(file, "utf8");
    expect(text).not.toMatch(/issue_sync|review_mode|branching_strategy|curator|old-value/);
    expect(settings()).toEqual({ ...before, ...(whole ? {} : WRITTEN_DEFAULTS), role_models: { a: {} } });
    expect(auditCount()).toBe(recorded);
    output.length = 0;
    screen.length = 0;
    await init();
    expect(readFileSync(file, "utf8")).toBe(text);
    expect([...output, ...screen].join("\n")).not.toContain("Removed from");
  });

  test("sets the role --role names, and a reviewer host leaves the settings to the planner's", async () => {
    await init({ flags: { role: "reviewer" } });
    expect(settings().host_roles).toEqual({ a: "reviewer" });
    expect(output.at(-1)).toBe(
      "The settings are still empty: base branch and checks; the planner's host applies the ones it recommends at its first session. To set them yourself, ask the planner, or edit `.tmb/config.toml`.",
    );
  });

  test("refuses an unknown role before anything is written", async () => {
    await expect(init({ flags: { role: "boss" } })).rejects.toThrow(new Error('a host\'s role must be planner or reviewer, got "boss"'));
    expect(setUpWith).toEqual([]);
    expect(existsSync(path.join(project, ".tmb"))).toBe(false);
  });
});

describe("a repo with no commit (trustmybot/tmb#464)", () => {
  const head = (dir: string) => spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
  const noCommitLine = (which: string) =>
    `${which} has no commit yet, so work starts after its first commit, which the user makes, for example \`git commit --allow-empty -m "first commit"\`, or a commit of the files there.`;

  test("in an empty folder in no repo, runs git init and makes an empty first commit as the Human, so HEAD names a commit", async () => {
    await init();
    expect(head(project)).toMatch(/^[0-9a-f]{40}$/);
    expect(git(project, "log", "--format=%an <%ae>|%s")).toBe(`${TEST_AUTHOR.name} <${TEST_AUTHOR.email}>|first commit`);
    expect(git(project, "show", "--name-only", "--format=", "HEAD")).toBe("");
    expect(output).toContain("This folder was empty, so tmb ran git init and made an empty first commit in it: it is a project of one repo.");
    expect(output.join("\n")).not.toContain("has no commit yet");
  });

  test("in a folder with files in no repo, runs git init, makes no commit, and says the Human makes the first", async () => {
    writeFileSync(path.join(project, "notes.md"), "# notes\n");
    await init();
    expect(existsSync(path.join(project, ".git"))).toBe(true);
    expect(head(project)).toBe("");
    expect(output).toContain("This folder held no git repo, so tmb ran git init in it: it is a project of one repo.");
    expect(output).toContain(noCommitLine("This project's repo"));
  });

  test("in a repo the Human made with no commit, makes none and says the Human makes the first", async () => {
    git(project, "init", "--quiet");
    await init();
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
    await init();
    expect(head(fresh)).toBe("");
    expect(output).toContain(noCommitLine("The repo fresh"));
    expect(output.join("\n")).not.toContain("The repo done has no commit");
    expect(output.some((said) => said.startsWith("Indexed the code graph of done"))).toBe(true);
  });

  test("when the empty first commit fails for want of a git identity, init finishes, says why, and says the Human makes the first commit", async () => {
    withoutGitIdentity();
    await init();
    expect(head(project)).toBe("");
    const failed = output.find((said) => said.startsWith("This folder was empty, so tmb ran git init in it"));
    expect(failed).toContain("The empty first commit failed (");
    expect(failed).toContain("user.email");
    expect(failed).toEndWith("so the user makes the first commit.");
    expect(output).toContain(noCommitLine("This project's repo"));
    expect(output.at(-1)).toContain("The settings are still empty:");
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

describe("doctor's quick checks at the end of init", () => {
  const AT = "2026-11-20T10:00:00.000Z";
  const doctor = (overrides: Partial<DoctorEnv> = {}): DoctorEnv => ({
    program: { name: "tmb", channel: "stable" },
    version: "1.2.0",
    installed: null,
    stateDir: path.join(project, ".state"),
    tmbCommand: ["tmb"],
    adapters: [A],
    copiesPrices: false,
    cwd: project,
    path: "",
    platform: process.platform,
    isRunning: () => false,
    versionOf: () => null,
    gh: () => ({ installed: true, signedIn: true }),
    now: () => new Date(AT),
    ...overrides,
  });
  const kept = () => {
    const opened = existingRecord(project);
    try {
      return opened.store.startChecks.state().found;
    } finally {
      opened.close();
    }
  };
  const findings = () => screen.filter((line) => /^ {2}[!✗] /.test(line));

  test("shows each warning and error in one line with its fix, and keeps the count", async () => {
    await init({ doctor: doctor() });
    expect(findings()).toEqual(["  ! program tie: no tmb program is wired in this project. Fix: `tmb init`"]);
    expect(screen).toContain("1 thing needs a look:");
    expect(kept()).toEqual({ at: AT, things: 1 });
  });

  test("says nothing of settings still empty and counts none of them, and still names an unknown key", async () => {
    const wired = doctor({ adapters: [{ ...A, wiredCommand: () => ["tmb"] }] });
    await init({ doctor: wired });
    expect(settings()).toMatchObject({ base_branch: null, checks: null });
    expect(screen.join("\n")).not.toMatch(/needs? a look|not set yet/);
    expect(kept()).toEqual({ at: AT, things: 0 });
    const config = path.join(project, ".tmb", "config.toml");
    writeFileSync(config, `nope = 1\n${readFileSync(config, "utf8")}`);
    await expect(init({ doctor: wired })).rejects.toThrow('unknown setting "nope"');
  });

  test("a check that throws is one of the lines, and quick checks that cannot run show none; neither fails init", async () => {
    await init();
    screen.length = 0;
    const throwing = { ...A, wiringGaps: () => { throw new Error("boom"); } };
    expect(await init({ doctor: doctor({ adapters: [throwing] }) })).toEqual({ conflicts: [] });
    expect(findings().some((line) => line.includes("the check itself failed: boom"))).toBe(true);
    screen.length = 0;
    const unreadable = doctor();
    Object.defineProperty(unreadable, "cwd", { get: () => { throw new Error("boom"); } });
    expect(await init({ doctor: unreadable })).toEqual({ conflicts: [] });
    expect(findings()).toEqual([]);
    expect(screen.at(-1)).toStartWith("Log: ");
  });
});

describe("the feedback program in init's output", () => {
  test("is one line of the screen and the log at each run while it is on, with what a report holds once on a terminal, and nothing while it is off", async () => {
    const stateDir = mkdtempSync(path.join(tmpdir(), "tmb-init-feedback-"));
    try {
      const feedback = fakeEnv({ stateDir });
      await init();
      const without = [...screen];
      const LINE = "The feedback program is on for tmb-dev: a bug report about tmb goes out only on your yes. `tmb-dev feedback off` turns the program off.";
      const shown = async (options: Parameters<typeof init>[0]) => {
        screen.length = 0;
        output.length = 0;
        await init(options);
        return [...screen];
      };
      const withLines = (...lines: string[]) => [...without.slice(0, -1), ...lines, without.at(-1)!];
      expect(await shown({ feedback })).toEqual(withLines(LINE));
      expect(output).toContain(LINE);
      expect(await shown({ feedback, attended: true })).toEqual(withLines(LINE, expect.stringContaining("It never holds source code") as unknown as string));
      expect(await shown({ feedback, attended: true })).toEqual(withLines(LINE));
      expect(await shown({ feedback: fakeEnv({ stateDir, env: { TMB_NO_FEEDBACK: "1" } }), attended: true })).toEqual(without);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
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

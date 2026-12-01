// tmb init and tmb onboard with fake host adapters: choosing the host, an unsupported host, and what each command sets.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SUPPORTED_HOST_IDS } from "../../../src/adapters/index.ts";
import { SettingError } from "../../../src/engine/index.ts";
import { SetupError, type SetupFlags } from "../../../src/cli/commands/setup.ts";
import { InitCommand } from "../../../src/cli/commands/init.ts";
import type { Runtime } from "../../../src/cli/program/index.ts";
import { writeSettings } from "../../lib/config.ts";
import { A, auditCount, B, chosenVia, fakeHost, init, MISSING, onboard, output, project, scripted, settings, setUpEachTest, setUpWith } from "./setup-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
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
    expect(settings().host).toBe("a");
  });

  test("with several installed, never asks: takes the stored host, else the first, and names --host", async () => {
    const ask = scripted(["2"]);
    await init({ adapters: [A, B], ask });
    expect(output[0]).toBe("Several hosts are installed (Host A and Host B); taking Host A. Pass --host to choose.");
    expect(ask.prompts).not.toContain("Which host should tmb use? [a] ");
    expect(settings().host).toBe("a");
    await init({ adapters: [A, B], flags: { host: "b" } });
    await init({ adapters: [A, B] });
    expect(setUpWith).toEqual(["a", "b", "b"]);
    expect(settings().host).toBe("b");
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

  test("in this release, only Claude Code is supported", () => {
    expect(SUPPORTED_HOST_IDS).toEqual(["claude-code"]);
  });
});

describe("tmb init", () => {
  test("with no terminal, asks nothing, sets only the host and its role, and ends saying how the settings get filled and that no task starts without a review mode", async () => {
    writeFileSync(path.join(project, "go.mod"), "module x\n");
    await init({ flags: { base: "main", reviewMode: "truest", checks: ["x"] } });
    expect(settings()).toEqual({ host: "a", host_roles: { a: "planner" }, base_branch: null, review_mode: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null });
    expect(output).toContain("Settings in the record:");
    expect(output.slice(-5)).toEqual([
      "tmb is set up for Host A. Next:",
      "  1. Run `host-a` in this folder.",
      "  2. Send `@bro`.",
      "The settings are still empty: base branch and checks; bro applies the ones it recommends. To set them yourself, ask the planner, or edit `.tmb/config.toml`.",
      "No review mode is chosen yet: it is your choice, as it decides how many tokens the project uses. To choose it, bro asks you at the first session, or edit `.tmb/config.toml`; no task starts until it is set.",
    ]);
  });

  // trustmybot/tmb#162: init is non-interactive; the review mode is asked at onboarding.
  test("on a terminal too, asks nothing, not even the review mode, and leaves it to onboarding", async () => {
    const ask = scripted(["truest"]);
    await init({ ask });
    expect(ask.prompts).toEqual([]);
    expect(settings()).toEqual({ host: "a", host_roles: { a: "planner" }, base_branch: null, review_mode: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null });
    expect(chosenVia()).toBeNull();
    expect(output.at(-1)).toContain("bro asks you at the first session");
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
    writeSettings(project, { host_roles: { a: "reviewer" }, base_branch: "trunk", review_mode: "truest", checks: ["make check"] });
    const recorded = auditCount();
    output.length = 0;
    await init({ ask: scripted(["agile"]) });
    expect(settings()).toEqual({ host: "a", host_roles: { a: "reviewer" }, base_branch: "trunk", review_mode: "truest", checks: ["make check"], shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null });
    expect(auditCount()).toBe(recorded);
    expect(output).toContain("No setting changed, so nothing was recorded.");
    expect(output.slice(-3)).toEqual(["tmb is set up for Host A. Next:", "  1. Run `host-a` in this folder; it starts as the reviewer.", "To change the settings, ask the planner, or edit `.tmb/config.toml`."]);
  });

  test("sets the role --role names, and a reviewer host leaves the settings to the planner's", async () => {
    await init({ flags: { role: "reviewer" } });
    expect(settings().host_roles).toEqual({ a: "reviewer" });
    expect(output.at(-2)).toBe(
      "The settings are still empty: base branch and checks; the planner's host applies the ones it recommends at its first session. To set them yourself, ask the planner, or edit `.tmb/config.toml`.",
    );
    expect(output.at(-1)).toBe(
      "No review mode is chosen yet: it is your choice, as it decides how many tokens the project uses. To choose it, ask the planner at its first session, or edit `.tmb/config.toml`; no task starts until it is set.",
    );
  });

  test("refuses an unknown role before anything is written", async () => {
    await expect(init({ flags: { role: "boss" } })).rejects.toThrow(new SettingError('a host\'s role must be planner or reviewer, got "boss"'));
    expect(setUpWith).toEqual([]);
    expect(existsSync(path.join(project, ".tmb"))).toBe(false);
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

  test("without it, leaves the hook untouched and says the gate is off, naming init --add-push-gate and no onboard", async () => {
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

describe("tmb onboard", () => {
  test("refuses a project init has not prepared, and writes nothing", async () => {
    await expect(onboard({ flags: { base: "main" } })).rejects.toThrow(new SetupError("tmb is not set up in this project; run tmb init first"));
    expect(readdirSync(project)).toEqual([]);
  });

  test("refuses a host init has not wired", async () => {
    await init();
    await expect(onboard({ adapters: [A, B], flags: { host: "b", role: "reviewer" } })).rejects.toThrow(
      new SetupError("Host B is not set up in this project; run tmb init --host b first"),
    );
  });

  test("changes a setting, and can be run twice", async () => {
    await init();
    const before = auditCount();
    // The base branch typed, Enter for the recommended review mode and for no checks, then input ends.
    await onboard({ ask: scripted(["release", "", ""]) });
    expect(settings()).toEqual({ host: "a", host_roles: { a: "planner" }, base_branch: "release", review_mode: "agile", checks: [], shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null });
    // Three settings; the review mode's change names which way it was chosen.
    expect(auditCount()).toBe(before + 3);
    expect(chosenVia()).toBe("onboard");
    // Enter keeps the stored base branch; the stored One per topic is 1 now and GitHub Flow, which the scan points to, 2, so One per task is 3; a typed check, and Enter to finish the list.
    await onboard({ ask: scripted(["", "3", "make test", ""]) });
    expect(settings()).toEqual({ host: "a", host_roles: { a: "planner" }, base_branch: "release", review_mode: "truest", checks: ["make test"], shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null });
    expect(auditCount()).toBe(before + 5);
  });

  test("sets the role of the host --host names, keeping the others'", async () => {
    await init({ adapters: [A, B], flags: { host: "a" } });
    await init({ adapters: [A, B], flags: { host: "b" } });
    await onboard({ adapters: [A, B], flags: { host: "a", role: "reviewer" } });
    expect(settings().host_roles).toEqual({ a: "reviewer", b: "planner" });
  });
});

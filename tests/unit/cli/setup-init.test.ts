// tmb init and tmb onboard with fake host adapters: choosing the host, an unsupported host, and what each command sets.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SUPPORTED_HOST_IDS } from "../../../src/adapters/index.ts";
import { SettingError } from "../../../src/engine/index.ts";
import { SetupError } from "../../../src/cli/commands/setup.ts";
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
      "The settings are still empty: base branch and checks; bro applies the ones it recommends. To set them yourself, run `tmb onboard`.",
      "No review mode is chosen yet: it is your choice, as it decides how many tokens the project uses. To choose it, bro asks you among its onboarding questions at the first session, or run `tmb onboard`; no task starts until it is set.",
    ]);
  });

  // trustmybot/tmb#162: init is non-interactive; the review mode is asked at onboarding.
  test("on a terminal too, asks nothing, not even the review mode, and leaves it to onboarding", async () => {
    const ask = scripted(["truest"]);
    await init({ ask });
    expect(ask.prompts).toEqual([]);
    expect(settings()).toEqual({ host: "a", host_roles: { a: "planner" }, base_branch: null, review_mode: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null });
    expect(chosenVia()).toBeNull();
    expect(output.at(-1)).toContain("bro asks you among its onboarding questions at the first session");
  });

  test("names the channel's program in the onboard hint", async () => {
    await init({ program: { name: "tmb-dev", version: "1.0.0-dev.1" } });
    expect(output.at(-2)).toEndWith("To set them yourself, run `tmb-dev onboard`.");
    expect(output.at(-1)).toContain("or run `tmb-dev onboard`;");
  });

  test("paints the commands to run when colour is on, and only then", async () => {
    await init({ colour: true });
    const painted = output.slice(-5).join("\n");
    expect(painted).toContain("`\u001b[1m\u001b[36mhost-a\u001b[39m\u001b[22m`");
    expect(painted).toContain("`\u001b[1m\u001b[36m@bro\u001b[39m\u001b[22m`");
    expect(painted).toContain("`\u001b[1m\u001b[36mtmb onboard\u001b[39m\u001b[22m`");
    output.length = 0;
    await init({ colour: false });
    expect(output.join("\n")).not.toContain("\u001b[");
  });

  test("keeps what onboard stored, and a re-run changes nothing", async () => {
    await init();
    await onboard({ flags: { base: "trunk", reviewMode: "truest", checks: ["make check"], role: "reviewer" } });
    expect(chosenVia()).toBe("onboard");
    const recorded = auditCount();
    output.length = 0;
    await init({ ask: scripted(["agile"]) });
    expect(settings()).toEqual({ host: "a", host_roles: { a: "reviewer" }, base_branch: "trunk", review_mode: "truest", checks: ["make check"], shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null });
    expect(auditCount()).toBe(recorded);
    expect(output).toContain("No setting changed, so nothing was recorded.");
    expect(output.slice(-3)).toEqual(["tmb is set up for Host A. Next:", "  1. Run `host-a` in this folder; it starts as the reviewer.", "To change the settings, run `tmb onboard`."]);
  });

  test("sets the role --role names, and a reviewer host leaves the settings to the planner's", async () => {
    await init({ flags: { role: "reviewer" } });
    expect(settings().host_roles).toEqual({ a: "reviewer" });
    expect(output.at(-2)).toBe(
      "The settings are still empty: base branch and checks; the planner's host applies the ones it recommends at its first session. To set them yourself, run `tmb onboard`.",
    );
    expect(output.at(-1)).toBe(
      "No review mode is chosen yet: it is your choice, as it decides how many tokens the project uses. To choose it, run `tmb onboard`; no task starts until it is set.",
    );
  });

  test("refuses an unknown role before anything is written", async () => {
    await expect(init({ flags: { role: "boss" } })).rejects.toThrow(new SettingError('a host\'s role must be planner or reviewer, got "boss"'));
    expect(setUpWith).toEqual([]);
    expect(existsSync(path.join(project, ".tmb"))).toBe(false);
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
    // Enter keeps the stored base branch; the stored mode is 1 now, so truest is 2; a typed check, and Enter to finish the list.
    await onboard({ ask: scripted(["", "2", "make test", ""]) });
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

// Whether Codex trusts and runs tmb's hooks, as the adapter learns it from a stand-in codex, and what it then has the user do; and where it finds
// Codex's program (ADAPTERS.md "Where Codex does not run tmb's hooks").
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isSubagentMeta, sessionStartInputOf } from "../../../../src/adapters/codex/hook.ts";
import { type HookState, HOOKS_LIST_TIMEOUT_MS, START_HOOKS_LIST_TIMEOUT_MS, tmbHookStates, untrustedEvents } from "../../../../src/adapters/codex/hooks-trust.ts";
import { CODEX_POSTS_HOOK, type HookName, isTmbHookCommand, TMB_HOOKS } from "../../../../src/adapters/codex/hooks-json.ts";
import { CodexAdapter, defaultParts } from "../../../../src/adapters/codex/index.ts";
import { APP_PROGRAM, appFolders, codexProgram, typedCommand } from "../../../../src/adapters/codex/program.ts";
import { isolateCodexHome } from "../../../lib/codex-home.ts";
import { type AppServer, type ListedHook, runs, sessionStartHook, tmbHooks, writeCodex } from "../../../lib/app-server-fixtures.ts";

setDefaultTimeout(30_000);
isolateCodexHome();

let dir: string;
const savedPath = process.env.PATH;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-hooks-trust-")));
});

afterEach(() => {
  process.env.PATH = savedPath;
  rmSync(dir, { recursive: true, force: true });
});

const other = { eventName: "sessionStart", command: "echo mine", enabled: true, trustStatus: "trusted" };
const promptHook = { eventName: "userPromptSubmit", command: '"/opt/tmb/bin/tmb" hook --host codex --shared user-prompt-submit', enabled: true, trustStatus: "trusted" };

/** Whether Codex runs the session start hook, by what it says of it. */
async function runsSessionStartHook(program: string, folder: string, timeoutMs?: number): Promise<boolean | null> {
  const states = await tmbHookStates(program, folder, timeoutMs);
  return states === null ? null : states.find(({ event }) => event === "SessionStart")!.runs;
}

describe.skipIf(process.platform === "win32")("whether Codex runs the session start hook", () => {
  test.each<[string, AppServer, boolean | null]>([
    ["trusted", [other, sessionStartHook("trusted")], true],
    ["managed", [sessionStartHook("managed")], true],
    ["untrusted", [other, sessionStartHook("untrusted")], false],
    ["changed since it was trusted", [sessionStartHook("modified")], false],
    ["disabled", [sessionStartHook("trusted", false)], false],
    ["not listed", [other, promptHook], false],
    ["the project's own is untrusted, for which the trusted shared one stays silent", [sessionStartHook("trusted"), sessionStartHook("untrusted", true, false)], false],
    ["the project's own is trusted", [sessionStartHook("untrusted"), sessionStartHook("trusted", true, false)], true],
    ["Codex does not know hooks/list", "unknown-method", null],
    ["Codex fails", "fails", null],
  ])("%s", async (_, server, expected) => {
    const program = path.join(dir, "codex");
    const { starts } = writeCodex(program, server);
    expect(await runsSessionStartHook(program, dir)).toBe(expected);
    expect(starts()).toHaveLength(1);
    await Bun.sleep(50);
    expect(starts().filter(runs)).toEqual([]);
  });

  test("a Codex that hangs is given up at the limit and ended", async () => {
    const program = path.join(dir, "codex");
    const { starts } = writeCodex(program, "hangs");
    const from = Date.now();
    expect(await runsSessionStartHook(program, dir, 700)).toBeNull();
    expect(Date.now() - from).toBeLessThan(3_000);
    expect(starts()).toHaveLength(1);
    await Bun.sleep(50);
    expect(starts().filter(runs)).toEqual([]);
  });

  test("a program that does not start says nothing", async () => {
    expect(await runsSessionStartHook(path.join(dir, "none"), dir)).toBeNull();
  });
});

describe.skipIf(process.platform === "win32")("Codex's program", () => {
  test("is the command on PATH, else the desktop app's copy in the first folder that holds one", () => {
    const [bin, first, second] = [path.join(dir, "bin"), path.join(dir, "first"), path.join(dir, "second")];
    expect(codexProgram(bin, [first, second])).toBeNull();
    writeCodex(path.join(second, APP_PROGRAM), []);
    expect(codexProgram(bin, [first, second])).toBe(path.join(second, APP_PROGRAM));
    writeCodex(path.join(bin, "codex"), []);
    expect(codexProgram(bin, [first, second])).toBe(path.join(bin, "codex"));
  });

  test("is looked for in the machine's and the user's app folders on macOS alone", () => {
    expect(appFolders({ HOME: "/home/me" }, "darwin")).toEqual(["/Applications", path.join("/home/me", "Applications")]);
    expect(appFolders({ HOME: "/home/me" }, "linux")).toEqual([]);
  });

  test("in the app alone is detected and asked for its hooks, once a config wires tmb's server", async () => {
    process.env.PATH = "/usr/bin:/bin";
    const adapter = new CodexAdapter({ ...defaultParts(), appFolders: () => [dir] });
    expect(adapter.detect()).toEqual({ installed: false });
    const { starts } = writeCodex(path.join(dir, APP_PROGRAM), [sessionStartHook("untrusted")]);
    expect(adapter.detect()).toEqual({ installed: true, version: "0.180.0" });
    const project = path.join(dir, "project");
    mkdirSync(project);
    expect(await adapter.hooksNotRun(project)).toBeNull();
    expect(starts()).toEqual([]);
    adapter.parts.userWide.config.put(["/opt/tmb/bin/tmb"]);
    expect(await adapter.hooksNotRun(project)).toBe(
      `run \`'${path.join(dir, APP_PROGRAM)}'\` in the project folder, choose "Trust all and continue", then archive and restore each chat already open, or start a new one; an app restart is not needed.`,
    );
  });

  test("is typed as codex when it is on PATH or nowhere, else as the app's quoted path", () => {
    const [bin, apps] = [path.join(dir, "bin"), path.join(dir, "it's an app")];
    expect(typedCommand(bin, [apps])).toBe("codex");
    const program = path.join(apps, APP_PROGRAM);
    writeCodex(program, []);
    expect(typedCommand(bin, [apps])).toBe(`'${program.replaceAll("'", `'\\''`)}'`);
    writeCodex(path.join(bin, "codex"), []);
    expect(typedCommand(bin, [apps])).toBe("codex");
  });
});

describe.skipIf(process.platform === "win32")("what the user does once init wired Codex", () => {
  /** The steps with a stand-in codex on PATH that answers as `server`. */
  async function start(server: AppServer) {
    process.env.PATH = `${path.join(dir, "bin")}${path.delimiter}/usr/bin:/bin`;
    writeCodex(path.join(dir, "bin", "codex"), server);
    const { ways, said } = await new CodexAdapter().startNow(dir);
    expect(ways).toHaveLength(1);
    return { way: ways[0]!, said };
  }

  test("with every hook trusted, also one turned off, is asked for no hook step", async () => {
    const [first, ...rest] = tmbHooks("trusted");
    const { way, said } = await start([{ ...first!, enabled: false }, ...rest]);
    expect(way.steps).toEqual(["Run `codex` in this folder, or open the folder in the ChatGPT desktop app.", "Trust the folder, if it asks."]);
    expect(said).toBe("Codex says that tmb's hooks are trusted.");
  });

  test.each<[string, AppServer, string]>([
    ["all are untrusted", tmbHooks("untrusted"), "Codex says that these hooks of tmb's are not trusted: SessionStart, UserPromptSubmit, PreToolUse, SubagentStart, SubagentStop, SessionEnd and Stop."],
    ["one that is not the session start's changed", tmbHooks("trusted", { PreToolUse: "modified" }), "Codex says that these hooks of tmb's are not trusted: PreToolUse."],
    ["Codex does not know hooks/list", "unknown-method", "Codex did not say whether tmb's hooks are trusted."],
    ["Codex does not answer in time", "hangs", "Codex did not say whether tmb's hooks are trusted."],
  ])("when %s, trusts them in the command line first", async (_, server, expected) => {
    const { way, said } = await start(server);
    expect(way.steps).toHaveLength(1);
    expect(way.steps[0]).toStartWith('Run `codex` in this folder and choose "Trust all and continue"');
    expect(way.highlightFirst).toBe(true);
    expect(said).toBe(expected);
  });

  test("turns the session start hook on in /hooks when it is trusted and off, as Codex then asks nothing", async () => {
    await start([sessionStartHook("trusted", false)]);
    const adapter = new CodexAdapter();
    adapter.parts.userWide.config.put(["/opt/tmb/bin/tmb"]);
    const remedy = await adapter.hooksNotRun(dir);
    expect(remedy).toContain("turn tmb's hooks on in `/hooks`");
    expect(remedy).not.toContain("Trust all");
  });
});

describe.skipIf(process.platform === "win32")("the hooks Codex skips", () => {
  const TRUST = 'run `codex` in the project folder, choose "Trust all and continue", then archive and restore each chat already open, or start a new one; an app restart is not needed.';
  const wire = () => {
    process.env.PATH = `${path.join(dir, "bin")}${path.delimiter}/usr/bin:/bin`;
    const adapter = new CodexAdapter({ ...defaultParts(), appFolders: () => [] });
    adapter.parts.userWide.register(dir, ["/opt/tmb/bin/tmb"]);
    return adapter;
  };
  const untrusted = (groupPosts: boolean, ...events: string[]) => ({ why: "untrusted", events, groupPosts, fix: TRUST });
  const turnedOff = { why: "turned_off", events: ["UserPromptSubmit"], groupPosts: true, fix: "run `codex` in the project folder, turn tmb's hooks on in `/hooks`, then archive and restore each chat already open, or start a new one; an app restart is not needed." };
  const off = (hooks: ListedHook[], name: HookName) => hooks.map((hook) => (isTmbHookCommand(hook.command, name) ? { ...hook, enabled: false } : hook));
  const distrusted = (name: HookName) => tmbHooks("trusted").map((hook) => (isTmbHookCommand(hook.command, name) ? { ...hook, trustStatus: "untrusted" } : hook));

  test.each<[string, AppServer, object[]]>([
    ["one changed", tmbHooks("trusted", { Stop: "modified" }), [untrusted(false, "Stop")]],
    ["two are untrusted", tmbHooks("trusted", { UserPromptSubmit: "untrusted", Stop: "untrusted" }), [untrusted(true, "UserPromptSubmit", "Stop")]],
    ["the one for group posts alone is untrusted", distrusted(CODEX_POSTS_HOOK), [untrusted(true, "UserPromptSubmit")]],
    ["the other one of the same event alone is untrusted", distrusted("user-prompt-submit"), [untrusted(false, "UserPromptSubmit")]],
    ["all are trusted", tmbHooks("trusted"), []],
    ["all are trusted and one that gives no posts is turned off", off(tmbHooks("trusted"), "stop"), []],
    ["all are trusted and the one for group posts is turned off", off(tmbHooks("trusted"), CODEX_POSTS_HOOK), [turnedOff]],
    ["the one for group posts is turned off and another is untrusted", off(tmbHooks("trusted", { Stop: "untrusted" }), CODEX_POSTS_HOOK), [untrusted(false, "Stop"), turnedOff]],
    ["the one for group posts is turned off and untrusted", off(tmbHooks("trusted", { UserPromptSubmit: "untrusted" }), CODEX_POSTS_HOOK), [untrusted(true, "UserPromptSubmit")]],
    ["Codex fails", "fails", []],
    ["Codex does not know hooks/list", "unknown-method", []],
  ])("when %s", async (_, server, expected) => {
    const { starts } = writeCodex(path.join(dir, "bin", "codex"), server);
    expect(await wire().skippedHooks(dir)).toEqual(expected as never);
    expect(starts()).toHaveLength(1);
  });

  describe("in a hooks file an earlier tmb wrote without the one for group posts", () => {
    /** Takes the hook for group posts out of `file`. */
    const age = (file: string) => {
      const content = JSON.parse(readFileSync(file, "utf8")) as { hooks: Record<string, { hooks: { command: string }[] }[]> };
      content.hooks.UserPromptSubmit = content.hooks.UserPromptSubmit!.filter(({ hooks }) => !isTmbHookCommand(hooks[0]!.command, CODEX_POSTS_HOOK));
      writeFileSync(file, JSON.stringify(content));
      return `${file} does not wire the UserPromptSubmit hook of tmb's`;
    };
    const listed = (shared: boolean, trustStatus = "trusted") => tmbHooks(trustStatus).filter(({ command }) => !isTmbHookCommand(command, CODEX_POSTS_HOOK))
      .map((hook) => (shared ? hook : { ...hook, command: hook.command.replace("--shared ", "") }));

    test("the shared one: the hook that is not there is a gap and not one to trust, and another untrusted one still is", async () => {
      const adapter = wire();
      expect(adapter.groupPostsGap(dir)).toBeNull();
      const gap = age(adapter.parts.userWide.hooks.file);
      expect(adapter.groupPostsGap(dir)).toBe(gap);
      expect(adapter.wiringGaps(dir)).toContain(gap);
      writeCodex(path.join(dir, "bin", "codex"), listed(true));
      expect(await adapter.skippedHooks(dir)).toEqual([]);
      writeCodex(path.join(dir, "bin", "codex"), listed(true, "untrusted"));
      expect(await adapter.skippedHooks(dir)).toMatchObject([{ why: "untrusted", events: expect.arrayContaining(["UserPromptSubmit", "Stop"]) }]);
    });

    test("the project's own, for which the trusted shared one stays silent", async () => {
      const adapter = wire();
      const gap = age(adapter.parts.hooksFile.install(dir, ["/opt/tmb/bin/tmb"]).file);
      writeCodex(path.join(dir, "bin", "codex"), [...tmbHooks("trusted"), ...listed(false)]);
      expect(adapter.groupPostsGap(dir)).toBe(gap);
      expect(await adapter.skippedHooks(dir)).toEqual([]);
      adapter.parts.hooksFile.install(dir, ["/opt/tmb/bin/tmb"]);
      expect(adapter.groupPostsGap(dir)).toBeNull();
    });

    test("is no gap where Codex is not wired, nor when the file cannot be read", () => {
      const adapter = wire();
      const file = adapter.parts.userWide.hooks.file;
      age(file);
      expect(adapter.groupPostsGap(path.join(dir, "other"))).toBeNull();
      writeFileSync(file, "{ not json");
      expect(adapter.groupPostsGap(dir)).toBeNull();
    });
  });

  test("are not told at a chat's start when Codex does not answer, within the start's shorter limit", async () => {
    const { starts } = writeCodex(path.join(dir, "bin", "codex"), "hangs");
    const adapter = wire();
    expect(START_HOOKS_LIST_TIMEOUT_MS).toBe(1_000);
    const from = Date.now();
    expect(await adapter.skippedHooks(dir, true)).toEqual([]);
    expect(Date.now() - from).toBeLessThan(HOOKS_LIST_TIMEOUT_MS);
    await Bun.sleep(50);
    expect(starts().filter(runs)).toEqual([]);
  });

  test("are not told when Codex does not answer, within its limit", async () => {
    const { starts } = writeCodex(path.join(dir, "bin", "codex"), "hangs");
    const adapter = wire();
    const from = Date.now();
    expect(await adapter.skippedHooks(dir)).toEqual([]);
    expect(Date.now() - from).toBeLessThan(HOOKS_LIST_TIMEOUT_MS + 2_000);
    await Bun.sleep(50);
    expect(starts().filter(runs)).toEqual([]);
  });

  test("are asked for in no project that Codex is not wired in, and nowhere without Codex", async () => {
    const { starts } = writeCodex(path.join(dir, "bin", "codex"), tmbHooks("untrusted"));
    const adapter = wire();
    const other = path.join(dir, "other");
    mkdirSync(other);
    expect(await adapter.skippedHooks(other)).toEqual([]);
    expect(starts()).toEqual([]);
    rmSync(path.join(dir, "bin"), { recursive: true });
    expect(await adapter.skippedHooks(dir)).toEqual([]);
  });

  test("name an event of two hooks once, also when one of them is trusted", () => {
    const state = (name: HookState["name"], event: HookState["event"], trusted: boolean): HookState => ({ name, event, trusted, runs: trusted });
    const prompt = (trusted: boolean) => state("user-prompt-submit", "UserPromptSubmit", trusted);
    const second = (trusted: boolean) => state("stop", "UserPromptSubmit", trusted);
    expect(untrustedEvents([prompt(false), state("pre-tool-use", "PreToolUse", false), second(false)])).toEqual(["UserPromptSubmit", "PreToolUse"]);
    expect(untrustedEvents([prompt(true), second(false)])).toEqual(["UserPromptSubmit"]);
    expect(untrustedEvents([prompt(true), second(true)])).toEqual([]);
  });

  test("are told apart by name in what Codex says", async () => {
    const program = path.join(dir, "codex");
    writeCodex(program, tmbHooks("trusted", { Stop: "untrusted" }));
    const states = (await tmbHookStates(program, dir))!;
    expect(new Set(states.map(({ name }) => name)).size).toBe(TMB_HOOKS.length);
    expect(states.filter(({ trusted }) => !trusted).map(({ name }) => name)).toEqual(["stop"]);
  });
});

describe("a tool call's metadata", () => {
  const turn = (thread_source: string) => ({ "x-codex-turn-metadata": { thread_source, model: "gpt-6-luna" } });

  test("tells a subagent, whose session id is the main session's", () => {
    expect(isSubagentMeta({ sessionId: "s", threadId: "t", ...turn("subagent") })).toBe(true);
    expect(isSubagentMeta({ sessionId: "s", threadId: "t" })).toBe(true);
    expect(isSubagentMeta({ sessionId: "s", threadId: "s", ...turn("user") })).toBe(false);
    expect(isSubagentMeta({ sessionId: "s", threadId: "s" })).toBe(false);
    expect(isSubagentMeta({ sessionId: "s" })).toBe(false);
    expect(isSubagentMeta(undefined)).toBe(false);
  });

  test("gives the session start hook's input", () => {
    expect(JSON.parse(sessionStartInputOf({ sessionId: "s", threadId: "s", ...turn("user") }, "/p"))).toEqual({ session_id: "s", cwd: "/p", model: "gpt-6-luna" });
    expect(JSON.parse(sessionStartInputOf(undefined, "/p"))).toEqual({ cwd: "/p" });
  });
});

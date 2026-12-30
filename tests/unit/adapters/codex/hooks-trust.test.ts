// Whether Codex trusts and runs tmb's hooks, as the adapter learns it from a stand-in codex, and what it then has the user do; and where it finds
// Codex's program (ADAPTERS.md "Where Codex does not run tmb's hooks").
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isSubagentMeta, sessionStartInputOf } from "../../../../src/adapters/codex/hook.ts";
import { tmbHookStates } from "../../../../src/adapters/codex/hooks-trust.ts";
import { CodexAdapter, defaultParts } from "../../../../src/adapters/codex/index.ts";
import { APP_PROGRAM, appFolders, codexProgram, typedCommand } from "../../../../src/adapters/codex/program.ts";
import { isolateCodexHome } from "../../../lib/codex-home.ts";
import { type AppServer, runs, sessionStartHook, tmbHooks, writeCodex } from "../../../lib/app-server-fixtures.ts";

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
      `run \`'${path.join(dir, APP_PROGRAM)}'\` in the project folder, choose "Trust all and continue", then start a new session; an app restart is not needed.`,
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

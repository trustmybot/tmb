// Whether Codex runs tmb's session start hook, as the adapter learns it from a stand-in codex; and where it finds
// Codex's program (ADAPTERS.md "Where Codex does not run tmb's hooks").
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isSubagentMeta, sessionStartInputOf } from "../../../../src/adapters/codex/hook.ts";
import { runsSessionStartHook } from "../../../../src/adapters/codex/hooks-trust.ts";
import { CodexAdapter, defaultParts } from "../../../../src/adapters/codex/index.ts";
import { APP_PROGRAM, appFolders, codexProgram } from "../../../../src/adapters/codex/program.ts";
import { isolateCodexHome } from "../../../lib/codex-home.ts";
import { type AppServer, runs, sessionStartHook, writeCodex } from "./app-server-fixtures.ts";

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
    expect(await adapter.hooksNotRun(project)).toContain('Settings > Hooks > User config, choose "Trust all"');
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

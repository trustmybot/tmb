// Claude Code's adapter names the session listener's hooks and lease (ADAPTERS.md "The session
// listener follows the host's session"), and reads the host's session id from a hook's input.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { adapter, LISTENER_LEASE_MS } from "../../../src/adapters/claude-code/index.ts";
import { TMB_HOOKS } from "../../../src/adapters/claude-code/settings.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

describe("Claude Code's session listener part", () => {
  test("SessionStart starts it; UserPromptSubmit, PreToolUse and SubagentStop renew it; SessionEnd stops it", () => {
    expect(adapter.sessionListener).toBeDefined();
    expect(adapter.sessionListener!.start).toEqual(["session-start"]);
    expect(adapter.sessionListener!.renew).toEqual(["user-prompt-submit", "pre-tool-use", "subagent-stop"]);
    expect(adapter.sessionListener!.stop).toEqual(["session-end"]);
  });

  test("its lease is the adapter's 30-minute constant", () => {
    expect(LISTENER_LEASE_MS).toBe(30 * 60_000);
    expect(adapter.sessionListener!.leaseMs).toBe(LISTENER_LEASE_MS);
  });

  test("every hook it names is one tmb wires", () => {
    const wired = TMB_HOOKS.map((hook) => hook.name as string);
    const { start, renew, stop } = adapter.sessionListener!;
    for (const name of [...start, ...renew, ...stop]) expect(wired).toContain(name);
  });
});

describe("the host's session id from a hook's input", () => {
  test("is the input's session_id", () => {
    expect(adapter.sessionId(JSON.stringify({ session_id: "abc-123", cwd: "/tmp" }))).toBe("abc-123");
  });

  test("is null when the input names none, names a blank one, or is no JSON", () => {
    expect(adapter.sessionId(JSON.stringify({ cwd: "/tmp" }))).toBeNull();
    expect(adapter.sessionId(JSON.stringify({ session_id: "  " }))).toBeNull();
    expect(adapter.sessionId("")).toBeNull();
    expect(adapter.sessionId("not json")).toBeNull();
    expect(adapter.sessionId("[1, 2]")).toBeNull();
  });
});

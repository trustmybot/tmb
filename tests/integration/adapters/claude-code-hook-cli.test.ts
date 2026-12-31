// The hook command as Claude Code calls it, run from the command line's entry in a project.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CLI_ENTRY } from "../../lib/paths.ts";
import { openRecord } from "../../lib/record.ts";
import { project, useTempProject } from "../../unit/adapters/claude-code/adapter-fixture.ts";

setDefaultTimeout(30_000);

useTempProject();

describe("cli hook", () => {
  const cli = CLI_ENTRY;

  function runHook(args: string[], input: string) {
    return spawnSync(process.execPath, [cli, "hook", ...args], { input, encoding: "utf8", timeout: 30_000 });
  }

  test("prints the hook output and exits 0", () => {
    const opened = openRecord({}, project);
    opened.store.close();
    const result = runHook(["session-start-role"], JSON.stringify({ cwd: project }));
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).hookSpecificOutput.additionalContext).toStartWith("# You are bro, the planner");
  });

  test("exits 0 with a stderr note on bad input", () => {
    const result = runHook(["session-start"], "{ not json");
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("tmb hook:");
  });

  test.skipIf(process.platform !== "darwin")("a start in the desktop app reads its chat from the home folder, and groups the chat's recorded sessions", () => {
    const { store } = openRecord({}, project);
    try {
      const home = path.join(project, "home");
      const chats = path.join(home, "Library", "Application Support", "Claude", "claude-code-sessions", "account", "workspace");
      mkdirSync(chats, { recursive: true });
      writeFileSync(path.join(chats, "local_1.json"), JSON.stringify({ sessionId: "local_1", cliSessionId: "new", priorCliSessionIds: ["old"] }));
      writeFileSync(path.join(chats, "local_2.json"), JSON.stringify({ sessionId: "local_2", cliSessionId: "past" }));
      const [old, past] = ["old", "past"].map((hostSessionId) => store.openSession({ host: "claude-code", hostSessionId, role: "planner" })) as [string, string];
      const env = { ...process.env, HOME: home, TMB_TEST: "0", CLAUDE_CODE_HOST_SESSION_ID: "local_1" };
      const result = spawnSync(process.execPath, [cli, "hook", "session-start"], { input: JSON.stringify({ cwd: project, session_id: "new", source: "startup" }), encoding: "utf8", timeout: 30_000, env });
      expect(result.status).toBe(0);
      expect(store.conversations.ofSession(old)).toMatchObject({ hostConversationId: "local_1", sessionIds: [old, store.sessionOf("claude-code", "new")!.id] });
      expect(store.conversations.ofSession(past)!.hostConversationId).toBe("local_2");
    } finally {
      store.close();
    }
  });
});

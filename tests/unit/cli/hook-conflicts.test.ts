// trustmybot/tmb#461: while .tmb/init-conflicts.log names files of tmb's the Human edited, the session
// start says so in one line, for the planner to ask the Human; with no log it says nothing of it.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeConflictLog } from "../../../src/adapters/index.ts";
import { HookCommand, type SessionStartSync } from "../../../src/cli/commands/hook.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { openProjectStore } from "../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const savedProjectDir = process.env.CLAUDE_PROJECT_DIR;
let project: string;

/** Settings that wire the role's hook as `tmb init` does, so the role goes out in its own hook and not in the state's text (trustmybot/tmb#558). */
function wireRoleHook(project: string): void {
  mkdirSync(path.join(project, ".claude"), { recursive: true });
  const command = `"${process.execPath}" "/tmb/src/cli/index.ts" hook session-start-role`;
  writeFileSync(path.join(project, ".claude", "settings.local.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command }] }] } }));
}

beforeEach(() => {
  // The host's own variable would name the project this test runs in, not the one under test.
  delete process.env.CLAUDE_PROJECT_DIR;
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-hook-conflicts-")));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  opened.store.close();
  wireRoleHook(project);
});

afterEach(() => {
  if (savedProjectDir === undefined) delete process.env.CLAUDE_PROJECT_DIR;
  else process.env.CLAUDE_PROJECT_DIR = savedProjectDir;
  rmSync(project, { recursive: true, force: true });
});

const noPoll: SessionStartSync = async () => ({ ended: () => true, outcomes: () => [], giveUp: () => false });

/** The session start's state text, as `tmb hook session-start` answers it in this process. */
async function sessionStart(): Promise<string> {
  let out = "";
  const ports = {
    env: process.env,
    stdin: { isTTY: false },
    stdout: { write: (text: string) => ((out += text), true), isTTY: false },
    stderr: { write: () => true, isTTY: false },
    execPath: process.execPath,
    pid: process.pid,
    ppid: process.ppid,
    platform: process.platform,
    cwd: () => project,
    main: Bun.main,
    readStdin: async () => JSON.stringify({ hook_event_name: "SessionStart", source: "startup", cwd: project }),
    once: () => undefined,
    exit: () => undefined,
  } as unknown as ProcessPorts;
  expect(await new HookCommand(new Runtime(ports), noPoll).run(["session-start"])).toBe(0);
  return JSON.parse(out).hookSpecificOutput.additionalContext as string;
}

test("names the conflicted files and the log while the log holds any", async () => {
  writeConflictLog(project, [
    { file: ".claude/agents/worker.md", shipped: true },
    { file: ".claude/skills/old/SKILL.md", shipped: false },
  ]);
  expect(await sessionStart()).toContain(
    "tmb kept files of its own the Human edited: .claude/agents/worker.md and .claude/skills/old/SKILL.md; .tmb/init-conflicts.log says how to settle each: ask the Human which way.",
  );
});

test("says nothing of conflicts with no log", async () => {
  expect(await sessionStart()).not.toContain("init-conflicts.log");
});

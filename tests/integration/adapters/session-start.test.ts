// Drives the tmb CLI as a separate process, the way Claude Code and the Human do.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openProjectStore, UNATTENDED_SECTION } from "../../../src/engine/index.ts";
import { pathWithFakeClaude } from "../../lib/fake-host.ts";
import { asHuman } from "../../lib/as-human.ts";
import { afterStartDone, startChecksOf } from "../../lib/after-start.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { buildGraphsAt } from "../../lib/first-graph.ts";

setDefaultTimeout(30_000);

const ROOT = REPO_ROOT;
const CLI = path.join(ROOT, "src", "cli", "index.ts");

let scratch: string;
// The folder the session-start hook runs in: a temp project with an empty record, never the checkout. A hook run in
// the checkout walks up to any record above it, such as a workspace's, and would open and migrate it.
let away: string;

function makeRecord(project: string): void {
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  opened.store.close();
}

beforeAll(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-integration-")));
  away = path.join(scratch, "away");
  makeRecord(away);
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/**
 * The environment each command runs in: the machine's global git ignore rules, and any unattended mode it runs in, stay out of the project under test.
 * The caller's project and handover stay out too: the hook reads CLAUDE_PROJECT_DIR before the event's cwd, so a run inside a
 * task's close would otherwise open, write to and migrate the real project's record.
 */
function testEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    XDG_CONFIG_HOME: path.join(scratch, "no-xdg"),
    GIT_CONFIG_GLOBAL: path.join(scratch, "no-gitconfig"),
    PATH: pathWithFakeClaude(scratch),
  };
  delete env.TMB_UNATTENDED;
  delete env.CLAUDE_PROJECT_DIR;
  delete env.TMB_HANDED_OVER;
  delete env.TMB_INSTALLED_FILE;
  return env;
}

function run(command: string, args: string[], cwd: string, input?: string, extraEnv: Record<string, string> = {}) {
  const env = testEnv();
  const result = spawnSync(command, args, { cwd, input, encoding: "utf8", timeout: 30_000, env: { ...env, ...extraEnv } });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("tmb hook session-start", () => {
  test.each(["session-start", "session-start-role"])("%s answers a SessionStart event with the planner role and design authority", (hook) => {
    const event = JSON.stringify({ session_id: "integration", hook_event_name: "SessionStart", source: "startup", cwd: away });
    const result = run(process.execPath, [CLI, "hook", hook], away, event);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");

    const output = JSON.parse(result.stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    expect(output.hookSpecificOutput.hookEventName).toBe("SessionStart");
    const context = output.hookSpecificOutput.additionalContext;
    expect(context).toMatch(/^# You are bro\b/m);
    expect(context).toContain("The project's design docs say what the system should be. When code, a spec or a request disagrees, ask the user before changing either.");
  });

  test("ends, its output pipes closed, once it has answered, while the process that follows it still polls", async () => {
    const project = path.join(scratch, "polled");
    makeRecord(project);
    expect(run("git", ["init", "-q"], project).status).toBe(0);
    expect(run("git", ["remote", "add", "origin", "https://github.com/example/project.git"], project).status).toBe(0);
    // A gh that answers no call until the test lets it, so the poll outlives the start; it gives up after a minute.
    const bin = path.join(scratch, "held-gh");
    const [asked, letGo] = [path.join(bin, "asked"), path.join(bin, "let-go")];
    mkdirSync(bin);
    writeFileSync(path.join(bin, "gh"), `#!/bin/sh\n: > "${asked}"\ni=0\nwhile [ ! -e "${letGo}" ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i + 1)); done\nexit 1\n`, { mode: 0o755 });
    const event = JSON.stringify({ session_id: "polled", hook_event_name: "SessionStart", source: "startup", cwd: project });
    try {
      // Returns once the hook has ended and both its pipes are closed, or at run's own limit of 30 s: a held pipe shows as the time, not in the status.
      const began = Date.now();
      const result = run(process.execPath, [CLI, "hook", "session-start"], project, event, { PATH: `${bin}${path.delimiter}${testEnv().PATH}` });
      expect(result.status).toBe(0);
      expect(Date.now() - began).toBeLessThan(30_000);
      expect(JSON.parse(result.stdout).hookSpecificOutput.additionalContext).not.toBe("");
      const limit = Date.now() + 30_000;
      while (!existsSync(asked) && Date.now() < limit) await Bun.sleep(50);
      expect(existsSync(asked)).toBe(true);
      expect(startChecksOf(project)).toMatchObject({ startedAt: expect.any(String), found: null });
    } finally {
      writeFileSync(letGo, "");
    }
    await afterStartDone(project);
  }, 90_000);

  test("starts with the unattended instruction only when TMB_UNATTENDED is 1", async () => {
    // With the role's hook wired, as init does, this text is the project's state alone, short enough that nothing is cut.
    const project = path.join(scratch, "wired");
    makeRecord(project);
    mkdirSync(path.join(project, ".claude"));
    const command = `"${process.execPath}" "${CLI}" hook session-start-role`;
    writeFileSync(path.join(project, ".claude", "settings.local.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command }] }] } }));
    const event = JSON.stringify({ session_id: "integration", hook_event_name: "SessionStart", source: "startup", cwd: project });
    const contextWith = (extraEnv: Record<string, string>) => {
      const result = run(process.execPath, [CLI, "hook", "session-start"], project, event, extraEnv);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      return (JSON.parse(result.stdout) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
    };

    // The first start's process keeps doctor's count, which every later start says: compared from there on, the starts differ in the variable alone.
    contextWith({});
    await afterStartDone(project);
    const attended = contextWith({});
    expect(attended).not.toContain(UNATTENDED_SECTION);
    // No one waits for another planner's message in an unattended run. A run from source has the section on macOS alone.
    const sections = attended.split(/^(?=## )/m);
    const withoutBotob = sections.filter((section) => !section.startsWith("## Writing to another planner\n"));
    expect(sections.length - withoutBotob.length).toBe(process.platform === "darwin" ? 1 : 0);
    expect(contextWith({ TMB_UNATTENDED: "1" })).toBe(`${UNATTENDED_SECTION}\n\n${withoutBotob.join("")}`);
    expect(contextWith({ TMB_UNATTENDED: "0" })).toBe(attended);
    expect(contextWith({ TMB_UNATTENDED: "" })).toBe(attended);
    for (const value of ["true", "yes", " 1", "1 "]) expect(contextWith({ TMB_UNATTENDED: value })).toBe(attended);
    // Ten starts, one after another: on a busy machine they can take longer than one test's usual 30 s.
  }, 90_000);
});

test.each(["claude-code", "codex"])("%s refreshes Planner guidance on a prompt in the same session", async (host) => {
  const project = path.join(scratch, `refresh-${host}`);
  const sessionId = "existing-planner";
  makeRecord(project);
  if (host === "claude-code") {
    const command = `"${process.execPath}" "${CLI}" hook session-start-role`;
    mkdirSync(path.join(project, ".claude"));
    writeFileSync(path.join(project, ".claude", "settings.local.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command }] }] } }));
  }
  const codexHome = path.join(project, "codex-home");
  mkdirSync(codexHome);
  const contextOf = (hook: string, event: string) => {
    const input = JSON.stringify({ session_id: sessionId, hook_event_name: event, cwd: project, source: "startup", prompt: "Continue." });
    const { status, stderr, stdout } = run(process.execPath, [CLI, "hook", hook, "--host", host], project, input, { CODEX_HOME: codexHome });
    expect(status).toBe(0);
    expect(stderr).toBe("");
    return host === "codex" || stdout === "" ? stdout : JSON.parse(stdout).hookSpecificOutput.additionalContext as string;
  };
  if (host === "claude-code") expect(contextOf("session-start-role", "SessionStart")).toContain("the planner");
  expect(contextOf("session-start", "SessionStart")).toContain("## On this host");
  await afterStartDone(project);
  expect(contextOf("user-prompt-submit", "UserPromptSubmit")).toBe("");

  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    const id = opened.store.sessionOf(host, sessionId)!.id;
    const startup = opened.store.sessions.plannerGuidance(id);
    expect(startup?.source).toBe(host === "claude-code" ? "split-start-scheduled" : "session-start");
    opened.store.sessions.markPlannerGuidance(id, "previous-build-digest", startup!.source);
    const turn = contextOf("user-prompt-submit", "UserPromptSubmit");
    expect(turn).toContain("supersedes earlier tmb Planner guidance");
    expect(turn).toContain("the planner");
    expect(turn).not.toContain("Open work in the record");
    expect(contextOf("user-prompt-submit", "UserPromptSubmit")).toBe("");
    expect(opened.store.sessions.plannerGuidance(id)).toMatchObject({ digest: startup?.digest, source: "user-prompt-submit" });
  } finally {
    opened.store.close();
  }
});

describe("tmb init and remove", () => {
  test("add then take away the hook in a git project, keeping other settings", () => {
    const project = mkdtempSync(path.join(scratch, "project-"));
    expect(run("git", ["init", "-q"], project).status).toBe(0);
    const settingsFile = path.join(project, ".claude", "settings.local.json");
    mkdirSync(path.dirname(settingsFile), { recursive: true });
    const otherHook = { matcher: "Bash", hooks: [{ type: "command", command: "echo other" }] };
    const original = { permissions: { allow: ["Bash(ls:*)"] }, hooks: { PreToolUse: [otherHook] } };
    writeFileSync(settingsFile, JSON.stringify(original, null, 2) + "\n");
    const readSettings = () => JSON.parse(readFileSync(settingsFile, "utf8")) as Record<string, any>;

    // From source, init wires Bun running src/cli/index.ts, and remove must recognise that hook.
    const init = run(process.execPath, [CLI, "init"], project);
    expect(init.status).toBe(0);
    // No build of init's outlives the test.
    buildGraphsAt(project, testEnv());
    const afterInit = readSettings();
    expect(afterInit.permissions).toEqual(original.permissions);
    const hookCommand = (name: string) => `"${process.execPath}" "${CLI}" hook ${name}`;
    expect(afterInit.hooks.PreToolUse).toEqual([
      otherHook,
      { matcher: "Agent|Task|mcp__tmb__task_brief|mcp__tmb__task_close|mcp__tmb__feature_brief|mcp__tmb__feature_review|mcp__tmb__change_claim|mcp__tmb__tool_call", hooks: [{ type: "command", command: hookCommand("pre-tool-use") }] },
    ]);
    expect(afterInit.hooks.SessionStart).toEqual([
      { hooks: [{ type: "command", command: hookCommand("session-start-role") }] },
      { hooks: [{ type: "command", command: hookCommand("session-start") }] },
      { hooks: [{ type: "command", command: hookCommand("botob-enroll"), timeout: 5 }] },
    ]);
    expect(afterInit.hooks.PostToolUseFailure).toEqual([{ matcher: "Agent|Task", hooks: [{ type: "command", command: hookCommand("post-tool-use-failure") }] }]);
    expect(afterInit.hooks.SubagentStop).toEqual([{ hooks: [{ type: "command", command: hookCommand("subagent-stop") }] }]);
    expect(afterInit.hooks.UserPromptSubmit).toEqual([
      { hooks: [{ type: "command", command: hookCommand("user-prompt-submit") }] },
      { hooks: [{ type: "command", command: hookCommand("botob-enroll-prompt"), timeout: 5 }] },
      { hooks: [{ type: "command", command: hookCommand("botob-posts"), timeout: 12 }] },
    ]);
    expect(afterInit.hooks.SessionEnd).toEqual([{ hooks: [{ type: "command", command: hookCommand("session-end"), timeout: 10 }] }]);

    const remove = asHuman(process.execPath, [CLI, "remove", path.basename(project)], { cwd: project, env: testEnv() });
    expect(remove.status).toBe(0);
    expect(existsSync(settingsFile)).toBe(true);
    expect(readSettings()).toEqual(original);
  });
});

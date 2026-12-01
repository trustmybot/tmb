// The Claude Code adapter's setup and remove as a whole, and the hook command run from the CLI.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adapter, settingsFile, toolServer } from "../../../../src/adapters/claude-code/index.ts";
import { openProjectStore, plannerRole, projectDbPath, subagentRolesOf } from "../../../../src/engine/index.ts";
import { CLI_ENTRY } from "../../../lib/paths.ts";
import { BINARY, gitInit, project, SOURCE, useTempProject } from "./adapter-fixture.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTempProject();

describe("adapter setup and remove", () => {
  test("setup creates the record, registers and enables the server and adds the hook, idempotently", () => {
    gitInit(project);
    const first = adapter.setup(project, BINARY);
    expect(first.join("\n")).toContain("Created the record at");
    expect(existsSync(projectDbPath(project))).toBe(true);
    expect(readFileSync(path.join(project, ".gitignore"), "utf8")).toBe(".tmb/\n.mcp.json\n.claude/settings.local.json\n");
    const files = [toolServer.path(project), settingsFile.path(project), path.join(project, ".gitignore")];
    const before = files.map((file) => readFileSync(file, "utf8"));

    const second = adapter.setup(project, BINARY);
    expect(second.every((line) => /already|kept/.test(line))).toBe(true);
    expect(files.map((file) => readFileSync(file, "utf8"))).toEqual(before);
  });

  test("setup refuses a record it cannot read and changes nothing else", () => {
    mkdirSync(path.dirname(projectDbPath(project)), { recursive: true });
    writeFileSync(projectDbPath(project), "not a database at all, just some text that is long enough");
    expect(() => adapter.setup(project, BINARY)).toThrow(/cannot set up the record/);
    expect(existsSync(toolServer.path(project))).toBe(false);
    expect(existsSync(settingsFile.path(project))).toBe(false);
  });

  test("a role the project creates gets its agent file; setup keeps it; once deleted, its file goes", () => {
    adapter.setup(project, BINARY);
    const agentFile = path.join(project, ".claude", "agents", "designer.md");
    const opened = openProjectStore(project, { create: false });
    if (!opened.ok) throw opened.error;
    const id = opened.store.createRole({ kind: "agent", role: "planner", host: "claude-code" }, { name: "designer", purpose: "Draws the screens", prompt: "You are the designer." });
    adapter.writeRoles(project, subagentRolesOf(opened.store));
    const written = readFileSync(agentFile, "utf8");
    expect(written).toContain("You are the designer.");
    expect(written).toContain('Pass `role: "designer"` on every call');
    adapter.setup(project, BINARY);
    expect(existsSync(agentFile)).toBe(true);
    opened.store.deleteRole({ kind: "agent", role: "planner", host: "claude-code" }, id);
    adapter.writeRoles(project, subagentRolesOf(opened.store));
    opened.store.close();
    expect(existsSync(agentFile)).toBe(false);
    expect(existsSync(path.join(project, ".claude", "agents", "worker.md"))).toBe(true);
  });

  test("remove undoes setup and keeps the record, saying so", () => {
    adapter.setup(project, SOURCE);
    const lines = adapter.remove(project);
    expect(existsSync(toolServer.path(project))).toBe(false);
    expect(existsSync(path.join(project, ".claude"))).toBe(false);
    expect(existsSync(projectDbPath(project))).toBe(true);
    expect(lines.filter((line) => line.includes("Kept the record"))).toHaveLength(1);
  });
});

describe("cli hook", () => {
  const cli = CLI_ENTRY;

  function runHook(args: string[], input: string) {
    return spawnSync(process.execPath, [cli, "hook", ...args], { input, encoding: "utf8", timeout: 30_000 });
  }

  test("prints the hook output and exits 0", () => {
    const result = runHook(["session-start"], JSON.stringify({ cwd: project }));
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).hookSpecificOutput.additionalContext).toBe(plannerRole);
  });

  test("exits 0 with a stderr note on bad input", () => {
    const result = runHook(["session-start"], "{ not json");
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("tmb hook:");
  });
});

describe("the tool server's host session id (trustmybot/tmb#63)", () => {
  test("is CLAUDE_CODE_SESSION_ID from the server's environment, trimmed", () => {
    expect(adapter.toolServerSessionId({ CLAUDE_CODE_SESSION_ID: "cc-env" })).toBe("cc-env");
    expect(adapter.toolServerSessionId({ CLAUDE_CODE_SESSION_ID: "  cc-env \n" })).toBe("cc-env");
  });

  test("is none when the variable is unset, empty or blank", () => {
    expect(adapter.toolServerSessionId({})).toBeNull();
    expect(adapter.toolServerSessionId({ CLAUDE_CODE_SESSION_ID: undefined })).toBeNull();
    expect(adapter.toolServerSessionId({ CLAUDE_CODE_SESSION_ID: "" })).toBeNull();
    expect(adapter.toolServerSessionId({ CLAUDE_CODE_SESSION_ID: "  " })).toBeNull();
  });
});

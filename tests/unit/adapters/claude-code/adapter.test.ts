// The Claude Code adapter's setup and remove as a whole, and the hook command run from the CLI.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adapter, settingsFile, toolServer } from "../../../../src/adapters/claude-code/index.ts";
import type { SubagentRole } from "../../../../src/engine/index.ts";
import { excludeLines } from "../../../lib/git.ts";
import { privateTmbEntry, userConfigFile } from "../../../lib/fake-host.ts";
import { CLI_ENTRY } from "../../../lib/paths.ts";
import { BINARY, EXE, gitInit, project, SOURCE, useTempProject } from "./adapter-fixture.ts";
import { openRecord } from "../../../lib/record.ts";

/** A made-up role as the engine hands one to an adapter. */
const role = (name: string): SubagentRole => ({ name, description: `Does the ${name}'s work`, prompt: `You are the ${name}.\n`, capabilities: [] });

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTempProject();

describe("the adapter's write markers", () => {
  test("declares the folder Claude Code's sandbox writes as its write marker", () => {
    expect(adapter.writeMarkers).toEqual([".claude/.cc-writes"]);
  });
});

describe("adapter setup and remove", () => {
  test("setup creates the record, registers and enables the server and adds the hook, idempotently", () => {
    gitInit(project);
    const first = adapter.setup(project, BINARY);
    expect(first.join("\n")).toContain("Created the record at");
    expect(existsSync(path.join(project, ".tmb", "trajectory.db"))).toBe(true);
    expect(existsSync(path.join(project, ".gitignore"))).toBe(false);
    expect(excludeLines(project)).toEqual(expect.arrayContaining(["/.tmb/", "/.claude/settings.local.json"]));
    expect(privateTmbEntry(project)).toMatchObject({ command: EXE, args: ["mcp", "--host", "claude-code"] });
    expect(existsSync(toolServer.path(project))).toBe(false);
    const files = [userConfigFile(), settingsFile.path(project), path.join(project, ".git", "info", "exclude")];
    const before = files.map((file) => readFileSync(file, "utf8"));

    const second = adapter.setup(project, BINARY);
    expect(second.every((line) => /already|kept/.test(line))).toBe(true);
    expect(files.map((file) => readFileSync(file, "utf8"))).toEqual(before);
  });

  test("setup refuses a record it cannot read and changes nothing else", () => {
    mkdirSync(path.dirname(path.join(project, ".tmb", "trajectory.db")), { recursive: true });
    writeFileSync(path.join(project, ".tmb", "trajectory.db"), "not a database at all, just some text that is long enough");
    expect(() => adapter.setup(project, BINARY)).toThrow(/cannot set up the record/);
    expect(existsSync(toolServer.path(project))).toBe(false);
    expect(existsSync(settingsFile.path(project))).toBe(false);
  });

  test("a role the project creates gets its agent file; setup keeps it; once the role is gone, its file goes", () => {
    adapter.setup(project, BINARY);
    const agentFile = path.join(project, ".claude", "agents", "designer.md");
    const opened = openRecord({}, project);
    const id = opened.store.createRole({ kind: "agent", role: "planner", host: "claude-code" }, { name: "designer", purpose: "Draws the screens", prompt: "You are the designer." });
    adapter.writeRoles(project, [role("worker"), role("designer")]);
    expect(readFileSync(agentFile, "utf8")).toContain("You are the designer.");
    adapter.setup(project, BINARY);
    expect(existsSync(agentFile)).toBe(true);
    opened.store.deleteRole({ kind: "agent", role: "planner", host: "claude-code" }, id);
    opened.close();
    adapter.writeRoles(project, [role("worker")]);
    expect(existsSync(agentFile)).toBe(false);
    expect(existsSync(path.join(project, ".claude", "agents", "worker.md"))).toBe(true);
  });

  test("remove undoes setup and keeps the record, saying so", () => {
    adapter.setup(project, SOURCE);
    const lines = adapter.remove(project);
    expect(existsSync(toolServer.path(project))).toBe(false);
    expect(existsSync(path.join(project, ".claude"))).toBe(false);
    expect(existsSync(path.join(project, ".tmb", "trajectory.db"))).toBe(true);
    expect(lines.filter((line) => line.includes("Kept the record"))).toHaveLength(1);
  });
});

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

describe("the variables a check must not inherit", () => {
  test("hold CLAUDE_PROJECT_DIR, which names the real project", () => {
    expect(adapter.checkHiddenVariables).toContain("CLAUDE_PROJECT_DIR");
  });
});

describe("tmb's own files (trustmybot/tmb#303)", () => {
  test("none before setup; after it, the agent and skill files and the settings file", () => {
    gitInit(project);
    expect(adapter.ownFiles(project)).toEqual([]);
    adapter.setup(project, BINARY);
    const own = adapter.ownFiles(project);
    expect(own).toContain(".claude/agents/reviewer.md");
    expect(own).toContain(".claude/agents/worker.md");
    expect(own.some((file) => /^\.claude\/skills\/[^/]+\/SKILL\.md$/.test(file))).toBe(true);
    expect(own).not.toContain(".mcp.json");
    expect(own).toContain(".claude/settings.local.json");
    // Each file tmb keeps out of git is one of its own files, or the folder of one, so its exclude lines come from this list.
    const ignored = excludeLines(project).map((line) => line.replace(/^\//, "").replace(/\/$/, ""));
    expect(ignored.filter((line) => line !== ".tmb").every((line) => own.some((file) => file === line || file.startsWith(`${line}/`)))).toBe(true);
    expect(own.every((file) => existsSync(path.join(project, file)))).toBe(true);
  });

  test("a workspace folder's own files name the .mcp.json tmb made there", () => {
    adapter.setup(project, BINARY);
    expect(adapter.ownFiles(project)).toContain(".mcp.json");
  });

  test("a .mcp.json the Human made and an agent file that is not tmb's are not tmb's", () => {
    gitInit(project);
    writeFileSync(path.join(project, ".mcp.json"), JSON.stringify({ mcpServers: {} }));
    mkdirSync(path.join(project, ".claude", "agents"), { recursive: true });
    writeFileSync(path.join(project, ".claude", "agents", "mine.md"), "---\nname: mine\n---\n");
    adapter.setup(project, BINARY);
    const own = adapter.ownFiles(project);
    expect(own).not.toContain(".mcp.json");
    expect(own).not.toContain(".claude/agents/mine.md");
    expect(own).toContain(".claude/agents/worker.md");
  });

  test("after remove, nothing is left of tmb's own", () => {
    gitInit(project);
    adapter.setup(project, BINARY);
    adapter.remove(project);
    expect(adapter.ownFiles(project)).toEqual([]);
  });
});

describe("the session's title (trustmybot/tmb#159)", () => {
  test("Claude Code passes the title the Human gave the session at its start", () => {
    expect(adapter.sessionTitle!(JSON.stringify({ session_id: "x", session_title: "  release prep " }))).toBe("release prep");
    expect(adapter.sessionTitle!(JSON.stringify({ session_id: "x" }))).toBeNull();
    expect(adapter.sessionTitle!("not json")).toBeNull();
  });
});

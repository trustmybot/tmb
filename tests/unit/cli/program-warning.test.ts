// trustmybot/tmb#305: the program a project runs is read from its wiring, never from the record,
// and a command typed with another program runs after one line naming the project's program.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { HOST_ADAPTERS, type HostAdapter } from "../../../src/adapters/index.ts";
import { CommandLine } from "../../../src/cli/dispatch/command-line.ts";
import { otherProgramLine } from "../../../src/cli/dispatch/program-warning.ts";
import type { CommandTable } from "../../../src/cli/dispatch/registry.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { wiredProgram, wiredProgramAt } from "../../../src/cli/updates/wired-program.ts";
import { openProjectStore, PROJECT_DIR_NAME, projectDbPath, readSettings, type Settings, tieProgram, writeSetting } from "../../../src/engine/index.ts";
import { runStep, SCHEMA_STEPS } from "../../../src/engine/record/schema.ts";
import type { Actor } from "../../../src/engine/record/index.ts";
import { git } from "../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const DEV = "/opt/bin/tmb-dev";

let root: string;
let project: string;
const savedEnv = { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR };

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "tmb-wired-"));
  process.env.XDG_CONFIG_HOME = path.join(root, ".no-xdg");
  process.env.GIT_CONFIG_GLOBAL = path.join(root, ".no-gitconfig");
  delete process.env.CLAUDE_PROJECT_DIR;
  project = path.join(root, "p");
  mkdirSync(project);
  git(project, "init", "-q");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

/** A project set up for Claude Code and wired with `command`; the record's newest program row names `recorded`. */
function wiredWith(command: string[] | null, recorded = "tmb"): void {
  if (command !== null) claudeCode.setup(project, command);
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw new Error(opened.error.message);
  try {
    writeSetting(opened.store, HUMAN, "host_roles", { "claude-code": "planner" });
    tieProgram(opened.store, HUMAN, { program: recorded, version: "1.0.0", command: [`/opt/bin/${recorded}`] });
  } finally {
    opened.store.close();
  }
}

function settingsOf(dir: string): Settings {
  const opened = openProjectStore(dir, { create: false });
  if (!opened.ok) throw new Error(opened.error.message);
  try {
    return readSettings(opened.store);
  } finally {
    opened.store.close();
  }
}

describe("the program the wiring names", () => {
  test("Claude Code's wired command is .mcp.json's entry without the tool server words", () => {
    claudeCode.setup(project, ["/usr/bin/bun", "/src/cli/index.ts"]);
    expect(claudeCode.wiredCommand(project)).toEqual(["/usr/bin/bun", "/src/cli/index.ts"]);
  });

  test("no entry, or a file that cannot be read, wires nothing", () => {
    expect(claudeCode.wiredCommand(project)).toBeNull();
    writeFileSync(path.join(project, ".mcp.json"), "{ not json");
    expect(claudeCode.wiredCommand(project)).toBeNull();
    writeFileSync(path.join(project, ".mcp.json"), JSON.stringify({ mcpServers: { tmb: { args: ["mcp"] } } }));
    expect(claudeCode.wiredCommand(project)).toBeNull();
  });

  test("the wiring names the program even when the record's newest row names another", () => {
    wiredWith([DEV], "tmb");
    expect(wiredProgram(project, HOST_ADAPTERS, settingsOf(project))).toEqual({ program: "tmb-dev", command: [DEV] });
    expect(wiredProgramAt(project, HOST_ADAPTERS)).toEqual({ program: "tmb-dev", command: [DEV] });
  });

  test("a first word that is no tmb program, as bun from source, reads as plain tmb", () => {
    wiredWith(["/usr/bin/bun", "/src/cli/index.ts"], "tmb-dev");
    expect(wiredProgramAt(project, HOST_ADAPTERS)?.program).toBe("tmb");
  });

  test("the first host the settings name whose adapter reads a command wins: host, then host_roles", () => {
    const silent = { id: "silent", wiredCommand: () => null } as unknown as HostAdapter;
    const other = { id: "other", wiredCommand: () => ["/opt/bin/tmb-rc"] } as unknown as HostAdapter;
    const settings = { host: "silent", host_roles: { other: "planner" } } as unknown as Settings;
    expect(wiredProgram(project, [silent, other], settings)).toEqual({ program: "tmb-rc", command: ["/opt/bin/tmb-rc"] });
    expect(wiredProgram(project, [silent], settings)).toBeNull();
  });

  test("no wiring, or no record, is null", () => {
    wiredWith(null);
    expect(wiredProgramAt(project, HOST_ADAPTERS)).toBeNull();
    expect(wiredProgramAt(path.join(root, "none"), HOST_ADAPTERS)).toBeNull();
  });

  test("a wired folder with no project folder is null", () => {
    claudeCode.setup(project, [DEV]);
    rmSync(path.join(project, PROJECT_DIR_NAME), { recursive: true, force: true });
    expect(wiredProgramAt(project, HOST_ADAPTERS)).toBeNull();
  });

  test("an unparsable config.toml is null, never a throw", () => {
    wiredWith([DEV]);
    writeFileSync(path.join(project, PROJECT_DIR_NAME, "config.toml"), "host = [not toml");
    expect(wiredProgramAt(project, HOST_ADAPTERS)).toBeNull();
  });

  test("reads config.toml alone: a record this tmb cannot open does not hide the wiring", () => {
    wiredWith([DEV]);
    writeFileSync(projectDbPath(project), "not a database");
    expect(wiredProgramAt(project, HOST_ADAPTERS)).toEqual({ program: "tmb-dev", command: [DEV] });
  });

  test("with no host setting, every adapter is asked in order and the first wired one wins", () => {
    const silent = { id: "silent", wiredCommand: () => null } as unknown as HostAdapter;
    const first = { id: "first", wiredCommand: () => ["/opt/bin/tmb-rc"] } as unknown as HostAdapter;
    const second = { id: "second", wiredCommand: () => [DEV] } as unknown as HostAdapter;
    const none = { host_roles: null } as unknown as Settings;
    expect(wiredProgram(project, [silent, first, second], none)).toEqual({ program: "tmb-rc", command: ["/opt/bin/tmb-rc"] });
    expect(wiredProgram(project, [silent], none)).toBeNull();
    const named = { host_roles: { second: "planner" } } as unknown as Settings;
    expect(wiredProgram(project, [silent, first, second], named)).toEqual({ program: "tmb-dev", command: [DEV] });
  });

  test("a wired project whose settings name no host still reads its wiring", () => {
    claudeCode.setup(project, [DEV]);
    const opened = openProjectStore(project, { create: true });
    if (!opened.ok) throw new Error(opened.error.message);
    opened.store.close();
    expect(wiredProgramAt(project, HOST_ADAPTERS)).toEqual({ program: "tmb-dev", command: [DEV] });
  });
});

describe("one line before a command typed with another program", () => {
  test("names the project's program and what to type", () => {
    expect(otherProgramLine("search", "tmb", "tmb-dev")).toBe("This project runs tmb-dev; you ran tmb. Use `tmb-dev search`, or `tmb init` to move the project to tmb.");
  });

  test("says nothing for the same program, no wiring, or init, remove, mcp, hook, help, version, update and purge", () => {
    expect(otherProgramLine("search", "tmb", "tmb")).toBeNull();
    expect(otherProgramLine("search", "tmb", null)).toBeNull();
    for (const command of ["init", "remove", "mcp", "hook", "help", "version", "update", "purge"]) expect(otherProgramLine(command, "tmb", "tmb-dev")).toBeNull();
  });

  test("pre-push still says the line", () => {
    expect(otherProgramLine("pre-push", "tmb", "tmb-dev")).toBe("This project runs tmb-dev; you ran tmb. Use `tmb-dev pre-push`, or `tmb init` to move the project to tmb.");
  });

  /** Runs `name` from source (plain tmb) in `cwd` through the command line; what it wrote to stderr, and whether the command ran. */
  async function run(name: string, cwd: string, extraEnv: Record<string, string> = {}): Promise<{ stderr: string; ran: boolean; status: number }> {
    let stderr = "";
    const out = { write: () => true, isTTY: false };
    const err = { write: (text: string) => ((stderr += text), true), isTTY: false };
    const ports = { env: { PATH: process.env.PATH, TMB_STATE_DIR: path.join(root, "state"), ...extraEnv }, stdout: out, stderr: err, cwd: () => cwd, main: "/src/main.ts", pid: process.pid, ppid: process.ppid, platform: process.platform, execPath: process.execPath } as unknown as ProcessPorts;
    let ran = false;
    const command = { name, handsOver: false, asksHelp: () => false, run: async () => ((ran = true), 0) };
    const table = { get: (asked: string) => (asked === name ? command : undefined), help: {} } as unknown as CommandTable;
    const status = await new CommandLine(new Runtime(ports), table).run([name]);
    return { stderr, ran, status };
  }

  test("a command in a project wired by another program runs after the line on stderr", async () => {
    wiredWith([DEV]);
    const result = await run("search", project);
    expect(result).toEqual({ stderr: "This project runs tmb-dev; you ran tmb. Use `tmb-dev search`, or `tmb init` to move the project to tmb.\n", ran: true, status: 0 });
  });

  test("tmb-local running in a project wired to tmb says the line (review 01M8QM7JHDQM63ZYTRBVNEPEDR)", async () => {
    wiredWith(["/x/tmb"]);
    const result = await run("search", project, { TMB_UPDATE_FILE: "/x/tmb-local", TMB_NO_UPDATE: "1" });
    expect(result).toEqual({ stderr: "This project runs tmb; you ran tmb-local. Use `tmb search`, or `tmb-local init` to move the project to tmb-local.\n", ran: true, status: 0 });
  });

  test("doctor in a project whose record is at an older schema says the line and leaves the record unupgraded", async () => {
    // The reviewer's probe (review 01M8QENT8DEGKEQ9NPRGG4YSSP): a record one schema step behind, with no config.toml yet.
    claudeCode.setup(project, [DEV]);
    rmSync(path.join(project, PROJECT_DIR_NAME), { recursive: true, force: true });
    mkdirSync(path.join(project, PROJECT_DIR_NAME));
    const older = SCHEMA_STEPS.length - 1;
    const made = new Database(projectDbPath(project), { create: true });
    made.run("PRAGMA journal_mode = WAL");
    for (const step of SCHEMA_STEPS.slice(0, older)) runStep(made, step);
    made.run(`PRAGMA user_version = ${older}`);
    made.close();
    const result = await run("doctor", project);
    expect(result).toEqual({ stderr: "This project runs tmb-dev; you ran tmb. Use `tmb-dev doctor`, or `tmb init` to move the project to tmb.\n", ran: true, status: 0 });
    const read = new Database(projectDbPath(project), { readonly: true });
    try {
      expect((read.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(older);
    } finally {
      read.close();
    }
  });

  test("the wiring's own calls, a project wired by this program, and a folder outside any project print no line", async () => {
    wiredWith([DEV]);
    for (const name of ["mcp", "hook"]) expect(await run(name, project)).toEqual({ stderr: "", ran: true, status: 0 });
    const outside = path.join(root, "outside");
    mkdirSync(outside);
    expect((await run("search", outside)).stderr).toBe("");
    claudeCode.setup(project, ["/usr/bin/bun", "/src/cli/index.ts"]);
    expect((await run("search", project)).stderr).toBe("");
  });
});

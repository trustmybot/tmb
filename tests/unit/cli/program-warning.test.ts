// trustmybot/tmb#305: the program a project runs is read from its wiring, never from the record,
// and a command typed with another program runs after one line naming the project's program.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HostAdapter } from "../../../src/adapters/index.ts";
import { CommandLine } from "../../../src/cli/dispatch/command-line.ts";
import { otherProgramLine } from "../../../src/cli/dispatch/program-warning.ts";
import type { CommandTable } from "../../../src/cli/dispatch/registry.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { wiredProgram, wiredProgramAt } from "../../../src/cli/updates/wired-program.ts";
import type { Settings } from "../../../src/engine/index.ts";
import { git } from "../../lib/git.ts";
import { makeOlderRecord } from "../../lib/older-record.ts";
import { openRecord } from "../../lib/record.ts";
import { wireProject } from "../../lib/wired-project.ts";
import { testHost } from "./doctor-host.ts";

setDefaultTimeout(30_000);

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

/** A made-up host that reads the command `wire` wrote, standing for the project's one host. */
const host = testHost();
/** The folder a project's record and settings are in. */
const tmbDir = () => path.join(project, ".tmb");

/** A project set up for the host and wired with `command`; the record names the host, and its newest program row names `recorded`. */
function wiredWith(command: string[] | null, recorded = "tmb"): void {
  if (command !== null) host.setup(project, command);
  const record = openRecord({ host_roles: { "claude-code": "planner" } }, project);
  try {
    wireProject(record, { program: recorded, version: "1.0.0", command: [`/opt/bin/${recorded}`] });
  } finally {
    record.close();
  }
}

function settingsOf(dir: string): Settings {
  const record = openRecord({}, dir);
  try {
    return record.settings();
  } finally {
    record.close();
  }
}

/** The entry the command line reads its wiring from: the project's .mcp.json, as Claude Code's adapter writes it. */
function wireMcpJson(command: string[]): void {
  const [program, ...args] = command;
  writeFileSync(path.join(project, ".mcp.json"), JSON.stringify({ mcpServers: { tmb: { command: program, args: [...args, "mcp", "--host", "claude-code"] } } }));
}

describe("the program the wiring names", () => {
  test("the wiring names the program even when the record's newest row names another", () => {
    wiredWith([DEV], "tmb");
    expect(wiredProgram(project, [host], settingsOf(project))).toEqual({ program: "tmb-dev", command: [DEV] });
    expect(wiredProgramAt(project, [host])).toEqual({ program: "tmb-dev", command: [DEV] });
  });

  test("a first word that is no tmb program, as bun from source, reads as plain tmb", () => {
    wiredWith(["/usr/bin/bun", "/src/cli/index.ts"], "tmb-dev");
    expect(wiredProgramAt(project, [host])?.program).toBe("tmb");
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
    expect(wiredProgramAt(project, [host])).toBeNull();
    expect(wiredProgramAt(path.join(root, "none"), [host])).toBeNull();
  });

  test("a wired folder with no project folder is null", () => {
    host.setup(project, [DEV]);
    expect(existsSync(tmbDir())).toBe(false);
    expect(wiredProgramAt(project, [host])).toBeNull();
  });

  test("an unparsable config.toml is null, never a throw", () => {
    wiredWith([DEV]);
    writeFileSync(path.join(tmbDir(), "config.toml"), "host = [not toml");
    expect(wiredProgramAt(project, [host])).toBeNull();
  });

  test("reads config.toml alone: a record this tmb cannot open does not hide the wiring", () => {
    wiredWith([DEV]);
    const record = openRecord({}, project);
    record.close();
    writeFileSync(record.path, "not a database");
    expect(wiredProgramAt(project, [host])).toEqual({ program: "tmb-dev", command: [DEV] });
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
    host.setup(project, [DEV]);
    openRecord({}, project).close();
    expect(wiredProgramAt(project, [host])).toEqual({ program: "tmb-dev", command: [DEV] });
  });
});

describe("one line before a command typed with another program", () => {
  test("names the project's program and what to type", () => {
    expect(otherProgramLine("search", "tmb", "tmb-dev")).toBe("This project runs tmb-dev; you ran tmb. Use `tmb-dev search`, or `tmb init` to move the project to tmb.");
  });

  test("says nothing for the same program, no wiring, or init, remove, mcp, hook, after-session-start, help, version, update, purge, code-graph, place-code-graph, look-for-update and the removed graph", () => {
    expect(otherProgramLine("search", "tmb", "tmb")).toBeNull();
    expect(otherProgramLine("search", "tmb", null)).toBeNull();
    for (const command of ["init", "remove", "mcp", "hook", "after-session-start", "help", "version", "update", "purge", "code-graph", "place-code-graph", "look-for-update", "graph"]) expect(otherProgramLine(command, "tmb", "tmb-dev")).toBeNull();
    expect(otherProgramLine("index", "tmb", "tmb-dev")).toContain("Use `tmb-dev index`");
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
    const command = { name, asksHelp: () => false, run: async () => ((ran = true), 0) };
    const table = { get: (asked: string) => (asked === name ? command : undefined), help: {} } as unknown as CommandTable;
    const status = await new CommandLine(new Runtime(ports), table).run([name]);
    return { stderr, ran, status };
  }

  test("a command in a project wired by another program runs after the line on stderr", async () => {
    wireMcpJson([DEV]);
    wiredWith(null);
    const result = await run("search", project);
    expect(result).toEqual({ stderr: "This project runs tmb-dev; you ran tmb. Use `tmb-dev search`, or `tmb init` to move the project to tmb.\n", ran: true, status: 0 });
  });

  test("tmb-local running in a project wired to tmb says the line (review 01M8QM7JHDQM63ZYTRBVNEPEDR)", async () => {
    wireMcpJson(["/x/tmb"]);
    wiredWith(null);
    const result = await run("search", project, { TMB_UPDATE_FILE: "/x/tmb-local", TMB_NO_UPDATE: "1" });
    expect(result).toEqual({ stderr: "This project runs tmb; you ran tmb-local. Use `tmb search`, or `tmb-local init` to move the project to tmb-local.\n", ran: true, status: 0 });
  });

  test("doctor in a project whose record is at an older schema says the line and leaves the record unupgraded", async () => {
    // The reviewer's probe (review 01M8QENT8DEGKEQ9NPRGG4YSSP): a record one schema step behind, with no config.toml yet.
    wireMcpJson([DEV]);
    const older = makeOlderRecord(project);
    const result = await run("doctor", project);
    expect(result).toEqual({ stderr: "This project runs tmb-dev; you ran tmb. Use `tmb-dev doctor`, or `tmb init` to move the project to tmb.\n", ran: true, status: 0 });
    const read = new Database(older.path, { readonly: true });
    try {
      expect((read.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(older.version);
    } finally {
      read.close();
    }
  });

  test("the wiring's own calls, a project wired by this program, and a folder outside any project print no line", async () => {
    wireMcpJson([DEV]);
    wiredWith(null);
    for (const name of ["mcp", "hook"]) expect(await run(name, project)).toEqual({ stderr: "", ran: true, status: 0 });
    const outside = path.join(root, "outside");
    mkdirSync(outside);
    expect((await run("search", outside)).stderr).toBe("");
    wireMcpJson(["/usr/bin/bun", "/src/cli/index.ts"]);
    expect((await run("search", project)).stderr).toBe("");
  });
});

// A role tmb starts on Antigravity, from the project's record to agy's command: the model it names, the permissions
// its one run gets, and what a run that agy ended over a refused action says of it.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adapter } from "../../../../src/adapters/antigravity/index.ts";
import { openRecord, subagentRolesOf, type TestRecord } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HOST = "antigravity";
const PLANNER = { kind: "agent", role: "planner", host: "claude-code" } as const;

let record: TestRecord;
beforeEach(() => {
  record = openRecord({ host_roles: { [HOST]: "planner" } });
});
afterEach(() => record.close());

/** The command for a role of the project, its agent built as `tmb role start` builds it. */
function argvOf(name: string): string[] {
  const role = subagentRolesOf(record.store, HOST).find((each) => each.name === name)!;
  return adapter.roleCommand(role, "start line", record.dir).argv;
}
const flag = (argv: string[], name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const allowed = (argv: string[]) => JSON.parse(flag(argv, "--settings")!) as unknown;

describe("the model of a role's command", () => {
  let previousPath: string | undefined;
  beforeEach(() => {
    const ids = ["gemini-4-neon-medium", "gemini-4-carbon-high", "gemini-helium-xhigh", "gemini-4-hydrogen-high"];
    if (process.platform === "win32") {
      writeFileSync(path.join(record.dir, "agy.cmd"), ["@echo off", 'if not "%~1"=="models" exit /b 9', ...ids.map((id) => `echo ${id}`), ""].join("\r\n"));
    } else {
      writeFileSync(path.join(record.dir, "agy"), `#!/bin/sh\n[ "$1" = models ] || exit 9\nprintf '%s\\n' ${ids.join(" ")}\n`, { mode: 0o755 });
    }
    previousPath = process.env.PATH;
    process.env.PATH = record.dir;
  });
  afterEach(() => {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  });

  test("is gemini-4-neon at medium for the shipped reviewer and worker", () => {
    for (const name of ["reviewer", "worker"]) {
      const argv = argvOf(name);
      expect([flag(argv, "--model"), flag(argv, "--effort")]).toEqual(["gemini-4-neon-medium", "medium"]);
    }
  });

  test("is the project's own id, alias or session model when it set one", () => {
    for (const [model, named] of [["gemini-4-carbon-high", "gemini-4-carbon-high"], ["pro", "gemini-helium-xhigh"], ["flash", "gemini-4-hydrogen-high"], ["session", undefined]] as const) {
      record.set("role_models", { [HOST]: { reviewer: { model } } });
      expect(flag(argvOf("reviewer"), "--model")).toBe(named);
    }
  });

  test("refuses a configured model missing from the installed catalog", () => {
    record.set("role_models", { [HOST]: { reviewer: { model: "gemini-4-neon-low" } } });
    expect(() => argvOf("reviewer")).toThrow(/does not list the model "gemini-4-neon-low" in its model catalog/);
  });
});

describe("the permissions of a role's run", () => {
  test("allow commands and tmb's tools for the shipped roles, which run commands, inline and with no file written", () => {
    const before = readdirSync(record.dir, { recursive: true });
    for (const name of ["reviewer", "worker"]) expect(allowed(argvOf(name))).toEqual({ permissions: { allow: ["command(*)", "mcp(tmb/*)"] } });
    expect(readdirSync(record.dir, { recursive: true })).toEqual(before);
  });

  test("allow tmb's tools alone for a role that runs no commands", () => {
    const role = subagentRolesOf(record.store, HOST).find(({ name }) => name === "reviewer")!;
    const { argv } = adapter.roleCommand({ ...role, capabilities: ["read-files", "edit-files"] } as typeof role, "start line", record.dir);
    expect(allowed(argv)).toEqual({ permissions: { allow: ["mcp(tmb/*)"] } });
  });

  test("allow both for a role the project created, which runs commands", () => {
    record.store.createRole(PLANNER, { name: "counter", purpose: "Counts lines.", prompt: "You count lines." });
    expect(allowed(argvOf("counter"))).toEqual({ permissions: { allow: ["command(*)", "mcp(tmb/*)"] } });
  });
});

// The entry's shape is a third party's report of agy's JSON output, not a recorded stream.
describe("a run agy refused an action in", () => {
  const DENIED = { action: "command", display_name: "RunCommand" };
  const reportOf = (result: object) => {
    const reader = adapter.runReader();
    reader.read(JSON.stringify({ event: "result", result: { status: "SUCCESS", ...result } }));
    return reader.end().report;
  };

  test("fails with the refused actions named when it gave no answer, whether agy lists them or gives one", () => {
    for (const denied_actions of [[DENIED], DENIED]) {
      const { isError, error } = reportOf({ response: "", denied_actions });
      expect(isError).toBe(true);
      expect(error).toContain('agy denied {"action":"command","display_name":"RunCommand"}');
    }
  });

  test("has them in the stop detail of the reviewer's run", () => {
    const { store } = record;
    const reviewer = { kind: "agent", role: "reviewer", host: HOST } as const;
    const id = store.appendRun(reviewer, { role: "reviewer" });
    store.endRun(reviewer, id, { outcome: "stopped", cost: null });
    const reader = adapter.runReader();
    reader.read(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "", denied_actions: [DENIED] } }));
    store.setHostReport(reviewer, id, reader.end(), { exitCode: 0, signal: null, wallMs: 1 }, true);
    expect(store.getRun(id)!.stopDetail).toContain('agy denied {"action":"command"');
  });

  test("keeps agy's own error beside them", () => {
    expect(reportOf({ status: "ERROR", error: "cut off", denied_actions: ["command"] }).error).toBe("cut off; agy denied command and the run gave no answer");
  });

  test("is no failure when it answered, nor is an empty answer with nothing refused", () => {
    expect(reportOf({ response: "Done.", denied_actions: [DENIED] })).toMatchObject({ isError: false, error: null });
    for (const denied_actions of [[], null, undefined]) expect(reportOf({ response: "", denied_actions })).toMatchObject({ isError: false, error: null });
  });
});

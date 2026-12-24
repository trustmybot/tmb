// The hook command as Claude Code calls it, run from the command line's entry in a project.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { CLI_ENTRY } from "../../lib/paths.ts";
import { openRecord } from "../../lib/record.ts";
import { project, useTempProject } from "../../unit/adapters/claude-code/adapter-fixture.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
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
});

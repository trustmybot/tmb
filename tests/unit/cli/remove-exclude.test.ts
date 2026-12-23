// `tmb remove` and `tmb purge` and the `.git/info/exclude` lines init added: remove takes tmb's out and
// keeps the Human's and, while the record stays, the record's; purge takes the record's out with it.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PurgeCommand, RemoveCommand } from "../../../src/cli/commands/index.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { excludeLines, git } from "../../lib/git.ts";
import { setUpRealHost } from "../../lib/real-host.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let project: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-remove-exclude-")));
  git(project, "init", "-q");
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

function runtime(): Runtime {
  const sink = { isTTY: false, write: () => true };
  return new Runtime({ env: {}, stdin: { isTTY: false }, stdout: sink, stderr: sink, cwd: () => project, main: "/src/main.ts", execPath: process.execPath, pid: 1, ppid: 1, platform: process.platform } as unknown as ProcessPorts);
}

describe("tmb remove and tmb purge", () => {
  test("remove takes tmb's exclude lines out and keeps the Human's and the record's, while the record stays", async () => {
    writeFileSync(path.join(project, ".git", "info", "exclude"), "/mine\n");
    setUpRealHost("claude-code", project, [process.execPath, "tmb"]);
    expect(excludeLines(project)).toContain("/.claude/agents/worker.md");

    expect(await new RemoveCommand(runtime()).run([path.basename(project)])).toBe(0);
    expect(excludeLines(project)).toEqual(["/mine", "/.tmb/"]);
    expect(existsSync(path.join(project, ".gitignore"))).toBe(false);
  });

  test("purge also takes the record's line out, and still keeps the Human's", async () => {
    writeFileSync(path.join(project, ".git", "info", "exclude"), "/mine\n");
    setUpRealHost("claude-code", project, [process.execPath, "tmb"]);

    expect(await new PurgeCommand(runtime()).run([path.basename(project)])).toBe(0);
    expect(existsSync(path.join(project, ".tmb"))).toBe(false);
    expect(excludeLines(project)).toEqual(["/mine"]);
  });
});

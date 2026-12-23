// The command line's help, typo tips and colour, run as the Human runs tmb: a separate process
// whose output is piped, so it is not a terminal.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CLI } from "../../lib/tmb-processes.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-cli-help-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const ESC = "\u001b[";

function run(args: string[], extraEnv: Record<string, string> = {}) {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), ...extraEnv };
  if (!("NO_COLOR" in extraEnv)) delete env.NO_COLOR;
  if (!("FORCE_COLOR" in extraEnv)) delete env.FORCE_COLOR;
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd: scratch, env, encoding: "utf8", timeout: 30_000 });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("tmb help", () => {
  test("--help and help print the short grouped help on stdout and exit 0", () => {
    for (const args of [["--help"], ["-h"], ["help"]]) {
      const result = run(args);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toStartWith("Usage: tmb <COMMAND>\n");
      for (const heading of ["Project:", "Work:", "Code:", "Program:"]) expect(result.stdout).toContain(`\n${heading}\n`);
      expect(result.stdout).toContain("\n  update      Look for a newer build\n");
      expect(result.stdout).toContain("Use `tmb help <command>` for details.");
      expect(result.stdout.split("\n").length).toBeLessThan(40);
    }
  });

  test("bare tmb prints the short help on stderr and exits 2", () => {
    const result = run([]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toStartWith("Usage: tmb <COMMAND>\n");
  });

  test("the commands only a host, git or tmb itself calls are hidden, and listed last with --all", () => {
    const short = run(["--help"]).stdout;
    for (const hidden of ["mcp", "hook", "pre-push", "place-code-graph"]) expect(short).not.toContain(`  ${hidden} `);
    expect(short).not.toContain("Called by a host, git or tmb itself:");
    const all = run(["help", "--all"]).stdout;
    expect(all).toContain("\nCalled by a host, git or tmb itself:\n  mcp ");
    expect(all.indexOf("Called by a host, git or tmb itself:")).toBeGreaterThan(all.indexOf("Program:"));
    expect(run(["--help", "--all"]).stdout).toBe(all);
    expect(run(["help", "help"]).stdout.replace(/\s+/g, " ")).toContain("the commands only a host, git or tmb itself calls");
  });

  test("every command answers --help with its own detail", () => {
    for (const command of ["init", "config", "remove", "purge", "role", "issue", "feature", "task", "search", "history", "graph", "index", "tools", "dashboard", "update", "help", "mcp", "hook", "pre-push", "place-code-graph"]) {
      const result = run([command, "--help"]);
      expect(result.status).toBe(0);
      expect(result.stdout).toStartWith(`Usage:\n  tmb ${command}`);
      expect(run(["help", command]).stdout).toBe(result.stdout);
    }
  });

  test("tmb graph's help lists its actions by group, and an action's help drops the group headings", () => {
    const headings = ["Planning:", "Coding:", "Debugging and review:"];
    const full = run(["graph", "--help"]).stdout;
    expect(full).toStartWith("Usage:\n  tmb graph");
    const at = (text: string) => full.split("\n").indexOf(text);
    for (const heading of headings) expect(at(heading)).toBeGreaterThan(-1);
    expect(at("Planning:")).toBeLessThan(at("Coding:"));
    expect(at("Coding:")).toBeLessThan(at("Debugging and review:"));
    for (const action of ["map", "find", "scope", "concepts", "areas", "stats", "impact", "tests-for", "symbol", "edges", "duplicates", "path", "unresolved", "dead"]) {
      const result = run(["graph", action, "--help"]);
      expect(result.status).toBe(0);
      expect(result.stdout).toStartWith(`Usage:\n  tmb graph ${action}`);
      const lines = result.stdout.split("\n");
      for (const heading of headings) expect(lines).not.toContain(heading);
      expect(result.stdout).toContain("Add --json for JSON output.");
    }
  });

  test("a sub-command answers --help with its own lines only", () => {
    const result = run(["task", "brief", "--help"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("  tmb task brief <id>");
    expect(result.stdout).not.toContain("tmb task list");
    expect(run(["help", "task", "brief"]).stdout).toBe(result.stdout);
  });
});

describe("an unknown command", () => {
  test("prints the tip and one usage line on stderr, and exits 2", () => {
    const result = run(["inti"]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("error: unrecognized command 'inti'\n\n  tip: a similar command exists: 'init'\n\nUsage: tmb <COMMAND>\n\nFor more information, try 'tmb --help'.\n");
  });

  test("tmb upgrade is not a command, and its tip names update", () => {
    const result = run(["upgrade"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("error: unrecognized command 'upgrade'");
    expect(result.stderr).toContain("tip: a similar command exists: 'update'");
  });

  test("tmb onboard is no command: it fails as an unknown one, and help lists none", () => {
    const result = run(["onboard", "--yes"]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toStartWith("error: unrecognized command 'onboard'");
    expect(run(["help", "--all"]).stdout).not.toContain("onboard");
    expect(run(["help", "onboard"]).status).toBe(2);
  });

  test("a hidden command is never suggested", () => {
    expect(run(["hok"]).stderr).not.toContain("tip:");
  });

  test("one level down, the tip names that command's action", () => {
    const result = run(["task", "breif"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("tip: a similar command exists: 'brief'");
    expect(result.stderr).toContain("Usage: tmb task <COMMAND>");
    expect(run(["help", "task", "wiave"]).status).toBe(2);
  });

  test("help for an unknown command is the same typo", () => {
    const result = run(["help", "inti"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("tip: a similar command exists: 'init'");
  });

  test("a flag a command does not take is a usage error with exit 2", () => {
    const result = run(["init", "--bogus"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toStartWith("error: ");
    expect(result.stderr).toContain("For more information, try 'tmb init --help'.");
  });
});

describe("colour", () => {
  test("piped output holds no colour codes", () => {
    expect(run(["--help"]).stdout).not.toContain(ESC);
    expect(run(["inti"]).stderr).not.toContain(ESC);
  });

  test("FORCE_COLOR colours a pipe", () => {
    expect(run(["--help"], { FORCE_COLOR: "1" }).stdout).toContain(ESC);
    expect(run(["inti"], { FORCE_COLOR: "1" }).stderr).toContain(`${ESC}1m${ESC}31merror:`);
  });

  test("NO_COLOR holds no colour codes, even with FORCE_COLOR", () => {
    expect(run(["--help"], { NO_COLOR: "1" }).stdout).not.toContain(ESC);
    expect(run(["--help"], { NO_COLOR: "1", FORCE_COLOR: "1" }).stdout).not.toContain(ESC);
    expect(run(["inti"], { NO_COLOR: "1", FORCE_COLOR: "1" }).stderr).not.toContain(ESC);
  });
});

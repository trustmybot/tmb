// The Human's own `.git/info/exclude` lines that read the same as tmb's stay through remove, purge and a
// switch of tmb_files to shared, for each host, and the lines tmb added go.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter as antigravity } from "../../../src/adapters/antigravity/index.ts";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { adapter as codex } from "../../../src/adapters/codex/index.ts";
import type { HostAdapter } from "../../../src/adapters/host-adapter.ts";
import { PurgeCommand, RemoveCommand } from "../../../src/cli/commands/index.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { excludeLines, git, statusLines } from "../../lib/git.ts";

setDefaultTimeout(30_000);

let project: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-exclude-hosts-")));
  git(project, "init", "-q");
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

function runtime(): Runtime {
  const sink = { isTTY: false, write: () => true };
  return new Runtime({ env: {}, stdin: { isTTY: false }, stdout: sink, stderr: sink, cwd: () => project, main: "/src/main.ts", execPath: process.execPath, pid: 1, ppid: 1, platform: process.platform } as unknown as ProcessPorts);
}

const excludeFile = () => path.join(project, ".git", "info", "exclude");
const excludeText = () => readFileSync(excludeFile(), "utf8");
const BINARY = [process.execPath, "tmb"];

const HOSTS: [string, HostAdapter, string[]][] = [
  ["claude-code", claudeCode, ["/.claude/settings.local.json", "/.claude/agents/worker.md"]],
  ["codex", codex, ["/.codex/agents/reviewer.toml", "/.codex/agents/worker.toml"]],
  ["antigravity", antigravity, ["/.agents/mcp_config.json", "/.agents/agents/worker.md"]],
];

describe.skipIf(process.platform === "win32").each(HOSTS)("%s with lines of the Human's that read like tmb's", (_, host, mine) => {
  const user = `# mine\n${mine.join("\n")}\n`;

  test("init leaves git status clean, a second init adds nothing, and remove keeps the Human's lines", async () => {
    writeFileSync(excludeFile(), user);
    host.setup(project, BINARY);
    expect(statusLines(project)).toEqual([]);
    const set = excludeText();
    host.setup(project, BINARY);
    expect(excludeText()).toBe(set);

    expect(await new RemoveCommand(runtime()).run([path.basename(project)])).toBe(0);
    expect(excludeLines(project)).toEqual([...mine, "/.tmb/"]);
    expect(excludeText().startsWith(user)).toBe(true);
  });

  test("purge leaves the file as the Human had it", async () => {
    writeFileSync(excludeFile(), user);
    host.setup(project, BINARY);
    expect(await new PurgeCommand(runtime()).run([path.basename(project)])).toBe(0);
    expect(excludeText()).toBe(user);
  });

  test("a switch to shared keeps the Human's lines and takes tmb's lines for agent and skill files out", () => {
    writeFileSync(excludeFile(), user);
    host.setup(project, BINARY);
    writeFileSync(path.join(project, ".tmb", "config.toml"), 'tmb_files = "shared"\n');
    host.setup(project, BINARY);
    expect(excludeText().startsWith(user)).toBe(true);
    const added = excludeLines(project).slice(mine.length);
    expect(added).toContain("/.tmb/");
    expect(added.filter((line) => /\/(agents|skills)\/(?!.*\.json)/.test(line))).toEqual([]);
  });
});

// The Human's own `.git/info/exclude` lines that read the same as tmb's stay through a switch of tmb_files
// to shared, for each host, and tmb's lines for its agent and skill files go.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter as antigravity } from "../../../src/adapters/antigravity/index.ts";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { adapter as codex } from "../../../src/adapters/codex/index.ts";
import type { HostAdapter } from "../../../src/adapters/host-adapter.ts";
import { isolateCodexHome } from "../../lib/codex-home.ts";
import { excludeLines, git } from "../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
isolateCodexHome();

let project: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-exclude-shared-")));
  git(project, "init", "-q");
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

const BINARY = [process.execPath, "tmb"];
const excludeFile = () => path.join(project, ".git", "info", "exclude");

const HOSTS: [string, HostAdapter, string[]][] = [
  ["claude-code", claudeCode, ["/.claude/settings.local.json", "/.claude/agents/worker.md"]],
  ["codex", codex, ["/.codex/agents/reviewer.toml", "/.codex/agents/worker.toml"]],
  ["antigravity", antigravity, ["/.agents/mcp_config.json", "/.agents/agents/worker.md"]],
];

describe.skipIf(process.platform === "win32").each(HOSTS)("%s with lines of the Human's that read like tmb's", (_, host, mine) => {
  const user = `# mine\n${mine.join("\n")}\n`;

  test("a switch to shared keeps the Human's lines and takes tmb's lines for agent and skill files out", () => {
    writeFileSync(excludeFile(), user);
    host.setup(project, BINARY);
    writeFileSync(path.join(project, ".tmb", "config.toml"), 'tmb_files = "shared"\n');
    host.setup(project, BINARY);
    expect(readFileSync(excludeFile(), "utf8").startsWith(user)).toBe(true);
    const added = excludeLines(project).slice(mine.length);
    expect(added).toContain("/.tmb/");
    expect(added.filter((line) => /\/(agents|skills)\/(?!.*\.json)/.test(line))).toEqual([]);
  });
});

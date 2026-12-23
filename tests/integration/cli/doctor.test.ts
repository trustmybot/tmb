// `tmb doctor` on a project set up as init leaves it, with the real Claude Code adapter, push gate and
// code graph: every check is fine, a file over the parse size limit included.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { HOST_ADAPTERS } from "../../../src/adapters/index.ts";
import { runChecks } from "../../../src/cli/commands/doctor/index.ts";
import { indexProject } from "../../../src/engine/workspace/fresh.ts";
import { installPushGate, openProjectStore, tieProgram, writeSetting } from "../../../src/engine/index.ts";
import { git } from "../../lib/git.ts";
import { gitRepo } from "../../lib/project.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const saved = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
let root: string;

beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-doctor-it-")));
  process.env.CLAUDE_CONFIG_DIR = path.join(root, "claude");
  process.env.XDG_CONFIG_HOME = path.join(root, ".no-xdg");
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test("a healthy machine and project: every check is fine", async () => {
  const project = path.join(root, "project");
  const command = [path.join(root, "bin", "tmb")];
  // Bash has no language tool, so the check is the same on a machine that has none installed.
  const big = "x=1\n".repeat(300_000);
  gitRepo(project, { "a.sh": "a() { echo 1; }\n", "big.sh": big, ".gitignore": ".tmb/\n.claude/\n.mcp.json\n" });
  git(project, "config", "user.name", "T");
  mkdirSync(path.join(root, "state"));
  claudeCode.setup(project, command);
  installPushGate(project, command);
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  const human = { kind: "human" } as const;
  try {
    tieProgram(opened.store, human, { program: "tmb", version: "1.2.0", command });
    writeSetting(opened.store, human, "host_roles", { "claude-code": "planner" });
    writeSetting(opened.store, human, "base_branch", "main");
    writeSetting(opened.store, human, "branching_strategy", "feature-branch");
    writeSetting(opened.store, human, "checks", ["bun test"]);
    await indexProject(project, opened.store, { rebuild: false });
  } finally {
    opened.store.close();
  }
  const findings = runChecks({
    program: { name: "tmb", channel: "stable" },
    version: "1.2.0",
    installed: null,
    stateDir: path.join(root, "state"),
    tmbCommand: command,
    adapters: HOST_ADAPTERS,
    copiesPrices: false,
    cwd: project,
    path: path.join(root, "bin"),
    platform: process.platform,
    isRunning: () => false,
    versionOf: () => null,
    gh: () => ({ installed: true, signedIn: true }),
    now: () => new Date(),
  });
  expect(findings.filter((finding) => finding.status !== "ok")).toEqual([]);
  expect(findings.some((finding) => finding.check === "code graph" && finding.summary.includes("current with main"))).toBe(true);
});

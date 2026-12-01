// trustmybot/tmb#305, review finding 5: a wired project whose settings name no host still finds
// its wiring, so a session start's refresh brings its host files to the running program.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { HOST_ADAPTERS } from "../../../src/adapters/index.ts";
import { refreshProject } from "../../../src/cli/updates/refresh.ts";
import { openProjectStore, readSettings, tiedProgram, tieProgram } from "../../../src/engine/index.ts";
import type { Actor } from "../../../src/engine/record/index.ts";
import { git } from "../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const COMMAND = ["/opt/bin/tmb"];

let root: string;
let project: string;
const savedEnv = { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR };

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "tmb-refresh-no-host-"));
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

test("a wired project whose settings name no host is refreshed for the host its wiring names", () => {
  claudeCode.setup(project, COMMAND);
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw new Error(opened.error.message);
  try {
    tieProgram(opened.store, HUMAN, { program: "tmb", version: "1.0.0", command: COMMAND });
    const settings = readSettings(opened.store);
    expect([settings.host, settings.host_roles]).toEqual([null, null]);
  } finally {
    opened.store.close();
  }
  const line = refreshProject({ projectDir: project, program: { name: "tmb", version: "1.1.0" }, tmbCommand: COMMAND, adapters: HOST_ADAPTERS });
  expect(line).toStartWith("tmb refreshed this project's host files from tmb 1.0.0 to 1.1.0:");
  expect(line).toContain("Claude Code reads them");
  const after = openProjectStore(project, { create: false });
  if (!after.ok) throw new Error(after.error.message);
  try {
    expect(tiedProgram(after.store)?.version).toBe("1.1.0");
  } finally {
    after.store.close();
  }
});

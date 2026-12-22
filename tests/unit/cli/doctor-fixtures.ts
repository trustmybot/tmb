// Shared setup for the tmb doctor tests (trustmybot/tmb#160): a healthy project per test, the doctor's environment, and helpers to read its findings.
import { afterEach, beforeEach } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { HOST_ADAPTERS } from "../../../src/adapters/index.ts";
import type { DoctorEnv, Finding } from "../../../src/cli/commands/doctor/types.ts";
import { buildLayer } from "../../../src/engine/graph/index.ts";
import { BASE_LAYER, openGraphDb } from "../../../src/engine/graph/index.ts";
import { baseCommit } from "../../../src/engine/platform/index.ts";
import { installPushGate, openProjectStore, tieProgram, writeSetting } from "../../../src/engine/index.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";
import { git } from "../../lib/git.ts";

export const HUMAN: Actor = { kind: "human" };
export const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
export const VERSION = "1.2.0";

export let root: string;
export let project: string;
export let stateDir: string;
export let binDir: string;
export const savedEnv = { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };

export function withStore<T>(dir: string, use: (store: Store) => T): T {
  const opened = openProjectStore(dir, { create: true });
  if (!opened.ok) throw new Error(opened.error.message);
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

/** A healthy project: a commit on main, wired for Claude Code, tied, every setting set, and indexed. */
export async function healthyProject(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  writeFileSync(path.join(dir, "a.ts"), "export function a(): number { return 1; }\n");
  writeFileSync(path.join(dir, ".gitignore"), ".tmb/\n.claude/\n.mcp.json\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "first");
  const command = env().tmbCommand;
  claudeCode.setup(dir, command);
  installPushGate(dir, command);
  withStore(dir, (store) => {
    tieProgram(store, HUMAN, { program: "tmb", version: VERSION, command: [...command] });
    writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner" });
    writeSetting(store, HUMAN, "base_branch", "main");
    writeSetting(store, HUMAN, "branching_strategy", "feature-branch");
    writeSetting(store, HUMAN, "checks", ["bun test"]);
  });
  const graph = openGraphDb(dir);
  try {
    await buildLayer(graph, dir, baseCommit(dir, "main")!, BASE_LAYER);
  } finally {
    graph.close();
  }
}

export function env(overrides: Partial<DoctorEnv> = {}): DoctorEnv {
  return {
    program: { name: "tmb", channel: "stable" },
    version: VERSION,
    installed: null,
    stateDir,
    tmbCommand: [path.join(binDir, "tmb")],
    adapters: HOST_ADAPTERS,
    copiesPrices: false,
    cwd: project,
    path: binDir,
    platform: process.platform,
    isRunning: () => false,
    versionOf: () => null,
    gh: () => ({ installed: true, signedIn: true }),
    now: () => new Date("2026-11-20T10:00:00Z"),
    ...overrides,
  };
}

export const notOk = (findings: Finding[]) => findings.filter((finding) => finding.status !== "ok");
export const of = (findings: Finding[], check: string) => findings.filter((finding) => finding.check === check);

/** Answers each question with the next answer, and keeps the questions. */
export function answering(...answers: string[]): { ask: (prompt: string) => Promise<string | null>; asked: string[] } {
  const asked: string[] = [];
  return { asked, ask: async (prompt) => (asked.push(prompt), answers.shift() ?? null) };
}

export function io(ask: ((prompt: string) => Promise<string | null>) | null) {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (text: string) => out.push(text), err: (text: string) => err.push(text), ask } };
}

/** Registers the per-test setup and cleanup in the calling test file. */
export function setUpEachTest(): void {
  beforeEach(async () => {
    root = mkdtempSync(path.join(tmpdir(), "tmb-doctor-"));
    process.env.XDG_CONFIG_HOME = path.join(root, ".no-xdg");
    process.env.GIT_CONFIG_GLOBAL = path.join(root, ".no-gitconfig");
    delete process.env.CLAUDE_PROJECT_DIR;
    // Doctor asks the host when a session was last active: a folder of the test's own, never the machine's.
    process.env.CLAUDE_CONFIG_DIR = path.join(root, "claude");
    stateDir = path.join(root, "state");
    mkdirSync(stateDir);
    binDir = path.join(root, "bin");
    mkdirSync(binDir);
    project = path.join(root, "project");
    await healthyProject(project);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

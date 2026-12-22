// Shared setup for the doctor-use tests (trustmybot/tmb#257): a temporary root per test, git repos with dated commits, the record and the doctor's environment.
import { afterEach, beforeEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HOST_ADAPTERS } from "../../../src/adapters/index.ts";
import type { DoctorEnv } from "../../../src/cli/commands/doctor/types.ts";
import { openProjectStore } from "../../../src/engine/index.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";

export const HUMAN: Actor = { kind: "human" };
export const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
export const COMMAND = ["/opt/tmb/bin/tmb"];

export let root: string;
export const savedEnv = { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR };

export function git(dir: string, args: string[], env: Record<string, string> = {}): string {
  const result = spawnSync("git", args, { cwd: dir, encoding: "utf8", timeout: 10_000, env: { ...process.env, ...env } });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/** A repo on `branch` with one commit made long before any record. */
export function repo(dir: string, branch = "main", origin?: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q", "-b", branch]);
  git(dir, ["config", "user.email", "t@example.com"]);
  git(dir, ["config", "user.name", "T"]);
  if (origin !== undefined) git(dir, ["remote", "add", "origin", origin]);
  commit(dir, "first", "2020-01-01T00:00:00Z");
}

export function commit(dir: string, subject: string, date: string): void {
  writeFileSync(path.join(dir, `${subject.replace(/\W+/g, "-")}.txt`), subject);
  git(dir, ["add", "."]);
  git(dir, ["commit", "-q", "-m", subject], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
}

export function withStore<T>(dir: string, use: (store: Store) => T): T {
  const opened = openProjectStore(dir, { create: true });
  if (!opened.ok) throw new Error(opened.error.message);
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

export function env(cwd: string, overrides: Partial<DoctorEnv> = {}): DoctorEnv {
  return {
    program: { name: "tmb", channel: "stable" },
    version: "1.2.0",
    installed: null,
    stateDir: path.join(root, "state"),
    tmbCommand: COMMAND,
    adapters: HOST_ADAPTERS,
    copiesPrices: false,
    cwd,
    path: "",
    platform: process.platform,
    isRunning: () => false,
    versionOf: () => null,
    gh: () => ({ installed: true, signedIn: true }),
    now: () => new Date(),
    ...overrides,
  };
}

/** A day after now, so a commit is surely after every task the test writes. */
export const LATER = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

/** Registers the per-test setup and cleanup in the calling test file. */
export function setUpEachTest(): void {
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "tmb-doctor-use-"));
    process.env.XDG_CONFIG_HOME = path.join(root, ".no-xdg");
    process.env.GIT_CONFIG_GLOBAL = path.join(root, ".no-gitconfig");
    delete process.env.CLAUDE_PROJECT_DIR;
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

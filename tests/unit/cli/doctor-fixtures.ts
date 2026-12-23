// Shared setup for the tmb doctor tests (trustmybot/tmb#160): a healthy project per test, the doctor's environment, and helpers to read its findings.
import { afterEach, beforeEach } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DoctorEnv, Finding } from "../../../src/cli/commands/doctor/types.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";
import { git } from "../../lib/git.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { wireProject } from "../../lib/wired-project.ts";
import { testHost, type TestHost } from "./doctor-host.ts";
import { git as datedGit } from "./doctor-use-fixtures.ts";

export const HUMAN: Actor = { kind: "human" };
export const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
export const VERSION = "1.2.0";

export let root: string;
export let project: string;
export let stateDir: string;
export let binDir: string;
/** The healthy project's record. */
export let record: TestRecord;
/** The host the healthy project is set up for; fresh for each test. */
export let host: TestHost;
let records: TestRecord[] = [];
export const savedEnv = { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR };

/** Another record in a folder of its own, closed after the test. */
export function newRecord(settings: Parameters<typeof openRecord>[0] = {}): TestRecord {
  const made = openRecord(settings);
  records.push(made);
  return made;
}

/** Uses the open record of the project at `dir`, one `newRecord` or the healthy project made. */
export function withStore<T>(dir: string, use: (store: Store) => T): T {
  const found = records.find((candidate) => candidate.dir === dir);
  if (found === undefined) throw new Error(`no record was made for ${dir}`);
  return use(found.store);
}

const SETTINGS = { host_roles: { "claude-code": "planner" }, base_branch: "main", branching_strategy: "feature-branch", checks: ["bun test"] };

/** A healthy project: a commit on main, wired for the test host, tied, every setting set, and a code graph at its tip. */
function healthyProject(): TestRecord {
  const made = newRecord(SETTINGS);
  const dir = made.dir;
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  writeFileSync(path.join(dir, "a.ts"), "export function a(): number { return 1; }\n");
  writeFileSync(path.join(dir, ".gitignore"), ".tmb/\n.test-host/\n");
  git(dir, "add", ".");
  // Made long before the record, so it is not work that went around it, as the second ticks over or not.
  datedGit(dir, ["commit", "-q", "-m", "first"], { GIT_AUTHOR_DATE: "2020-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z" });
  const command = env().tmbCommand;
  host.setup(dir, command);
  wireProject(made, { program: "tmb", version: VERSION, command });
  made.builtAt(git(dir, "rev-parse", "main"));
  return made;
}

export function env(overrides: Partial<DoctorEnv> = {}): DoctorEnv {
  return {
    program: { name: "tmb", channel: "stable" },
    version: VERSION,
    installed: null,
    stateDir,
    tmbCommand: [path.join(binDir, "tmb")],
    adapters: [host, testHost("codex", "Codex")],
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
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "tmb-doctor-"));
    process.env.XDG_CONFIG_HOME = path.join(root, ".no-xdg");
    process.env.GIT_CONFIG_GLOBAL = path.join(root, ".no-gitconfig");
    delete process.env.CLAUDE_PROJECT_DIR;
    stateDir = path.join(root, "state");
    mkdirSync(stateDir);
    binDir = path.join(root, "bin");
    mkdirSync(binDir);
    host = testHost();
    record = healthyProject();
    project = record.dir;
  });

  afterEach(() => {
    for (const made of records) made.close();
    records = [];
    rmSync(root, { recursive: true, force: true });
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

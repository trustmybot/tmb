// Shared setup for the tmb init tests: a fresh project folder per test, fake host adapters and readers of the record.
import { afterEach, beforeEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { restoreEnv, setEnv } from "../../lib/env.ts";
import { initLogLines } from "../../lib/init-log.ts";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HostAdapter } from "../../../src/adapters/index.ts";
import type { Settings } from "../../../src/engine/index.ts";
import type { SettingChange } from "../../../src/engine/record/index.ts";
import { runInit, type SetupFlags, type SetupOptions } from "../../../src/cli/commands/setup.ts";
import { existingRecord, openRecord } from "../../lib/record.ts";
import { TEST_AUTHOR } from "../../lib/values.ts";

export let project: string;
/** What init's log says, one line each, after a run; what it shows on the screen is `screen`. */
export let output: string[];
/** What init showed on the screen. */
export let screen: string[];
/** Where the commands' lines go: `output`, unless a test file that reassigns its own `output` mid-test points them there with collectOutputIn. */
let outputLines = (): string[] => output;
export let setUpWith: string[];

/** A host adapter whose setup only creates the record, as every real one does first. */
export function fakeHost(id: string, installed: boolean): HostAdapter {
  return {
    id,
    name: `Host ${id.toUpperCase()}`,
    command: `host-${id}`,
    restartHost: "restart the host",
    reloadTools: "A new session",
    limits: { canDenyToolCall: true, modelPerRole: true, namesAgentOnToolCall: true, events: [] },
    detect: () => ({ installed }),
    setup(projectDir) {
      setUpWith.push(id);
      openRecord({}, projectDir).close();
      return [`wired ${id}`];
    },
    remove: () => [],
    roleCommand: (role, startLine) => ({ argv: [id, role.name, startLine] }),
    runReader: () => { throw new Error("this host runs no role in this test"); },
    answerHook: () => "",
  };
}

export const A = fakeHost("a", true);
export const B = fakeHost("b", true);
export const MISSING = fakeHost("c", false);

export type RunOptions = {
  adapters?: HostAdapter[];
  flags?: SetupFlags;
  supportedHostIds?: string[];
  program?: { name: string; version: string };
  tmbCommand?: string[];
  colour?: boolean;
} & Pick<SetupOptions, "feedback" | "attended" | "doctor">;

export function optionsOf(options: RunOptions): SetupOptions {
  const adapters = options.adapters ?? [A];
  return {
    projectDir: project,
    tmbCommand: options.tmbCommand ?? ["tmb"],
    program: options.program,
    adapters,
    supportedHostIds: options.supportedHostIds ?? adapters.map((adapter) => adapter.id),
    flags: options.flags ?? {},
    out: (line) => screen.push(line),
    colour: options.colour,
    feedback: options.feedback,
    attended: options.attended,
    doctor: options.doctor,
  };
}

export async function init(options: RunOptions = {}) {
  const outcome = await runInit(optionsOf(options));
  outputLines().push(...initLogLines(project));
  return outcome;
}

export function record<T>(read: (settings: Settings, audit: SettingChange[]) => T): T {
  const opened = existingRecord(project);
  try {
    return read(opened.settings(), opened.store.listSettingChanges());
  } finally {
    opened.close();
  }
}

export const settings = () => record((current) => current);
export const auditCount = () => record((_, audit) => audit.length);

/** Who git says makes a commit: the test author, or nobody where `author` is undefined. */
function setGitIdentity(author: { name: string; email: string } | undefined): void {
  for (const role of ["AUTHOR", "COMMITTER"]) {
    setEnv(`GIT_${role}_NAME`, author?.name);
    setEnv(`GIT_${role}_EMAIL`, author?.email);
  }
}

/** For the rest of the test, git has no identity to commit with, whatever the machine's own config holds. */
export function withoutGitIdentity(): void {
  setGitIdentity(undefined);
  setEnv("EMAIL", undefined);
  setEnv("GIT_CONFIG_NOSYSTEM", "1");
  setEnv("GIT_CONFIG_GLOBAL", path.join(tmpdir(), "tmb-no-gitconfig"));
  // Without a configured identity, git would otherwise guess one from the machine's names.
  setEnv("GIT_CONFIG_COUNT", "1");
  setEnv("GIT_CONFIG_KEY_0", "user.useConfigOnly");
  setEnv("GIT_CONFIG_VALUE_0", "true");
}

/** Registers the per-test setup and cleanup in the calling test file. */
export function setUpEachTest(): void {
  beforeEach(() => {
    // Not a git work tree, so the base branch has no detected default unless a test makes one.
    project = mkdtempSync(path.join(tmpdir(), "tmb-setup-"));
    output = [];
    screen = [];
    setUpWith = [];
    // init makes the first commit of an empty folder, which a machine with no git identity would refuse.
    setGitIdentity(TEST_AUTHOR);
  });

  afterEach(() => {
    restoreEnv();
    rmSync(project, { recursive: true, force: true });
  });
}

/** For a test file whose tests reassign their own `output`: each of its tests sends the commands' lines to the array `lines` reads. */
export function collectOutputIn(lines: () => string[]): void {
  beforeEach(() => {
    outputLines = lines;
  });

  afterEach(() => {
    outputLines = () => output;
  });
}

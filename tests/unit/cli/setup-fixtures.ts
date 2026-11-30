// Shared setup for the tmb init and tmb onboard tests: a fresh project folder per test, fake host adapters, a scripted asker and readers of the record.
import { afterEach, beforeEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type HostAdapter } from "../../../src/adapters/index.ts";
import { openProjectStore, readSettings, reviewModeChosenVia, type Settings, TMB_EVENT_TYPES } from "../../../src/engine/index.ts";
import type { SettingChange } from "../../../src/engine/record/index.ts";
import { type Ask, runInit, runOnboard, type SetupFlags, type SetupOptions } from "../../../src/cli/commands/setup.ts";

export let project: string;
export let output: string[];
/** Where the commands' lines go: `output`, unless a test file that reassigns its own `output` mid-test points them there with collectOutputIn. */
let outputLines = (): string[] => output;
export let setUpWith: string[];

/** A host adapter whose setup only creates the record, as every real one does first. */
export function fakeHost(id: string, installed: boolean): HostAdapter {
  return {
    id,
    name: `Host ${id.toUpperCase()}`,
    command: `host-${id}`,
    reconnectToolServer: "restart the host",
    limits: { canDenyToolCall: true, modelPerRole: true, namesAgentOnToolCall: true, events: TMB_EVENT_TYPES },
    detect: () => ({ installed }),
    setup(projectDir) {
      setUpWith.push(id);
      const opened = openProjectStore(projectDir, { create: true });
      if (!opened.ok) throw opened.error;
      opened.store.close();
      return [`wired ${id}`];
    },
    remove: () => [],
    answerHook: () => "",
  };
}

export const A = fakeHost("a", true);
export const B = fakeHost("b", true);
export const MISSING = fakeHost("c", false);

/** An asker that gives the scripted answers in turn, then ends input, keeping each prompt. */
export function scripted(answers: (string | null)[]): Ask & { prompts: string[] } {
  const prompts: string[] = [];
  const ask = async (prompt: string) => {
    prompts.push(prompt);
    return answers.length > 0 ? answers.shift()! : null;
  };
  return Object.assign(ask, { prompts });
}

export type RunOptions = {
  adapters?: HostAdapter[];
  flags?: SetupFlags;
  ask?: Ask | null;
  supportedHostIds?: string[];
  program?: { name: string; version: string };
  tmbCommand?: string[];
  colour?: boolean;
};

export function optionsOf(options: RunOptions): SetupOptions {
  const adapters = options.adapters ?? [A];
  return {
    projectDir: project,
    tmbCommand: options.tmbCommand ?? ["tmb"],
    program: options.program,
    adapters,
    supportedHostIds: options.supportedHostIds ?? adapters.map((adapter) => adapter.id),
    flags: options.flags ?? {},
    ask: options.ask ?? null,
    out: (line) => outputLines().push(line),
    colour: options.colour,
  };
}

export const init = (options: RunOptions = {}) => runInit(optionsOf(options));
export const onboard = (options: RunOptions = {}) => runOnboard(optionsOf(options));
/** init, then onboard with the same options, as the Human runs them on a fresh project. */
export async function initAndOnboard(options: RunOptions = {}): Promise<void> {
  await init(options);
  await onboard(options);
}

/**
 * init, then onboard in a folder that is no longer a git work tree, so no base branch is detected:
 * init runs git init in a folder holding no repo, and git always names a branch.
 */
export async function initAndOnboardOutsideGit(options: RunOptions = {}): Promise<void> {
  await init(options);
  rmSync(path.join(project, ".git"), { recursive: true, force: true });
  await onboard(options);
}

export function record<T>(read: (settings: Settings, audit: SettingChange[]) => T): T {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return read(readSettings(opened.store), opened.store.listSettingChanges());
  } finally {
    opened.store.close();
  }
}

export const settings = () => record((current) => current);
export const chosenVia = () => {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return reviewModeChosenVia(opened.store);
  } finally {
    opened.store.close();
  }
};

/** The prompts of a question with a default: one answer, the checks, the shared folders, and a further value of a list. */
export const PICK_ONE = "Type a number, or press Enter for 1: ";
export const PICK_CHECKS = "Type the numbers, separated by commas, or type another shell command, or press Enter for 1: ";
export const PICK_FOLDERS = "Type the numbers, separated by commas, or type a folder's path inside the repo, or press Enter for 1: ";
export const ANOTHER = "Type another, or its number, or press Enter to finish: ";
export const TYPE_BRANCH = "Type another branch's name: ";
export const NO_REVIEW_MODE_LINE =
  "No review mode is chosen, so no task starts yet: it is your choice, as it decides how many tokens the project uses. Run tmb onboard, or tmb onboard --review-mode <agile|truest>, on a terminal.";
export const auditCount = () => record((_, audit) => audit.length);

/** Registers the per-test setup and cleanup in the calling test file. */
export function setUpEachTest(): void {
  beforeEach(() => {
    // Not a git work tree, so the base branch has no detected default unless a test makes one.
    project = mkdtempSync(path.join(tmpdir(), "tmb-setup-"));
    output = [];
    setUpWith = [];
  });

  afterEach(() => {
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

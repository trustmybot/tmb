// Shared setup for the feedback tests, the engine's (unit/engine/feedback) and the cli's, which
// reads the feedback state through here, as it imports no engine source.
import { afterEach, beforeEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { builtInBugForm, type FeedbackEnv, type FeedbackGithub, type FoundIssue, readDraft } from "../../src/engine/feedback/index.ts";
import type { Program } from "../../src/engine/platform/program.ts";
import type { Actor, Store } from "../../src/engine/record/index.ts";
import { feedbackQuestionnaire, questionnaireText } from "../../src/engine/session/index.ts";
import { REPO_ROOT } from "./paths.ts";
import { openCopiedProjectStore } from "./record.ts";

export { feedbackStatus, keepLastError, readFeedbackState } from "../../src/engine/feedback/index.ts";

/** The numbered text of a kept draft's question. */
export const questionTextOf = (env: FeedbackEnv, draftId: string): string => questionnaireText(feedbackQuestionnaire(env, readDraft(env.stateDir, draftId)!));

export const ROOT = REPO_ROOT;
export const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };
export const WORKER: Actor = { kind: "agent", role: "worker", host: "test" };
export const HOME = "/Users/someone";
export const DEV: Program = { name: "tmb-dev", channel: "dev" };
export const STABLE: Program = { name: "tmb", channel: "stable" };

export type FakeGithub = FeedbackGithub & {
  issues: { title: string; body: string }[];
  /** Each search's text, in order. */
  searches: string[];
  comments: { url: string; body: string }[];
};

/**
 * A stand-in for gh: no real GitHub call is made. `search` gives the issues its search finds, or
 * an Error it fails with; nothing is found by default.
 */
export function fakeGithub(signedIn: boolean, search: FoundIssue[] | Error = []): FakeGithub {
  const issues: { title: string; body: string }[] = [];
  const searches: string[] = [];
  const comments: { url: string; body: string }[] = [];
  return {
    issues,
    searches,
    comments,
    signedIn: () => signedIn,
    createIssue: (_repo, title, body) => {
      issues.push({ title, body });
      return `https://github.com/trustmybot/tmb/issues/${900 + issues.length}`;
    },
    searchIssues: (_repo, text, limit) => {
      searches.push(text);
      if (search instanceof Error) throw search;
      return search.slice(0, limit);
    },
    commentIssue: (url, body) => {
      comments.push({ url, body });
      return `${url}#issuecomment-${comments.length}`;
    },
  };
}

export let stateDir: string;
export let project: string;
export let opened: string[];

export function fakeEnv(overrides: Partial<FeedbackEnv> = {}): FeedbackEnv & { github: FakeGithub } {
  return {
    stateDir,
    program: DEV,
    version: "1.0.0-dev.7",
    versionLine: "tmb-dev 1.0.0-dev.7 (abc1234), on the dev channel",
    env: {},
    home: HOME,
    hosts: () => ["Claude Code 2.1.0"],
    os: () => "darwin 24.6.0 (arm64)",
    github: fakeGithub(true),
    fetchForm: async () => builtInBugForm,
    openUrl: (url) => {
      opened.push(url);
      return true;
    },
    repo: { owner: "trustmybot", name: "tmb" },
    now: () => new Date("2026-11-20T10:00:00Z"),
    ...overrides,
  } as FeedbackEnv & { github: FakeGithub };
}

export async function withStore<T>(use: (store: Store) => T | Promise<T>): Promise<T> {
  const result = openCopiedProjectStore(project);
  if (!result.ok) throw result.error;
  try {
    return await use(result.store);
  } finally {
    result.store.close();
  }
}

export { asyncRefusal as refusal } from "./refusal.ts";

export const DRAFT_INPUT = { summary: "task_close failed on a clean worktree.", what_happened: "I closed a task after its worker committed." };

/** The per-test setup every test file of this subject runs; bun runs all files in one process, so each file calls it. */
export function setUpEachTest(): void {
  beforeEach(() => {
    stateDir = mkdtempSync(path.join(tmpdir(), "tmb-feedback-state-"));
    project = mkdtempSync(path.join(tmpdir(), "tmb-feedback-project-"));
    opened = [];
  });

  afterEach(() => {
    rmSync(stateDir, { recursive: true, force: true });
    rmSync(project, { recursive: true, force: true });
  });
}

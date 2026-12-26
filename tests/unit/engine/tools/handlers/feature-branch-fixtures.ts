// The setup the feature-branch-*.test.ts files share: a real git repository in a scratch folder, with a project
// record and an issue, and the helpers that start, commit and read tasks on it.
import { afterEach, beforeEach } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { featureStart, issueCreate, reviewRecord, taskClose, taskStart, toolCatalog } from "../../../../../src/engine/tools/handlers/index.ts";
import { writeSetting } from "../../../../../src/engine/index.ts";
import type { GithubGuardReader } from "../../../../../src/engine/platform/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";
import { gitRepo, OWN_IDENTITY } from "../../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";
import { allDone, reviewTicks } from "../../../../lib/checklist.ts";

export { refusal, asyncRefusal } from "../../../../lib/refusal.ts";

export const HUMAN: Actor = { kind: "human" };
export const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
export const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" };
export const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "host-a" };
export const FEATURE = "feat/goal";

export let scratch: string;
export let project: string;
export let store: Store;
export let issueId: string;

/** Gives each test of the calling file a fresh project; bun runs every file in one process, so each file calls this once. */
export function useFeatureProject(): void {
  beforeEach(() => {
    scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-feature-")));
    project = path.join(scratch, "project");
    gitRepo(project, { ".gitignore": ".tmb/\n", "README.md": "hello\n" }, "main", OWN_IDENTITY);
    const opened = openCopiedProjectStore(project);
    if (!opened.ok) throw opened.error;
    store = opened.store;
    writeSetting(store, HUMAN, "base_branch", "main");
    writeSetting(store, HUMAN, "checks", ["true"]);
    issueId = issueCreate(store, HUMAN, { title: "The goal" }).id;
  });

  afterEach(() => {
    store.close();
    rmSync(scratch, { recursive: true, force: true });
  });
}

/** The user's `gh` as a test has it: none, so no test starts the real one. */
const NO_GH: GithubGuardReader = () => ({ ok: false, why: "no gh in a test", notFound: false });

/** The context the operation table gives a handler: the project, with tmb's tool catalog for the close's doc review. */
export const context = () => ({ projectDir: project, toolCatalog: toolCatalog(), githubApi: NO_GH });

export function branches(): string[] {
  return git(project, "branch", "--format=%(refname:short)").split("\n").sort();
}

export function startTask(files: string[], fields: Record<string, unknown> = {}) {
  return taskStart(store, PLANNER, { issue_id: issueId, kind: "code", intent: `Change ${files.join(", ")}`, files, criteria: ["SC1"], ...fields }, context());
}

/** Writes `text` to `file` in the worktree and commits it, as a worker would; returns the commit. */
export function commitFile(worktree: string, file: string, text = `${file}\n`): string {
  mkdirSync(path.dirname(path.join(worktree, file)), { recursive: true });
  writeFileSync(path.join(worktree, file), text);
  git(worktree, "add", ".");
  git(worktree, "commit", "-q", "-m", `write ${file}`);
  return git(worktree, "rev-parse", "HEAD");
}

export function tip(): string {
  return git(project, "rev-parse", FEATURE);
}

/** Merges `base` into `branch` with plain git, through a checkout of its own, as any agent would; returns the new tip. */
export function mergeInto(dir: string, holder: string, branch: string, base = "main"): string {
  git(dir, "worktree", "add", "-q", holder, branch);
  git(holder, "merge", "-q", "--no-edit", base);
  const tipNow = git(holder, "rev-parse", "HEAD");
  git(dir, "worktree", "remove", "--force", holder);
  return tipNow;
}

/** A feature branch with one task folded into it; returns its id and tip. */
export async function featureWithWork(): Promise<{ featureId: string; tip: string }> {
  featureStart(store, HUMAN, { name: FEATURE }, context());
  const started = startTask(["a.ts"], { feature: FEATURE });
  commitFile(started.worktree, "a.ts");
  await taskClose(store, WORKER, allDone(store, started.id), context());
  return { featureId: store.findFeature(FEATURE)!.id, tip: tip() };
}

/** The reviewer's pass of FEATURE at `commit`, from a reviewer run this host started. */
export async function passFeature(commit: string) {
  store.appendRun(REVIEWER, { role: "reviewer" });
  return await reviewRecord(store, REVIEWER, { feature: FEATURE, commit, verdict: "pass", checklist: reviewTicks(store, project, FEATURE, commit) }, context());
}

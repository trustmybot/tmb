setDefaultTimeout(30_000);
// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).

// A task migrated from the plugin is history: tmb did not make its branch or its worktree, so the
// cleanup after a close never removes them (trustmybot/tmb#454). An imports row names those tasks.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkoutLeftAlone, tasksToCleanUp } from "../../../../../src/engine/tools/handlers/fold-checkout-cleanup.ts";
import { PLUGIN_IMPORT, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const REPO = "api";

let project: string;
let store: Store;
let migrated: string;
let unmigrated: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-migrated-")));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "repos", { [REPO]: { base_branch: "main" } });
  const issueId = store.createIssue(HUMAN, { title: "Old work" });
  migrated = store.appendTask(PLANNER, { issueId, title: "From the plugin", repo: REPO, branch: "tmb/old", worktree: path.join(project, "old") });
  unmigrated = store.appendTask(PLANNER, { issueId, title: "Made by tmb", repo: REPO, branch: "tmb/new", worktree: path.join(project, "new") });
  store.recordImport(HUMAN, { source: PLUGIN_IMPORT, repo: REPO, detail: { repo: REPO, into: null, ids: { tasks: { "7": migrated } } } });
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

describe("the checkout of a task migrated from the plugin", () => {
  test("checkoutLeftAlone names the migration for a task an imports row lists", () => {
    const reason = checkoutLeftAlone(store, store.getTask(migrated)!);
    expect(reason).toContain(`task ${migrated} was migrated from the plugin`);
  });

  test("checkoutLeftAlone gives null for a task that was not migrated, in a managed repo", () => {
    expect(checkoutLeftAlone(store, store.getTask(unmigrated)!)).toBeNull();
  });

  test("tasksToCleanUp leaves the migrated task out and keeps the others", () => {
    const tasks = [store.getTask(migrated)!, store.getTask(unmigrated)!];
    expect(tasksToCleanUp(store, tasks).map((task) => task.id)).toEqual([unmigrated]);
  });

  test("with no imports row, no task is left alone for a migration", () => {
    const fresh = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-unmigrated-")));
    const opened = openCopiedProjectStore(fresh);
    if (!opened.ok) throw opened.error;
    try {
      writeSetting(opened.store, HUMAN, "repos", { [REPO]: { base_branch: "main" } });
      const issueId = opened.store.createIssue(HUMAN, { title: "New work" });
      const task = opened.store.getTask(opened.store.appendTask(PLANNER, { issueId, title: "Made by tmb", repo: REPO }))!;
      expect(tasksToCleanUp(opened.store, [task]).map((kept) => kept.id)).toEqual([task.id]);
    } finally {
      opened.store.close();
      rmSync(fresh, { recursive: true, force: true });
    }
  });
});

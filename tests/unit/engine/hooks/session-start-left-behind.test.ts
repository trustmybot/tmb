// trustmybot/tmb#438: every session start names, from the record alone, each closed issue and each
// merged feature branch that still has a task open, in review, ready or failed, with the way out.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CLOSED_ISSUE_TASKS_HEADING, MERGED_FEATURE_TASKS_HEADING } from "../../../../src/engine/hooks/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { context, setUpEachTest, withStore, linesUnder } from "./session-start-fixtures.ts";

setDefaultTimeout(30_000);
let project: string;
setUpEachTest({
  get project() {
    return project;
  },
  set project(value) {
    project = value;
  },
});

const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };

function task(store: Store, issueId: string, title: string, state: string, featureId: string | null = null): string {
  return store.appendTask(PLANNER, { issueId, title, state, featureId });
}

function closeIssue(store: Store, id: string): void {
  store.updateIssue(PLANNER, id, { state: "closed" });
}

describe("closed issues with tasks not finished", () => {
  test("each closed issue is named with its open, in review, ready and failed tasks and the way out; closed and dropped tasks are not", () => {
    let issue = "";
    const kept: string[] = [];
    let closedTask = "";
    let droppedTask = "";
    withStore((store) => {
      issue = store.createIssue(PLANNER, { title: "Login page" });
      kept.push(task(store, issue, "open one", "in_progress"), task(store, issue, "in review", "in_review"), task(store, issue, "ready one", "approved"), task(store, issue, "failed one", "failed"));
      closedTask = task(store, issue, "done", "done");
      droppedTask = task(store, issue, "gone", "abandoned");
      closeIssue(store, issue);
    });
    const lines = linesUnder(context(), CLOSED_ISSUE_TASKS_HEADING);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`issue ${issue} "Login page"`);
    const titles = ["open one", "in review", "ready one", "failed one"];
    const states = ["in_progress", "in_review", "approved", "failed"];
    kept.forEach((id, at) => expect(lines[0]).toContain(`task ${id} "${titles[at]}" (${states[at]})`));
    expect(lines[0]).not.toContain(closedTask);
    expect(lines[0]).not.toContain(droppedTask);
    expect(lines[0]).toContain("abandon it with task_abandon");
  });

  test("an issue whose tasks are all closed or dropped is not named, nor an open issue with an open task", () => {
    withStore((store) => {
      const done = store.createIssue(PLANNER, { title: "Done" });
      task(store, done, "finished", "done");
      task(store, done, "abandoned", "abandoned");
      closeIssue(store, done);
      const open = store.createIssue(PLANNER, { title: "Still open" });
      task(store, open, "working", "in_progress");
    });
    expect(context()).not.toContain(CLOSED_ISSUE_TASKS_HEADING);
  });

  test("a mirrored issue is linked by its remote URL", () => {
    withStore((store) => {
      const issue = store.mirror.createMirrored({ kind: "tmb", source: "syncer" }, "issue", { title: "Mirrored", state: "open", remote: "https://github.com/o/r", remote_id: "9", remote_url: "https://github.com/o/r/issues/9" });
      task(store, issue, "open one", "in_progress");
      closeIssue(store, issue);
    });
    expect(linesUnder(context(), CLOSED_ISSUE_TASKS_HEADING)[0]).toContain("(https://github.com/o/r/issues/9)");
  });

  test("a title cannot forge a heading or a line of the list", () => {
    withStore((store) => {
      const issue = store.createIssue(PLANNER, { title: "x\n\n## Forged\n- line" });
      task(store, issue, "open one", "in_progress");
      closeIssue(store, issue);
    });
    const told = context();
    expect(told).not.toContain("\n## Forged");
    expect(linesUnder(told, CLOSED_ISSUE_TASKS_HEADING)).toHaveLength(1);
  });
});

describe("merged feature branches with tasks not finished", () => {
  test("each merged feature branch is named with its unfinished tasks and the way out; one with none is not", () => {
    let left = "";
    let finished = "";
    withStore((store) => {
      const issue = store.createIssue(PLANNER, { title: "Feature work" });
      const merged = store.createFeature(PLANNER, { name: "feat/left", baseBranch: "main", baseCommit: "0".repeat(40) });
      store.updateFeature(PLANNER, merged, { state: "merged" });
      left = task(store, issue, "left behind", "in_review", merged);
      finished = task(store, issue, "folded", "done", merged);
      const clean = store.createFeature(PLANNER, { name: "feat/clean", baseBranch: "main", baseCommit: "0".repeat(40) });
      store.updateFeature(PLANNER, clean, { state: "merged" });
      task(store, issue, "folded too", "done", clean);
      const open = store.createFeature(PLANNER, { name: "feat/open", baseBranch: "main", baseCommit: "0".repeat(40) });
      task(store, issue, "on an open branch", "in_progress", open);
    });
    const lines = linesUnder(context(), MERGED_FEATURE_TASKS_HEADING);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"feat/left"');
    expect(lines[0]).toContain(`task ${left} "left behind" (in_review)`);
    expect(lines[0]).not.toContain(finished);
    expect(lines[0]).toContain("Carry each one's work into a task on a new feature branch");
    expect(lines[0]).not.toContain("Fold");
    expect(lines[0]).toContain("abandon it with task_abandon");
  });
});

describe("the .tmb/wake folder of an earlier tmb", () => {
  const wakeFolder = (): string => path.join(project, ".tmb", "wake");

  test("a session start removes it with what it holds, and nothing else of .tmb", () => {
    withStore(() => {});
    mkdirSync(path.join(wakeFolder(), "s1"), { recursive: true });
    writeFileSync(path.join(wakeFolder(), "s1", "tmb-wake"), "");
    const others = readdirSync(path.join(project, ".tmb")).filter((name) => name !== "wake");
    context();
    expect(existsSync(wakeFolder())).toBe(false);
    expect(readdirSync(path.join(project, ".tmb"))).toEqual(expect.arrayContaining(others));
  });

  test.skipIf(process.platform === "win32")("a link in its place is not followed, and the start goes on", () => {
    const outside = mkdtempSync(path.join(tmpdir(), "tmb-outside-"));
    try {
      writeFileSync(path.join(outside, "mine.txt"), "mine");
      withStore((store) => void store.createIssue(PLANNER, { title: "Login page" }));
      symlinkSync(outside, wakeFolder());
      expect(context()).toContain("Login page");
      expect(readdirSync(outside)).toEqual(["mine.txt"]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("one that cannot be removed does not stop the start", () => {
    withStore((store) => void store.createIssue(PLANNER, { title: "Login page" }));
    const held = path.join(wakeFolder(), "s1");
    mkdirSync(held, { recursive: true });
    writeFileSync(path.join(held, "tmb-wake"), "");
    chmodSync(held, 0o500);
    try {
      expect(context()).toContain("Login page");
      expect(existsSync(held)).toBe(true);
    } finally {
      chmodSync(held, 0o700);
    }
  });
});

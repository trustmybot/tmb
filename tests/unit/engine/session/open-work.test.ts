// Session start names, on each open task's line, the host session that started the task (trustmybot/tmb#63).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openProjectStore } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { openWork } from "../../../../src/engine/session/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-open-work-"));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const taskLine = (taskId: string) => openWork(store, 20).split("\n").find((line) => line.startsWith(`- ${taskId} `));

describe("the open tasks at session start", () => {
  test("a task started in a session names that session's host id", () => {
    const session = store.openSession({ host: "claude-code", hostSessionId: "host-session-7", role: "planner" });
    const issue = store.createIssue(PLANNER, { title: "Goal" });
    const task = store.appendTask({ kind: "agent", role: "planner", host: "claude-code", session }, { issueId: issue, title: "Work", state: "open" });
    expect(taskLine(task)).toBe(`- ${task} Work (issue ${issue}, worktree none) (session host-session-7)`);
  });

  test("a task with no session keeps its line unchanged", () => {
    const issue = store.createIssue(PLANNER, { title: "Goal" });
    const task = store.appendTask(PLANNER, { issueId: issue, title: "Work", state: "open" });
    expect(taskLine(task)).toBe(`- ${task} Work (issue ${issue}, worktree none)`);
  });
});

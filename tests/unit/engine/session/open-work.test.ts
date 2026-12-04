// A new session is told the open work in the record, and each extension whose wiring failed, so a
// broken install is never silent (trustmybot/tmb#468, TRAJECTORY.md `extensions` Edge case 1).
// Each open task's line names the host session that started the task (trustmybot/tmb#63), and each
// truest task in review is listed apart, oldest first (trustmybot/tmb#71).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openProjectStore } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { OPEN_WORK_MAX, openWork } from "../../../../src/engine/session/index.ts";
import { writeSetting } from "../../../../src/engine/workspace/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const HUMAN: Actor = { kind: "human" };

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

const taskLine = (taskId: string) => openWork(store, OPEN_WORK_MAX).split("\n").find((line) => line.startsWith(`- ${taskId} `));

describe("the open tasks at session start", () => {
  test("a task started in a session names that session's host id", () => {
    const session = store.openSession({ host: "claude-code", hostSessionId: "host-session-7", role: "planner" });
    const issue = store.createIssue(PLANNER, { title: "Goal" });
    const task = store.appendTask({ kind: "agent", role: "planner", host: "claude-code", session }, { issueId: issue, title: "Work", state: "in_progress" });
    expect(taskLine(task)).toBe(`- ${task} Work (issue ${issue}, worktree none) (session host-session-7)`);
  });

  test("a task with no session keeps its line unchanged", () => {
    const issue = store.createIssue(PLANNER, { title: "Goal" });
    const task = store.appendTask(PLANNER, { issueId: issue, title: "Work", state: "in_progress" });
    expect(taskLine(task)).toBe(`- ${task} Work (issue ${issue}, worktree none)`);
  });
});

describe("issues assigned to someone else at session start (trustmybot/tmb#411)", () => {
  const issueLine = (issueId: string) => openWork(store, OPEN_WORK_MAX).split("\n").find((line) => line.startsWith(`- ${issueId} `));

  test("with the account set, an issue assigned only to others is marked with its assignees", () => {
    writeSetting(store, HUMAN, "account", "carol");
    const issue = store.createIssue(PLANNER, { title: "Theirs", assignees: ["alice", "bob"] });
    expect(issueLine(issue)).toBe(`- ${issue} Theirs (assigned to alice, bob)`);
  });

  test("an issue assigned to the account, in another case, or to no one is not marked", () => {
    writeSetting(store, HUMAN, "account", "carol");
    const mine = store.createIssue(PLANNER, { title: "Mine", assignees: ["alice", "Carol"] });
    const nobody = store.createIssue(PLANNER, { title: "Nobody's" });
    expect(issueLine(mine)).toBe(`- ${mine} Mine`);
    expect(issueLine(nobody)).toBe(`- ${nobody} Nobody's`);
  });

  test("with the account unset, an assigned issue's line is unchanged", () => {
    const issue = store.createIssue(PLANNER, { title: "Theirs", assignees: ["alice"] });
    expect(issueLine(issue)).toBe(`- ${issue} Theirs`);
  });
});

describe("broken extensions at session start (trustmybot/tmb#468)", () => {
  test("lists each broken extension on its own line with its kind, name and source", () => {
    store.recordExtensionInstall({ kind: "agent", name: "designer", source: null, broken: true }, HUMAN);
    store.recordExtensionInstall({ kind: "tool_server", name: "db", source: "npm:db-mcp@2.1.0", broken: true }, HUMAN);
    store.recordExtensionInstall({ kind: "skill", name: "lint-fix", source: null }, HUMAN);
    const removed = store.recordExtensionInstall({ kind: "host_plugin", name: "theme", source: null, broken: true }, HUMAN);
    store.markExtensionRemoved(removed.id, HUMAN);

    const told = openWork(store, OPEN_WORK_MAX);
    expect(told).toContain("Broken extensions");
    const lines = told.split("\n").filter((line) => /^- (agent|skill|tool_server|host_plugin) /.test(line));
    expect(lines).toEqual(["- agent designer (source written in the project)", "- tool_server db (source npm:db-mcp@2.1.0)"]);
  });

  test("says nothing of extensions when none is broken", () => {
    const none = openWork(store, OPEN_WORK_MAX);
    store.recordExtensionInstall({ kind: "agent", name: "designer", source: null }, HUMAN);
    const fixed = store.recordExtensionInstall({ kind: "skill", name: "lint-fix", source: null, broken: true }, HUMAN);
    store.recordExtensionInstall({ kind: "skill", name: "lint-fix", source: null }, HUMAN);
    expect(store.getExtension(fixed.id)!.state).toBe("installed");
    const told = openWork(store, OPEN_WORK_MAX);
    expect(told).toBe(none);
    expect(told).not.toContain("xtension");
  });
});

describe("truest tasks in review at session start (trustmybot/tmb#71)", () => {
  const HEADING = "Tasks in review, oldest first";
  const reviewLines = (told: string) => told.split("\n").filter((line) => line.startsWith("- ") && line.includes(", at "));

  test("lists each task in review, oldest first, with its issue and commit", () => {
    const issueId = store.createIssue(HUMAN, { title: "Ship it" });
    const first = store.appendTask(HUMAN, { issueId, title: "first in review", state: "in_review", commitSha: "a".repeat(40) });
    store.appendTask(HUMAN, { issueId, title: "still open" });
    const second = store.appendTask(HUMAN, { issueId, title: "second in review", state: "in_review" });

    const told = openWork(store, OPEN_WORK_MAX);
    expect(told).toContain(`${HEADING} (task_brief shows whether a review covers each; task_pr opens a covered task's pull request, or updates the one already open):`);
    expect(reviewLines(told)).toEqual([`- ${first} first in review (issue ${issueId}, at ${"a".repeat(12)})`, `- ${second} second in review (issue ${issueId}, at no commit)`]);
  });

  test("past the cap, the oldest are listed and the newer ones counted", () => {
    const issueId = store.createIssue(HUMAN, { title: "Many" });
    const ids = [0, 1, 2, 3].map((i) => store.appendTask(HUMAN, { issueId, title: `review ${i}`, state: "in_review", commitSha: `${i}`.repeat(40) }));

    const told = openWork(store, 2);
    const section = told.slice(told.indexOf(HEADING));
    expect(reviewLines(section).map((line) => line.split(" ")[1])).toEqual(ids.slice(0, 2));
    expect(section).toContain("- …and 2 newer tasks in review; task_list shows them all.");
    expect(openWork(store, 4)).not.toContain("newer tasks in review");
  });

  test("the section is absent when no task is in review", () => {
    const issueId = store.createIssue(HUMAN, { title: "Quiet" });
    store.appendTask(HUMAN, { issueId, title: "open only" });
    expect(openWork(store, OPEN_WORK_MAX)).not.toContain(HEADING);
  });
});

describe("open tasks and broken extensions together", () => {
  test("a task's line names its session and each broken extension keeps its own line", () => {
    const session = store.openSession({ host: "claude-code", hostSessionId: "host-session-9", role: "planner" });
    const issue = store.createIssue(PLANNER, { title: "Goal" });
    const task = store.appendTask({ kind: "agent", role: "planner", host: "claude-code", session }, { issueId: issue, title: "Work", state: "in_progress" });
    store.recordExtensionInstall({ kind: "agent", name: "designer", source: null, broken: true }, HUMAN);

    const lines = openWork(store, OPEN_WORK_MAX).split("\n");
    expect(lines).toContain(`- ${task} Work (issue ${issue}, worktree none) (session host-session-9)`);
    expect(lines).toContain("- agent designer (source written in the project)");
  });
});
